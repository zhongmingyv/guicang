import { QQBot } from '@tencent-connect/qqbot-nodejs';

// QQ SDK 的 GROUP_AND_C2C 订阅同时包含群聊。只接受 C2C，回信始终取原发送人的 openid。
function incoming(msg, appId) {
  const sender = msg.author?.id || msg.senderId;
  if (msg.kind !== 'c2c' || msg.author?.isBot || msg.senderIsBot || !sender || !msg.messageId) return;
  const items = [];
  if (msg.content?.trim()) items.push({ type: 'text', text: msg.content });
  for (const part of msg.attachments ?? []) {
    const mime = part.content_type ?? '';
    const type = part.voice_wav_url || /^audio\//.test(mime) ? 'voice' :
      /^image\//.test(mime) ? 'image' : /^video\//.test(mime) ? 'video' : 'file';
    const url = part.voice_wav_url || part.url;
    if (!url) continue;
    items.push({ type, name: part.filename, text: part.asr_refer_text, ref: url,
      extension: part.voice_wav_url ? '.wav' : '.amr' });
  }
  return { id: msg.messageId, sender, botId: appId, context: msg.messageId, direct: true,
    time: Date.parse(msg.timestamp) || Date.now(), items };
}

const target = msg => ({ scope: 'c2c', targetId: msg.sender, msgId: msg.context });
export function createTransport({ appId, appSecret }, Client = QQBot, request = fetch) {
  const bot = new Client({ appId, appSecret, transport: 'websocket', intents: 1 << 25 });
  let closed = false;
  return {
    connect(receive, status) {
      bot.on('ready', () => status(true));
      bot.on('resumed', () => status(true));
      bot.on('disconnected', () => status(false));
      bot.on('error', () => status(null, '收发异常，请检查应用权限和连接。'));
      bot.on('message', async (_, msg) => {
        if (closed) return;
        try {
          const message = incoming(msg, appId);
          if (message) await receive(message);
        } catch { status(null, '消息入队失败，请检查磁盘空间。'); }
      });
      // start() 的 Promise 一直等到连接结束才返回。
      bot.start().catch(() => {
        if (!closed) status(false, '连接失败，请确认 App ID、App Secret 和单聊权限。');
      });
    },
    async loadMedia(ref) {
      const url = new URL(ref.startsWith('//') ? 'https:' + ref : ref);
      if (url.protocol !== 'https:' || !/\.(?:qq\.com(?:\.cn)?|qpic\.cn|gtimg\.cn|qlogo\.cn)$/i.test(url.hostname))
        throw new Error('无效的 QQ 附件地址');
      const result = await request(url, { redirect: 'error', signal: AbortSignal.timeout(120000) });
      if (!result.ok) throw new Error('QQ 附件下载失败');
      let total = 0;
      const chunks = [];
      for await (const chunk of result.body) {
        total += chunk.length;
        if (total > 100 * 1024 * 1024) throw new Error('QQ 附件超过 100 MB');
        chunks.push(chunk);
      }
      return Buffer.concat(chunks);
    },
    async sendText(msg, text) {
      try { await bot.sendText(target(msg), text); }
      catch { throw new Error('QQ 私聊发送失败，请检查回复时限、发送次数或链接限制。'); }
    },
    async sendImage(msg, file) {
      try { await bot.sendImage(target(msg), { localPath: file }); }
      catch { throw new Error('QQ 图片发送失败，请检查富媒体权限和回复时限。'); }
    },
    close() { closed = true; bot.stop(); }
  };
}
