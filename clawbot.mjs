// 归仓 · ClawBot：把手机微信里的 ClawBot 绑定到这台电脑，转发给它的内容保存到笔记库的「ClawBot」目录。
// 协议参考腾讯开源的 openclaw-weixin（MIT）：https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md
// 由桌面程序启动：标准输出每行一个 JSON 事件，标准输入每行一个 JSON 命令（bind / pin / cancel / unbind）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createBot } from './bot-core.mjs';
import { saveNote } from './bot-notes.mjs';
export * from './bot-notes.mjs';
export { channelsReply, shouldCheckLogin, clipAfterLogin } from './bot-core.mjs';


const root = path.dirname(fileURLToPath(import.meta.url));
const stateDir = path.join(root, 'state', 'clawbot');
const accountFile = path.join(stateDir, 'account.json');
const cursorFile = path.join(stateDir, 'cursor.txt');

const LOGIN_BASE = 'https://ilinkai.weixin.qq.com';
const CDN_BASE = 'https://novac2c.cdn.weixin.qq.com/c2c';
// 协议要求前三段写兼容的 openclaw-weixin 版本，宿主自己的版本放在后缀里。
const PLUGIN_VERSION = '3.0.0';
const CHANNEL_VERSION = PLUGIN_VERSION + '/guicang';
const CLIENT_VERSION = String(PLUGIN_VERSION.split('.').map(Number).reduce((value, part) => (value << 8) | (part & 0xff), 0));
const BOT_AGENT = 'Guicang/1.0';
export const FOLDER = 'ClawBot';

let account = null;
let binding = null; // 正在进行的扫码绑定：{ cancelled, pin }
let receiving = null; // 正在收消息时为 AbortController
let inboxKey;

function emit(event, data = {}) {
  process.stdout.write(JSON.stringify({ event, ...data }) + '\n');
}

function status(text, level = 'muted') { emit('status', { text, level }); }

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

// ---------- 接口 ----------

function appHeaders() {
  return { 'iLink-App-Id': 'bot', 'iLink-App-ClientVersion': CLIENT_VERSION };
}

function postHeaders(token) {
  const uin = Buffer.from(String(crypto.randomBytes(4).readUInt32BE(0)), 'utf8').toString('base64');
  return { ...appHeaders(), 'Content-Type': 'application/json', AuthorizationType: 'ilink_bot_token', 'X-WECHAT-UIN': uin,
    ...(token ? { Authorization: 'Bearer ' + token } : {}) };
}

