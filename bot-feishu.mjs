import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { createLarkChannel } from '@larksuiteoapi/node-sdk';

async function download(client, messageId, resource) {
  // 用户发给机器人的资源要走「获取消息中的资源文件」，不能用应用自己的素材接口。
  try {
    const result = await client.rawClient.im.v1.messageResource.get({
      path: { message_id: messageId, file_key: resource.fileKey },
      params: { type: resource.type === 'image' ? 'image' : 'file' }
    });
    const chunks = [];
    let total = 0;
    for await (const chunk of result.getReadableStream()) {
      total += chunk.length;
      if (total > 100 * 1024 * 1024) throw new Error();
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } catch { throw new Error('飞书附件下载失败，请检查资源权限和文件大小。'); }
}

function incoming(client, appId, msg) {
  if (msg.chatType !== 'p2p' || !msg.senderId?.startsWith('ou_') || !msg.messageId ||
      (msg.raw?.sender?.sender_type && msg.raw.sender.sender_type !== 'user')) return null;
  const items = [];
  const resources = msg.resources ?? [];
  if (msg.content && (!resources.length || ['text', 'post', 'merge_forward'].includes(msg.rawContentType)))
    items.push({ type: 'text', text: msg.content });
  for (const resource of resources) {
    if (!resource.fileKey || resource.type === 'sticker') continue;
    const type = resource.type === 'audio' ? 'voice' : resource.type;
    if (!['image', 'file', 'voice', 'video'].includes(type)) continue;
    items.push({ type, name: resource.fileName, extension: '.opus',
      ref: { messageId: msg.messageId, fileKey: resource.fileKey, type: resource.type } });
  }
  return { id: msg.messageId, time: msg.createTime, sender: msg.senderId, botId: appId,
    direct: true, context: msg.chatId, items };
}

function card(text, actions, token) {
  const labels = { 8: '上一页', 9: '下一页', 0: '退出' };
  const elements = [{ tag: 'div', text: { tag: 'plain_text', content: text } }];
  for (let i = 0; i < actions.length; i += 5) {
    elements.push({ tag: 'action', actions: actions.slice(i, i + 5).map(command => ({
      tag: 'button', type: command === '继续' ? 'primary' : 'default',
      text: { tag: 'plain_text', content: labels[command] ?? command }, value: { command, token }
    })) });
  }
  return { config: { wide_screen_mode: true, enable_forward: false }, elements };
}

export function createTransport({ appId, appSecret, userId }, makeClient = createLarkChannel) {
  const client = makeClient({ appId, appSecret, transport: 'websocket', includeRawEvent: true,
    // SDK 默认会合并短时间内收到的消息。归仓按消息编号归档，指令和附件也必须逐条处理。
    safety: { batch: { text: { delayMs: 0 } } },
    policy: userId ? { dmMode: 'allowlist', dmAllowlist: [userId] } : { dmMode: 'open' },
    logger: { trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {} } });
  let menu, closed = false, retry;
  return {
    loadMedia: ref => download(client, ref.messageId, ref),
    async connect(receive, status) {
      client.on('message', msg => {
        const message = incoming(client, appId, msg);
        if (message) return receive(message);
      });
      client.on('cardAction', evt => {
        const { command, token } = evt.action?.value ?? {};
        if (!menu || menu.token !== token || menu.messageId !== evt.messageId || menu.chatId !== evt.chatId ||
            menu.sender !== evt.operator?.openId || !menu.actions.includes(command)) return;
        const { sender, chatId } = menu;
        menu = null;
        return receive({ id: 'action-' + token, botId: appId, direct: true, action: true,
          sender, context: chatId, items: [{ type: 'text', text: command }] });
      });
      client.on('reconnecting', () => status(false));
      client.on('reconnected', () => status(true));
      client.on('error', () => status(null, '处理消息失败，请检查应用权限和事件订阅。'));
      async function connect() {
        try {
          await client.connect();
          if (!closed) status(true);
        } catch {
          if (closed) return;
          status(false, '连接失败，请检查应用凭据和长连接配置，稍后重试。');
          retry = setTimeout(connect, 30000);
        }
      }
      await connect();
    },
    async sendText(target, text, actions) {
      menu = null;
      if (actions?.length && target.context) {
        const token = crypto.randomUUID();
        try {
          const sent = await client.send(target.sender, { card: card(text, actions, token) });
          menu = { token, messageId: sent.messageId, sender: target.sender, chatId: target.context, actions };
          return;
        } catch { /* 卡片不可用时保留纯文字数字菜单 */ }
      }
      try { await client.send(target.sender, { text }); }
      catch { throw new Error('飞书消息发送失败'); }
    },
    async sendImage(target, file) {
      try { await client.send(target.sender, { image: { source: await fs.readFile(file) } }); }
      catch { throw new Error('飞书图片发送失败，请检查图片上传和发消息权限'); }
    },
    async close() {
      closed = true;
      clearTimeout(retry);
      await client.disconnect();
    }
  };
}
