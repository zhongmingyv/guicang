import fs from 'node:fs/promises';
import { WSClient } from '@wecom/aibot-node-sdk';

function incoming(body, appId) {
  if (body?.chattype !== 'single' || body.chatid || body.aibotid !== appId ||
      !body.from?.userid || !body.msgid) return;
  const items = [];
  const parts = body.msgtype === 'mixed' ? body.mixed?.msg_item ?? [] : [body];
  for (const part of parts) {
    const type = part.msgtype, info = part[type];
    if (type === 'text' && info?.content) items.push({ type, text: info.content });
    // 企业微信的语音回调仅带转写，不把转写当作可执行的聊天指令。
    if (type === 'voice' && info?.content) items.push({ type: 'transcript', text: info.content });
    if (['image', 'file', 'video'].includes(type) && info?.url)
      items.push({ type, name: info.filename, ref: { url: info.url, aeskey: info.aeskey } });
  }
  const time = Number(body.create_time);
  return { id: body.msgid, time: time < 1e12 ? time * 1000 : time, botId: appId,
    direct: true, sender: body.from.userid, items };
}

export function createTransport({ appId, appSecret }, Client = WSClient) {
  const client = new Client({ botId: appId, secret: appSecret, maxReconnectAttempts: -1,
    requestTimeout: 120000, logger: { debug() {}, info() {}, warn() {}, error() {} } });
  let closed = false;
  return {
    connect(receive, status) {
      client.on('authenticated', () => status(true));
      client.on('disconnected', () => status(false));
      client.on('error', () => status(null, '连接异常，请检查 Bot ID、Secret 和长连接设置。'));
      client.on('message', async frame => {
        if (closed) return;
        try {
          const message = incoming(frame.body, appId);
          if (message) await receive(message);
        } catch { status(null, '消息入队失败，请检查磁盘空间。'); }
      });
      client.connect();
    },
    async loadMedia({ url, aeskey }) {
      const address = new URL(url);
      if (address.protocol !== 'https:' || !/\.(?:qq\.com|wecom\.work|qpic\.cn)$/i.test(address.hostname))
        throw new Error('无效的企业微信附件地址');
      return client.downloadFile(url, aeskey);
    },
    // 只主动发给已校验的私聊用户，延时回执不依赖原回调的短期 req_id。
    async sendText(msg, text) {
      try { await client.sendMessage(msg.sender, { msgtype: 'markdown', markdown: { content: text } }); }
      catch { throw new Error('企业微信私聊发送失败，请检查机器人可用范围和发送权限。'); }
    },
    async sendImage(msg, file) {
      try {
        const bytes = await fs.readFile(file);
        const result = await client.uploadMedia(bytes, { type: 'image', filename: bytes[0] === 255 ? '归仓登录.jpg' : '归仓登录.png' });
        await client.sendMediaMessage(msg.sender, 'image', result.media_id);
      } catch { throw new Error('企业微信图片发送失败，请检查素材上传权限。'); }
    },
    close() { closed = true; client.disconnect(); }
  };
}