async function getJson(url, timeoutMs) {
  const response = await fetch(url, { headers: appHeaders(), signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}

async function postJson(base, route, body, { token, timeoutMs = 15000, withBase = true, signal } = {}) {
  const payload = withBase ? { ...body, base_info: { channel_version: CHANNEL_VERSION, bot_agent: BOT_AGENT } } : body;
  const timeout = AbortSignal.timeout(timeoutMs);
  const response = await fetch(new URL(route, base.endsWith('/') ? base : base + '/'), {
    method: 'POST', headers: postHeaders(token), body: JSON.stringify(payload),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout
  });
  const text = await response.text();
  if (!response.ok) throw new Error('HTTP ' + response.status + ' ' + text.slice(0, 120));
  return text ? JSON.parse(text) : {};
}

// ---------- 扫码绑定 ----------

async function newQr() {
  const data = await postJson(LOGIN_BASE, 'ilink/bot/get_bot_qrcode?bot_type=3', { local_token_list: [] }, { withBase: false });
  if (!data.qrcode || !data.qrcode_img_content) throw new Error('没有拿到绑定二维码。');
  const { default: QRCode } = await import('qrcode');
  const file = path.join(stateDir, 'qr.png');
  await QRCode.toFile(file, data.qrcode_img_content, { margin: 2, width: 300 });
  emit('qr', { file });
  status('请用手机微信扫码，绑定 ClawBot。');
  return data.qrcode;
}

async function bind() {
  if (binding) return;
  const session = binding = { cancelled: false, pin: '' };
  try {
    stopReceiving();
    let qrcode = await newQr();
    let host = LOGIN_BASE, refreshes = 1, pinAsked = false;
    while (!session.cancelled) {
      const query = new URLSearchParams({ qrcode });
      if (session.pin) { query.set('verify_code', session.pin); session.pin = ''; }
      let result;
      try { result = await getJson(host + '/ilink/bot/get_qrcode_status?' + query, 40000); }
      catch { result = { status: 'wait' }; }
      if (session.cancelled) break;
      const state = String(result.status ?? 'wait');
      if (state.includes('need_verifycode')) {
        emit('pin', { retry: pinAsked });
        status(pinAsked ? '数字不对，请重新输入手机上显示的数字。' : '请输入手机微信上显示的数字。');
        pinAsked = true;
        while (!session.pin && !session.cancelled) await sleep(300);
        continue;
      }
      if (state === 'scaned') { status('已扫码，请在手机上确认。'); continue; }
      if (state === 'scaned_but_redirect' && result.redirect_host) { host = 'https://' + result.redirect_host; continue; }
      if (state === 'confirmed') {
        account = { token: result.bot_token, botId: result.ilink_bot_id, baseUrl: result.baseurl || LOGIN_BASE,
          userId: result.ilink_user_id, boundAt: new Date().toISOString() };
        fs.writeFileSync(accountFile, JSON.stringify(account, null, 2));
        try { fs.rmSync(cursorFile, { force: true }); fs.rmSync(path.join(stateDir, 'qr.png'), { force: true }); } catch { /* 不影响使用 */ }
        emit('bound', { botId: account.botId });
        startReceiving();
        return;
      }
      if (state === 'binded_redirect')
        throw new Error('这个 ClawBot 已经绑定在别的程序上。请在手机微信「我 → 设置 → 插件 → ClawBot」里解除绑定后重试。');
      if (state === 'expired' || state === 'verify_code_blocked') {
        if (++refreshes > 3) throw new Error('二维码多次过期，请稍后再试。');
        pinAsked = false;
        qrcode = await newQr();
        host = LOGIN_BASE;
      }
    }
    // 重新绑定时取消：继续用原来的绑定收消息。
    if (account) startReceiving();
    else status('已取消绑定。');
  } catch (error) {
    emit('bindFailed', { text: error.message });
    if (account) startReceiving();
    status('绑定未完成：' + error.message, 'error');
  } finally {
    if (binding === session) binding = null;
  }
}

function connectedText() {
  return 'ClawBot 已连接。链接和附件直接发，纯文字请发「存 文字」，查笔记请发「查 关键词」。';
}

// ---------- 收消息 ----------

// message_id 是 64 位整数，JSON 解析成数字会丢掉末几位；用内容条目自带的字符串编号（msg_id）。
export function messageId(message) {
  const itemId = /\d{6,}/.exec(String(message.item_list?.[0]?.msg_id ?? ''))?.[0];
  return itemId ?? String(message.create_time_ms ?? Date.now()) + '-' + (message.seq ?? 0);
}

export function fromWeChat(message, botId) {
  const items = (message.item_list ?? []).map(item => {
    const quote = item.ref_msg?.title || item.ref_msg?.message_item?.text_item?.text;
    if (item.type === 1) return { type: 'text', text: item.text_item?.text ?? '', quote };
    const type = { 2: 'image', 3: 'voice', 4: 'file', 5: 'video' }[item.type];
    if (!type || item.unsupported_item) return { type: 'unsupported', text: item.unsupported_item?.text };
    const holder = item[type + '_item'] ?? {};
    const ref = { media: holder.media, aeskey: holder.aeskey, kind: { 2: '图片', 3: '语音', 4: '文件', 5: '视频' }[item.type] };
    return { type, quote, name: holder.file_name, text: holder.text, ref, load: () => loadMedia(ref) };
  });
  return { id: messageId(message), sender: message.from_user_id, botId: message.to_user_id || botId,
    direct: !message.group_id && !message.chatroom_id && !message.room_id && message.message_type !== 2,
    time: message.create_time_ms, context: message.context_token, items };
}

function loadMedia(ref) { return download(ref.media, ref, ref.kind); }

export function saveMessage(message, vault) {
  return saveNote(fromWeChat(message), vault, 'clawbot');
}

let service;
function stopReceiving() {
  if (receiving) receiving.abort();
  receiving = null;
  service?.close();
  service = null;
}

async function startReceiving() {
  stopReceiving();
  const controller = receiving = new AbortController();
  const current = account;
  if (!current.userId || !current.botId) {
    status('ClawBot 绑定缺少用户身份，请重新绑定。', 'error');
    return;
  }
  const bot = service = createBot({ channel: 'clawbot', userId: current.userId, botId: current.botId,
    loadMedia, inboxKey: inboxKey || current.token,
    publish: emit, sendText: (target, text) => reply(current, target, text),
    sendImage: (target, file) => sendImage(current, target, file) });
  status(connectedText(), 'success');
  emit('connected', { botId: current.botId });
  try { await postJson(current.baseUrl, 'ilink/bot/msg/notifystart', {}, { token: current.token }); } catch { /* 只是通知，失败不影响收消息 */ }
  let cursor = fs.existsSync(cursorFile) ? fs.readFileSync(cursorFile, 'utf8') : '';
  let timeoutMs = 35000, failures = 0;
  while (!controller.signal.aborted) {
    let data;
    try {
      data = await postJson(current.baseUrl, 'ilink/bot/getupdates', { get_updates_buf: cursor },
        { token: current.token, timeoutMs: timeoutMs + 10000, signal: controller.signal });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error.name === 'TimeoutError') continue;
      failures++;
      if (failures === 3) status('ClawBot 暂时连不上微信服务器，正在重试…', 'error');
      await sleep(Math.min(60000, 2000 * failures));
      continue;
    }
    const code = data.ret || data.errcode || 0;
    if (code === -14) {
      // 会话失效：通常是在手机上解绑了 ClawBot，或被其他程序重新绑定。
      fs.rmSync(accountFile, { force: true });
      account = null;
      stopReceiving();
      emit('unbound', { text: 'ClawBot 的绑定已失效，请重新绑定。' });
      status('ClawBot 的绑定已失效（可能在手机上解绑了），请重新绑定。', 'error');
      return;
    }
    if (code) {
      failures++;
      await sleep(Math.min(60000, 2000 * failures));
      continue;
    }
    if (failures >= 3) status(connectedText(), 'success');
    failures = 0;
    if (data.longpolling_timeout_ms) timeoutMs = data.longpolling_timeout_ms;
    // 同一批消息全部落盘后才能推进游标。部分写入时重拉，由收件箱按消息号去重。
    if (controller.signal.aborted) return;
    try {
      const work = [];
      for (const message of data.msgs ?? []) {
        if (message.message_type !== 2) work.push(bot.handle(fromWeChat(message, current.botId)));
      }
      if (data.get_updates_buf) {
        fs.writeFileSync(cursorFile + '.tmp', data.get_updates_buf, { flush: true });
        fs.renameSync(cursorFile + '.tmp', cursorFile);
        cursor = data.get_updates_buf;
      }
      await Promise.all(work);
    } catch {
      status('ClawBot 待处理队列写入失败，正在重试，请检查磁盘空间。', 'error');
      await sleep(5000);
    }
  }
}

// 发消息：接口出错时 HTTP 仍是 200，要看返回的 ret / errcode。
async function sendMessage(current, msg) {
  const result = await postJson(current.baseUrl, 'ilink/bot/sendmessage', { msg }, { token: current.token });
  const code = result?.ret || result?.errcode;
  if (code) throw new Error('微信拒绝发送（' + code + (result.errmsg ? ' ' + result.errmsg : '') + '）');
  return result;
}


async function reply(current, message, text) {
  await sendMessage(current, {
    from_user_id: '', to_user_id: message.sender, client_id: 'guicang-' + crypto.randomUUID(),
    message_type: 2, message_state: 2, context_token: message.context,
    item_list: [{ type: 1, text_item: { text } }]
  });
}

// 发图片：按协议用 AES-128-ECB 加密后上传到微信 CDN，再发送图片消息（参考 openclaw-weixin 的 cdn/upload）。
async function sendImage(current, target, file) {
  const plain = fs.readFileSync(file);
  const key = crypto.randomBytes(16);
  const filekey = crypto.randomBytes(16).toString('hex');
  const cipher = crypto.createCipheriv('aes-128-ecb', key, null);
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const upload = await postJson(current.baseUrl, 'ilink/bot/getuploadurl', {
    filekey, media_type: 1, to_user_id: target.sender, rawsize: plain.length,
    rawfilemd5: crypto.createHash('md5').update(plain).digest('hex'), filesize: encrypted.length,
    no_need_thumb: true, aeskey: key.toString('hex')
  }, { token: current.token });
  const url = upload.upload_full_url?.trim() || (upload.upload_param
    ? CDN_BASE + '/upload?encrypted_query_param=' + encodeURIComponent(upload.upload_param) + '&filekey=' + encodeURIComponent(filekey) : '');
  if (!url) throw new Error('微信没有返回上传地址' + (upload.errmsg ? '（' + upload.errmsg + '）' : ''));
  let param = '';
  for (let attempt = 1; attempt <= 3 && !param; attempt++) {
    try {
      const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' },
        body: encrypted, signal: AbortSignal.timeout(30000) });
      if (response.status >= 400 && response.status < 500) throw new Error('上传被拒绝（' + response.status + '）');
      param = response.status === 200 ? response.headers.get('x-encrypted-param') ?? '' : '';
    } catch (error) {
      if (attempt === 3 || /被拒绝/.test(error.message)) throw error;
    }
    if (!param) await sleep(1000 * attempt);
  }
  if (!param) throw new Error('图片上传失败');
  await sendMessage(current, {
    from_user_id: '', to_user_id: target.sender, client_id: 'guicang-' + crypto.randomUUID(),
    message_type: 2, message_state: 2, context_token: target.context,
    item_list: [{ type: 2, image_item: { media: { encrypt_query_param: param,
      aes_key: Buffer.from(key.toString('hex')).toString('base64'), encrypt_type: 1 }, mid_size: encrypted.length } }]
  });
}

