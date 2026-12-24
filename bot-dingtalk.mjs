import fs from 'node:fs/promises';
import { DWClient, TOPIC_ROBOT } from 'dingtalk-stream';

const api = 'https://api.dingtalk.com/v1.0/';
const maxBytes = 100 * 1024 * 1024;

function incoming(data, appId, robotCode) {
  if (String(data.conversationType) !== '1' || !data.senderStaffId || !data.msgId ||
      (data.robotCode && data.robotCode !== robotCode) ||
      (data.senderCorpId && data.chatbotCorpId && data.senderCorpId !== data.chatbotCorpId)) return null;
  const items = [];
  const content = data.content ?? {};
  function media(type, info) {
    const code = info.downloadCode || info.pictureDownloadCode;
    if (code) items.push({ type, name: info.fileName, extension: '.amr', text: info.recognition,
      ref: code });
  }
  switch (data.msgtype) {
    case 'text':
      if (data.text?.content) items.push({ type: 'text', text: data.text.content });
      break;
    case 'picture': media('image', content); break;
    case 'audio': media('voice', content); break;
    case 'video': media('video', content); break;
    case 'file': media('file', content); break;
    case 'richText':
      for (const part of content.richText ?? []) {
        if (part.text) items.push({ type: 'text', text: part.text });
        else media('image', part);
      }
      break;
    case 'link':
      if (content.messageUrl || content.url) items.push({ type: 'text', text: '[链接] ' +
        (content.title ?? '') + '\n' + (content.messageUrl || content.url) });
      break;
  }
  return { id: data.msgId, time: Number(data.createAt), sender: data.senderStaffId, botId: appId, direct: true, items };
}

export function createTransport({ appId, appSecret, robotCode = appId }, Client = DWClient, request = fetch) {
  const stream = new Client({ clientId: appId, clientSecret: appSecret, subscriptions: [],
    ua: 'Guicang/1.0', autoReconnect: true, keepAlive: true, debug: false });
  let token, expires = 0, monitor;
  async function post(endpoint, data, accessToken) {
    const result = await request(api + endpoint, { method: 'POST', signal: AbortSignal.timeout(20000),
      headers: { 'Content-Type': 'application/json', ...(accessToken ? { 'x-acs-dingtalk-access-token': accessToken } : {}) },
      body: JSON.stringify(data) });
    if (!result.ok) throw new Error('钉钉接口请求失败');
    const body = await result.json();
    if (body.code || body.errcode) throw new Error('钉钉拒绝了请求');
    return body;
  }
  async function accessToken() {
    if (token && Date.now() < expires) return token;
    const data = await post('oauth2/accessToken', { appKey: appId, appSecret });
    if (!data.accessToken) throw new Error('无法获取钉钉应用凭证');
    expires = Date.now() + Math.max(0, (data.expireIn || 7200) - 120) * 1000;
    return token = data.accessToken;
  }
  // 使用单聊接口，抓全文等异步任务不依赖临时 sessionWebhook，也不把它写入队列。
  async function send(sender, msgKey, params) {
    const result = await post('robot/oToMessages/batchSend', {
      robotCode, userIds: [sender], msgKey, msgParam: JSON.stringify(params)
    }, await accessToken());
    if (result.invalidStaffIdList?.length || result.flowControlledStaffIdList?.length || !result.processQueryKey)
      throw new Error('钉钉单聊消息未送出');
  }
  async function download(downloadCode) {
    try {
      const { downloadUrl } = await post('robot/messageFiles/download', { robotCode, downloadCode }, await accessToken());
      if (new URL(downloadUrl).protocol !== 'https:') throw new Error();
      const response = await request(downloadUrl, { signal: AbortSignal.timeout(120000) });
      if (!response.ok || Number(response.headers.get('content-length')) > maxBytes) throw new Error();
      const chunks = [];
      let total = 0;
      for await (const chunk of response.body) {
        total += chunk.length;
        if (total > maxBytes) throw new Error();
        chunks.push(chunk);
      }
      return Buffer.concat(chunks);
    } catch { throw new Error('钉钉附件下载失败，请检查资源权限和文件大小。'); }
  }

  return {
    loadMedia: download,
    async connect(receive, status) {
      stream.registerCallbackListener(TOPIC_ROBOT, packet => {
        try {
          const msg = incoming(JSON.parse(packet.data), appId, robotCode);
          const work = msg && receive(msg);
          stream.socketCallBackResponse(packet.headers.messageId, { success: true });
          Promise.resolve(work).catch(() => status(null, '消息处理失败，请重试。'));
        } catch { status(null, '消息接收失败，请检查磁盘空间和机器人配置。'); }
      });
      let online;
      function check() {
        const connected = stream.connected;
        if (connected === online) return;
        online = connected;
        status(connected, connected ? '' : '等待连接，请检查应用凭据、网络和 Stream 模式。');
      }
      monitor = setInterval(check, 3000);
      await stream.connect();
      check();
    },
    async sendText(target, text) {
      try { await send(target.sender, 'sampleText', { content: text }); }
      catch { throw new Error('钉钉发送失败，请检查应用权限和机器人编码'); }
    },
    async sendImage(target, file) {
      // 二维码只上传至钉钉，用文件消息保留原图，避免使用需公开访问的图床。
      try {
        const bytes = await fs.readFile(file);
        const type = bytes[0] === 0xff ? 'jpg' : 'png';
        const fileName = '归仓登录.' + type;
        const form = new FormData();
        form.append('media', new Blob([bytes], { type: type === 'jpg' ? 'image/jpeg' : 'image/png' }), fileName);
        const params = new URLSearchParams({ access_token: await accessToken(), type: 'file' });
        const response = await request('https://oapi.dingtalk.com/media/upload?' + params, {
          method: 'POST', body: form, signal: AbortSignal.timeout(30000)
        });
        const result = await response.json();
        if (!response.ok || result.errcode || !result.media_id) throw new Error();
        await send(target.sender, 'sampleFile', { mediaId: result.media_id, fileName, fileType: type });
      } catch { throw new Error('钉钉原图发送失败，请检查媒体上传和单聊发送权限'); }
    },
    async close() {
      clearInterval(monitor);
      stream.disconnect();
    }
  };
}
