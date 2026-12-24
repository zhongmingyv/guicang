// 每个企业机器人运行在独立进程中。应用密钥仅从桌面程序的标准输入接收。
import crypto from 'node:crypto';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createBot } from './bot-core.mjs';
import { BOT_FOLDERS } from './bot-notes.mjs';

export function createSession({ channel, config, transport, publish, base }) {
  const { appId: botId, pairCode } = config;
  const source = BOT_FOLDERS[channel];
  const expires = Date.now() + 600000;
  let userId = config.userId, busy = false, closed = false, service;
  const status = (text, level = 'muted') => publish('transport', { text, level });
  function activate() {
    service = createBot({ channel, botId, userId, base, publish, sendText: transport.sendText, sendImage: transport.sendImage,
      loadMedia: transport.loadMedia, inboxKey: config.inboxKey || config.appSecret, deferRecovery: true });
  }
  if (userId) activate();
  else if (!/^[A-Z0-9]{10}$/.test(pairCode ?? '')) throw new Error('缺少配对码');

  function receive(message) {
    if (closed || !message?.direct || !message.sender || !message.id || message.botId !== botId) return;
    const { sender, items } = message;
    const text = items.length === 1 && items[0].type === 'text' ? items[0].text.trim() : '';
    const code = /^绑定\s*([A-Z0-9]{10})$/i.exec(text)?.[1].toUpperCase();
    if (!userId) {
      if (busy || !code || code !== pairCode || Date.now() >= expires || message.action) return;
      return pair(message, sender);
    }
    if (sender !== userId || code) return;
    // 同步入队，使钉钉等通道可以在持久化成功后立即确认收件。
    const id = channel + '-' + crypto.createHash('sha256').update(JSON.stringify([botId, userId, message.id])).digest('hex').slice(0, 24);
    return service.handle({ ...message, id });
  }

  async function pair(message, sender) {
    busy = true;
    try {
      // 先验证私聊发送权限，成功后再允许该用户查询和归档。
      await transport.sendText(message, '归仓已验证私聊身份。链接和附件直接发，纯文字请发「存 文字」，查笔记请发「查 关键词」。');
      if (closed) return;
      userId = sender;
      activate();
      publish('paired', { userId });
      service.recover();
    } catch {
      if (!service) userId = null;
      publish('status', { level: 'error', text: source + ' 私聊配对失败，请检查应用权限和本机存储后重新发送配对码。' });
    } finally { busy = false; }
  }

  return {
    async start() {
      await transport.connect(receive, (online, detail) => {
        if (closed) return;
        if (online === null) publish('status', { level: 'error', text: source + ' ' + detail });
        else if (!online) status(source + ' ' + (detail || '连接中断，正在重连…'), 'error');
        else {
          status(source + (userId ? ' 已连接。' : ' 已连接，请在私聊中发送配对码。'), 'success');
          service?.recover();
        }
      });
    },
    async close() {
      closed = true;
      service?.close();
      await transport.close();
    }
  };
}

function main(channel) {
  const input = readline.createInterface({ input: process.stdin });
  function publish(event, data) { process.stdout.write(JSON.stringify({ event, ...data, channel, source: BOT_FOLDERS[channel] }) + '\n'); }
  // 第三方 SDK 的调试输出可能含凭据、连接票据或消息内容，禁止转发至桌面日志。
  console.info = console.log = console.debug = console.warn = console.error = () => {};
  let session, closing = false;
  function fail() {
    if (closing) return;
    publish('transport', { level: 'error', text: '连接失败，请检查网络、应用凭据及机器人配置。' });
    process.exitCode = 1;
    input.close();
  }
  input.once('line', async line => {
    try {
      const config = JSON.parse(line);
      if (!config.appId || !config.appSecret || !['feishu', 'dingtalk', 'qqbot', 'wecom'].includes(channel)) return fail();
      const adapter = await import('./bot-' + channel + '.mjs');
      if (closing) return;
      session = createSession({ channel, config, transport: adapter.createTransport(config), publish });
      await session.start();
    } catch { fail(); }
  });
  input.once('close', async () => {
    closing = true;
    setTimeout(() => process.exit(), 1500).unref();
    try { await session?.close(); } finally { process.exit(); }
  });
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv[2]);