// ---------- 媒体 ----------

function aesKey(holder, media) {
  if (holder?.aeskey && /^[0-9a-f]{32}$/i.test(holder.aeskey)) return Buffer.from(holder.aeskey, 'hex');
  if (!media?.aes_key) return null;
  const decoded = Buffer.from(media.aes_key, 'base64');
  if (decoded.length === 16) return decoded;
  if (decoded.length === 32 && /^[0-9a-f]{32}$/i.test(decoded.toString('ascii'))) return Buffer.from(decoded.toString('ascii'), 'hex');
  throw new Error('无法识别的媒体密钥');
}

// 微信 CDN 解析出的部分节点连不上，换一次连接通常就好，所以失败后重试。
async function download(media, holder, kind) {
  if (!media?.encrypt_query_param && !media?.full_url) throw new Error(kind + '没有下载地址');
  const url = media.full_url || CDN_BASE + '/download?encrypted_query_param=' + encodeURIComponent(media.encrypt_query_param);
  let lastError;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(180000) });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      let bytes = Buffer.from(await response.arrayBuffer());
      const key = aesKey(holder, media);
      if (key) {
        const decipher = crypto.createDecipheriv('aes-128-ecb', key, null);
        bytes = Buffer.concat([decipher.update(bytes), decipher.final()]);
      }
      return bytes;
    } catch (error) {
      lastError = error;
      await sleep(1000 * attempt);
    }
  }
  throw new Error(kind + '下载失败（' + (lastError.cause?.code || lastError.message) + '）');
}

// ---------- 主程序 ----------

function unbind() {
  stopReceiving();
  if (binding) binding.cancelled = true;
  const current = account;
  account = null;
  fs.rmSync(accountFile, { force: true });
  fs.rmSync(cursorFile, { force: true });
  if (current) postJson(current.baseUrl, 'ilink/bot/msg/notifystop', {}, { token: current.token }).catch(() => {});
  emit('unbound', { text: '已在电脑上解除 ClawBot。' });
  status('已在电脑上解除 ClawBot。手机微信「设置 → 插件 → ClawBot」里也可以解绑。');
}

function main() {
  fs.mkdirSync(stateDir, { recursive: true });
  try { account = JSON.parse(fs.readFileSync(accountFile, 'utf8')); } catch { account = null; }
  function start() {
    if (account?.token) startReceiving();
    else { account = null; emit('unbound', { text: '' }); }
  }
  if (!process.argv.includes('--desktop')) start();
  const input = readline.createInterface({ input: process.stdin });
  input.on('line', line => {
    let command;
    try { command = JSON.parse(line); } catch { return; }
    if (command.cmd === 'init' && !inboxKey && command.value) { inboxKey = command.value; start(); }
    else if (command.cmd === 'bind') bind();
    else if (command.cmd === 'pin' && binding && /^\d{1,10}$/.test(String(command.value))) binding.pin = String(command.value);
    else if (command.cmd === 'cancel' && binding) binding.cancelled = true;
    else if (command.cmd === 'unbind') unbind();
  });
  // 桌面程序退出时标准输入关闭，随之结束。
  input.on('close', () => {
    stopReceiving();
    const current = account;
    const done = () => process.exit(0);
    if (!current) return done();
    postJson(current.baseUrl, 'ilink/bot/msg/notifystop', {}, { token: current.token, timeoutMs: 3000 }).then(done, done);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
