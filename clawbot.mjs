// 归仓 · ClawBot：把手机微信里的 ClawBot 绑定到这台电脑，转发给它的内容保存到笔记库的「ClawBot」目录。
// 协议参考腾讯开源的 openclaw-weixin（MIT）：https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md
// 由桌面程序启动：标准输出每行一个 JSON 事件，标准输入每行一个 JSON 命令（bind / pin / cancel / unbind）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const stateDir = path.join(root, 'state', 'clawbot');
const accountFile = path.join(stateDir, 'account.json');
const cursorFile = path.join(stateDir, 'cursor.txt');
const seenFile = path.join(stateDir, 'seen.json');
const settingsFile = path.join(root, 'state', 'settings.json');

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
  return 'ClawBot 已连接。在手机微信里把内容转发给 ClawBot，就会保存到笔记库的「' + FOLDER + '」目录。';
}

// ---------- 收消息 ----------

function readSeen() {
  try { return JSON.parse(fs.readFileSync(seenFile, 'utf8')); } catch { return []; }
}

function markSeen(id) {
  const seen = readSeen().filter(value => value !== id);
  seen.push(id);
  fs.writeFileSync(seenFile, JSON.stringify(seen.slice(-2000)));
}

function stopReceiving() {
  if (receiving) receiving.abort();
  receiving = null;
}

async function startReceiving() {
  stopReceiving();
  const controller = receiving = new AbortController();
  const current = account;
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
      receiving = null;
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
    if (data.get_updates_buf) { cursor = data.get_updates_buf; fs.writeFileSync(cursorFile, cursor); }
    for (const message of data.msgs ?? []) {
      if (controller.signal.aborted) return;
      if (message.message_type === 2) continue; // 机器人自己发出的消息
      const id = messageId(message);
      if (readSeen().includes(id)) continue;
      let answer;
      try {
        const saved = await saveMessage(message, readVault());
        answer = saved.reply;
        if (saved.title) emit('saved', { title: saved.title, file: saved.file });
        if (saved.clip) queueClip(saved.clip, message);
      } catch (error) {
        answer = '⚠️ 没有保存：' + error.message;
        status('ClawBot 收到的内容没有保存：' + error.message, 'error');
      }
      markSeen(id);
      await reply(current, message, answer);
    }
  }
}

async function reply(current, message, text) {
  if (!text) return;
  try {
    await postJson(current.baseUrl, 'ilink/bot/sendmessage', { msg: {
      from_user_id: '', to_user_id: message.from_user_id, client_id: 'guicang-' + crypto.randomUUID(),
      message_type: 2, message_state: 2, context_token: message.context_token,
      item_list: [{ type: 1, text_item: { text } }]
    } }, { token: current.token });
  } catch { /* 回复失败不影响已经保存的内容 */ }
}

function readVault() {
  let vault;
  try { vault = JSON.parse(fs.readFileSync(settingsFile, 'utf8').replace(/^\uFEFF/, '')).Vault; } catch { /* 下面统一提示 */ }
  if (typeof vault !== 'string' || !path.isAbsolute(vault) || !fs.existsSync(vault) || !fs.statSync(vault).isDirectory())
    throw new Error('归仓还没有选择笔记库，请先在电脑上的归仓里选择。');
  return vault;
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

function sniff(bytes) {
  const hex = bytes.subarray(0, 12).toString('hex');
  if (hex.startsWith('ffd8ff')) return '.jpg';
  if (hex.startsWith('89504e47')) return '.png';
  if (hex.startsWith('47494638')) return '.gif';
  if (hex.startsWith('52494646') && hex.slice(16, 24) === '57454250') return '.webp';
  if (hex.slice(8, 16) === '66747970') return '.mp4';
  if (bytes.subarray(0, 12).toString('latin1').includes('#!SILK')) return '.silk';
  if (hex.startsWith('2321414d52')) return '.amr';
  return '';
}

// 微信语音是 SILK 格式，转成 WAV 后系统播放器和 Obsidian 都能直接播放。
export async function silkToWav(silk) {
  const { decode } = await import('silk-wasm');
  const rate = 24000;
  const { data } = await decode(silk, rate);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.byteLength, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(data.byteLength, 40);
  return Buffer.concat([header, Buffer.from(data.buffer, data.byteOffset, data.byteLength)]);
}

// 读取 zip（合并转发的聊天记录以 zip 文件发来）。只支持不加密的存储和 deflate 压缩，足够处理微信生成的包。
export function readZip(buffer) {
  let end = -1;
  for (let index = buffer.length - 22; index >= Math.max(0, buffer.length - 65558); index--)
    if (buffer.readUInt32LE(index) === 0x06054b50) { end = index; break; }
  if (end < 0) throw new Error('不是有效的 zip 文件');
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  const entries = new Map();
  for (let index = 0; index < count; index++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('zip 目录损坏');
    const method = buffer.readUInt16LE(offset + 10);
    const compressed = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const local = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8').replace(/\\/g, '/');
    offset += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith('/')) continue;
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const raw = buffer.subarray(start, start + compressed);
    entries.set(name, () => method === 0 ? Buffer.from(raw) : method === 8 ? zlib.inflateRawSync(raw) : null);
  }
  return entries;
}

// ---------- 写笔记 ----------

function safeName(value, fallback) {
  const name = String(value ?? '').replace(/[<>:"/\\|?*\[\]#^\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  const extension = /\.[A-Za-z0-9]{1,12}$/.exec(name)?.[0] ?? '';
  const stem = Array.from(name.slice(0, name.length - extension.length)).slice(0, 60).join('').trim().replace(/^[. ]+|[. ]+$/g, '');
  return (stem || fallback) + extension;
}

function linkPath(value) {
  return value.replace(/[%\s()<>\[\]#?^|\\`]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
}

function escapeText(text) {
  return text.replace(/([\\<>`*_\[\]#~!|])/g, '\\$1').replace(/^(\s*[-+]|\s*\d+\.) (?=\S)/gm, '\\$1 ');
}

// 文字里的网址写成可点击的链接，其余字符转义，避免被当成 Markdown 语法。
function textWithLinks(text) {
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'，。；）】]+/g)) {
    parts.push(escapeText(text.slice(last, match.index)), '<' + match[0] + '>');
    last = match.index + match[0].length;
  }
  parts.push(escapeText(text.slice(last)));
  return parts.join('');
}

function embed(name) {
  const target = linkPath('../附件/' + name);
  if (/\.(?:mp4|mov|m4v|webm)$/i.test(name)) return '![](' + target + ')\n[▶ 打开视频](' + target + ')';
  if (/\.(?:png|jpe?g|gif|webp|bmp)$/i.test(name)) return '![](' + target + ')';
  if (/\.(?:wav|mp3|m4a|amr|silk)$/i.test(name)) return '![](' + target + ')\n[🔊 播放语音](' + target + ')';
  return '[📎 ' + name.split('/').pop().replace(/[\[\]\\]/g, ' ') + '](' + target + ')';
}

function dateText(ms) {
  const date = new Date(ms);
  const pad = value => String(value).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}

// 分享卡片会变成「[链接] 标题网址」这样的文字；转发单条消息时前面还有发送人和时间两行。
export function parseShared(text) {
  const lines = text.split(/\r?\n/);
  let author = '', sentAt = '';
  if (lines.length >= 3 && /^\d{4}年\d{1,2}月\d{1,2}日 \d{1,2}:\d{2}$/.test(lines[1].trim())) {
    author = lines[0].trim();
    sentAt = lines[1].trim();
    lines.splice(0, 2);
  }
  const body = lines.join('\n').trim();
  const url = /https?:\/\/[^\s<>"'，。；）】]+/.exec(body)?.[0] ?? '';
  const card = /^\[(链接|视频号|小程序|公众号|音乐|视频)\]\s*([\s\S]*?)\s*(?:https?:\/\/\S+)?\s*$/.exec(body);
  let title = '';
  if (card) title = card[2].replace(/\s+/g, ' ').trim();
  else if (/复制打开抖音|v\.douyin\.com/.test(body)) {
    const share = /【(.+?)】\s*([^\n]*?)\s*https?:/.exec(body);
    if (share) title = (share[1] + ' ' + share[2]).replace(/\.\.\.$/, '').trim();
  }
  return { author, sentAt, body, url, title, kind: card?.[1] ?? '' };
}

// 把合并转发的「聊天记录.txt」转成 Markdown：每条写明发送人和时间，嵌套的记录用引用块分层，图片嵌入，链接可点击。
export function chatRecordMarkdown(text, files) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const indentOf = line => Math.floor((line.length - line.trimStart().length) / 4);
  const senders = lines.filter(line => line.trim().startsWith('·') && line.trim() !== '·[聊天记录]');
  const base = senders.length ? Math.min(...senders.map(indentOf)) : 0;
  const out = [];
  const links = [];
  let count = 0, pendingSender = null;
  const push = (level, value) => {
    const prefix = '> '.repeat(Math.max(0, level));
    if (out.length && out[out.length - 1] !== prefix.trimEnd()) out.push(prefix.trimEnd());
    out.push(...value.split('\n').map(part => prefix + part));
  };
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const level = indentOf(line) - base;
    if (trimmed === '·[聊天记录]') continue;
    if (trimmed.startsWith('·')) { pendingSender = trimmed.slice(1).trim(); count++; continue; }
    if (pendingSender !== null && /^\d{4}年\d{1,2}月\d{1,2}日 \d{1,2}:\d{2}$/.test(trimmed)) {
      push(level, '**' + escapeText(pendingSender) + '** · ' + trimmed);
      pendingSender = null;
      continue;
    }
    if (pendingSender !== null) { push(level, '**' + escapeText(pendingSender) + '**'); pendingSender = null; }
    let match;
    if (trimmed === '[聊天记录]') push(level, '📂 聊天记录：');
    else if ((match = /^\[(图片|视频|文件|表情)\]\s*(.+)$/.exec(trimmed))) {
      const file = files.get(match[2].trim());
      push(level, file ? embed(file) : '[' + match[1] + '] ' + escapeText(match[2]) + '（聊天记录里没有附带）');
    } else if ((match = /^\[(链接|视频号|小程序|公众号|音乐)\]\s*(.*?)\s*(https?:\/\/\S+)?$/.exec(trimmed))) {
      const label = { 链接: '🔗', 视频号: '🎬 视频号', 小程序: '🧩 小程序', 公众号: '📰 公众号', 音乐: '🎵' }[match[1]];
      const title = match[2].replace(/\s+/g, ' ').trim() || match[3] || match[1];
      if (match[3]) links.push({ title, url: match[3] });
      push(level, label + ' ' + (match[3] ? '[' + escapeText(title) + '](<' + match[3] + '>)' : escapeText(title)));
    } else {
      for (const url of trimmed.match(/https?:\/\/[^\s<>"'，。；）】]+/g) ?? []) links.push({ title: '', url });
      push(level, textWithLinks(trimmed));
    }
  }
  return { body: out.join('\n'), count, links };
}

function frontmatter(note) {
  const lines = ['---', 'title: ' + JSON.stringify(note.title), 'source: ' + JSON.stringify(note.source ?? ''),
    'source_plugin: ' + JSON.stringify(FOLDER), 'source_id: ' + JSON.stringify(note.id),
    'author: ' + JSON.stringify(note.author ?? ''), 'received: ' + JSON.stringify(note.received),
    'archived: ' + JSON.stringify(new Date().toISOString()), 'tags:'];
  for (const tag of new Set(['ClawBot', '收藏', ...(note.tags ?? [])])) lines.push('  - ' + JSON.stringify(tag));
  lines.push('---');
  return lines;
}

function folder(parent, name) {
  const directory = path.join(parent, name);
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

// message_id 是 64 位整数，JSON 解析成数字会丢掉末几位；用内容条目自带的字符串编号（msg_id）。
export function messageId(message) {
  const itemId = /\d{6,}/.exec(String(message.item_list?.[0]?.msg_id ?? ''))?.[0];
  return itemId ?? String(message.create_time_ms ?? Date.now()) + '-' + (message.seq ?? 0);
}

// 保存一条 ClawBot 消息：返回要回复给用户的文字，以及笔记标题和路径。
export async function saveMessage(message, vault) {
  const items = message.item_list ?? [];
  const received = new Date(message.create_time_ms || Date.now()).toISOString();
  const when = dateText(message.create_time_ms || Date.now());
  const unsupported = items.filter(item => item.type === 8 || item.unsupported_item);
  const usable = items.filter(item => !unsupported.includes(item) && [1, 2, 3, 4, 5].includes(item.type));
  if (!usable.length) {
    const label = unsupported.map(item => item.unsupported_item?.text).filter(Boolean).join('、') || '这条消息';
    return { reply: '⚠️ 只收到了「' + label + '」，没有链接或内容，所以没有保存。\n请在微信里长按它 → 多选 → 合并转发，再发给我。' };
  }
  const id = messageId(message);
  const directory = folder(vault, FOLDER);
  const notes = folder(directory, '收藏');
  const attachments = folder(directory, '附件');
  const attachmentDir = id;
  const savedFiles = [];
  const saveFile = (name, bytes) => {
    const target = folder(attachments, attachmentDir);
    let file = safeName(name, '附件');
    for (let index = 2; fs.existsSync(path.join(target, file)); index++) file = file.replace(/(\.[^.]+)?$/, '-' + index + '$1');
    fs.writeFileSync(path.join(target, file), bytes);
    savedFiles.push(file);
    return attachmentDir + '/' + file;
  };

  const note = { id, received, title: '', source: '', author: '', tags: [] };
  const body = [];
  const problems = [];
  for (const item of usable) {
    const quote = item.ref_msg?.title || item.ref_msg?.message_item?.text_item?.text;
    if (quote) body.push('> ' + escapeText(quote).replace(/\n/g, '\n> '), '');
    try {
      if (item.type === 1) {
        const text = item.text_item?.text ?? '';
        const shared = parseShared(text);
        if (shared.url && (shared.kind || shared.title)) {
          note.title ||= shared.title || shared.url;
          note.source ||= shared.url;
          note.author ||= shared.author;
          note.tags.push(shared.kind === '视频号' ? '视频号' : '链接');
          body.push((shared.sentAt ? '*' + escapeText(shared.author) + ' · ' + shared.sentAt + '*\n\n' : '') +
            (shared.kind ? '[' + shared.kind + '] ' : '') + '[' + escapeText(shared.title || shared.url) + '](<' + shared.url + '>)');
          if (shared.body.replace(/^\[[^\]]+\]\s*/, '').replace(shared.url, '').trim() !== shared.title)
            body.push('', textWithLinks(shared.body));
        } else {
          // 转发的单条消息：前两行是发送人和时间，标题取正文。
          // 只有一个网址时，标题先写「平台 + 链接」，抓到全文后换成原文标题。
          const onlyUrl = shared.url && shared.body.trim() === shared.url;
          let host = '';
          try { host = new URL(shared.url).hostname.replace(/^www\./, ''); } catch { /* 不是网址 */ }
          note.title ||= onlyUrl ? (clipTarget(shared.url)?.name ?? host) + ' 链接'
            : shared.body.split(/\r?\n/).find(line => line.trim())?.trim().slice(0, 40) || '文字';
          note.author ||= shared.author;
          if (shared.url) note.source ||= shared.url;
          note.tags.push('文字');
          body.push((shared.sentAt ? '*' + escapeText(shared.author) + ' · ' + shared.sentAt + '*\n\n' : '') + textWithLinks(shared.body));
        }
      } else if (item.type === 2) {
        const bytes = await download(item.image_item?.media, item.image_item, '图片');
        note.title ||= '图片 ' + when;
        note.tags.push('图片');
        body.push(embed(saveFile('图片' + (sniff(bytes) || '.jpg'), bytes)));
      } else if (item.type === 3) {
        const voice = item.voice_item ?? {};
        let bytes = await download(voice.media, voice, '语音');
        let extension = sniff(bytes) || '.silk';
        if (extension === '.silk') {
          try { bytes = await silkToWav(bytes); extension = '.wav'; } catch { /* 转换失败时保留原始 SILK 文件 */ }
        }
        note.title ||= voice.text ? '语音：' + voice.text.replace(/\s+/g, ' ').slice(0, 30) : '语音 ' + when;
        note.tags.push('语音');
        body.push(embed(saveFile('语音' + extension, bytes)));
        if (voice.text) body.push('', '**语音转文字：** ' + escapeText(voice.text));
      } else if (item.type === 5) {
        const bytes = await download(item.video_item?.media, item.video_item, '视频');
        note.title ||= '视频 ' + when;
        note.tags.push('视频');
        body.push(embed(saveFile('视频' + (sniff(bytes) || '.mp4'), bytes)));
      } else if (item.type === 4) {
        const file = item.file_item ?? {};
        const bytes = await download(file.media, file, '文件');
        const name = file.file_name || '文件';
        if (/^聊天记录.*\.zip$/i.test(name) && bytes.readUInt32LE(0) === 0x04034b50) {
          const zip = readZip(bytes);
          const textEntry = [...zip.keys()].find(entry => /\.txt$/i.test(entry));
          if (!textEntry) throw new Error('聊天记录里没有找到文字记录');
          const media = new Map();
          for (const [entry, load] of zip) {
            if (entry === textEntry) continue;
            const content = load();
            if (content) media.set(entry.split('/').pop(), saveFile(entry.split('/').pop(), content));
          }
          const record = chatRecordMarkdown(read(zip, textEntry), media);
          const firstLink = record.links.find(link => link.title);
          note.title ||= '聊天记录（' + record.count + ' 条）' + (firstLink ? ' ' + firstLink.title.slice(0, 30) : '');
          note.tags.push('聊天记录');
          body.push(record.body);
        } else {
          note.title ||= name.replace(/\.[^.]+$/, '');
          note.tags.push('文件');
          body.push(embed(saveFile(name, bytes)));
        }
      }
    } catch (error) {
      problems.push(error.message);
      body.push('⚠️ ' + escapeText(error.message));
    }
    body.push('');
  }
  note.title = note.title.replace(/[\r\n]+/g, ' ').trim() || 'ClawBot ' + when;
  const lines = [...frontmatter(note), '', '# ' + note.title.replace(/([\\<>\[\]!#])/g, '\\$1'), '', '收到时间：' + when];
  if (note.source) lines.push('', '[打开原文](<' + note.source.replace(/[<>]/g, value => encodeURIComponent(value)) + '>)');
  lines.push('', ...body);
  const file = path.join(notes, safeName(note.title, 'ClawBot') + ' - ' + id + '.md');
  fs.writeFileSync(file, lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n');
  // 只有一条链接的消息：交给对应平台的插件去抓全文和视频，之后补进这篇笔记。
  const clip = usable.length === 1 && usable[0].type === 1 && note.source ? clipTarget(note.source) : null;
  if (clip) {
    return { title: note.title, file, clip: { ...clip, id, title: note.title, notePath: file, attachments, vault },
      reply: '✅ 已保存链接：' + note.title + '\n⏳ 正在用浏览器打开' + clip.name + '抓取全文' + (clip.mode === 'page' ? '和视频' : '') + '，完成后告诉你。' };
  }
  const prefix = problems.length ? '⚠️ 已保存，但有内容没下载下来：' + problems.join('；') + '\n' : '✅ 已保存到笔记库：';
  return { reply: prefix + note.title, title: note.title, file };
}

// ---------- 抓全文 ----------

// 能单独处理一个网址的平台插件。page：插件打开详情页读取正文、图片和视频；article：插件按文章读取正文排版和图片。
const CLIP_RULES = [
  { key: 'xhs', name: '小红书', mode: 'page',
    test: url => (/(^|\.)xiaohongshu\.com$/.test(url.hostname) && /^\/(?:explore|discovery\/item)\/[0-9a-f]{24}/i.test(url.pathname)) || url.hostname === 'xhslink.com' },
  { key: 'douyin', name: '抖音', mode: 'page',
    test: url => (/(^|\.)douyin\.com$/.test(url.hostname) && (url.hostname === 'v.douyin.com' || /^\/(?:video|note)\/\d+/.test(url.pathname))) ||
      (/(^|\.)iesdouyin\.com$/.test(url.hostname) && /^\/share\/(?:video|note)\/\d+/.test(url.pathname)) },
  { key: 'bilibili', name: 'B 站', mode: 'page',
    test: url => url.hostname === 'b23.tv' || (/^(?:www\.|m\.)?bilibili\.com$/.test(url.hostname) && /^\/video\/(?:BV[0-9A-Za-z]{10}|av\d+)/i.test(url.pathname)),
    rewrite: url => { if (url.hostname === 'm.bilibili.com' || url.hostname === 'bilibili.com') url.hostname = 'www.bilibili.com'; return url; } },
  { key: 'wechat', name: '公众号文章', mode: 'article', test: url => url.hostname === 'mp.weixin.qq.com' && /^\/s\b/.test(url.pathname) },
  { key: 'zhihu', name: '知乎', mode: 'article',
    test: url => (url.hostname === 'zhuanlan.zhihu.com' && /^\/p\/\d+/.test(url.pathname)) ||
      (/(^|\.)zhihu\.com$/.test(url.hostname) && /^\/question\/\d+\/answer\/\d+/.test(url.pathname)) },
  { key: 'csdn', name: 'CSDN', mode: 'article', test: url => url.hostname === 'blog.csdn.net' && /\/article\/details\/\d+/.test(url.pathname) },
  { key: 'toutiao', name: '今日头条', mode: 'article',
    test: url => /(^|\.)toutiao\.com$/.test(url.hostname) && /^\/(?:article|w|video|group)\/\d+/.test(url.pathname),
    video: url => /^\/video\//.test(url.pathname) }
];

export function clipTarget(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  if (!['https:', 'http:'].includes(url.protocol)) return null;
  const rule = CLIP_RULES.find(candidate => candidate.test(url));
  if (!rule) return null;
  if (rule.rewrite) url = rule.rewrite(url);
  if (url.protocol === 'http:') url.protocol = 'https:';
  return { plugin: rule.key, name: rule.name, mode: rule.mode, url: url.href, video: rule.video?.(url) ?? false,
    noteId: 'clip-' + crypto.createHash('sha1').update(url.href).digest('hex').slice(0, 16) };
}

const clipsDir = path.join(stateDir, 'clips');

function queueClip(clip, message) {
  fs.mkdirSync(clipsDir, { recursive: true });
  const task = { ...clip, toUser: message.from_user_id, contextToken: message.context_token, created: new Date().toISOString() };
  const file = path.join(clipsDir, clip.id + '.json');
  fs.writeFileSync(file + '.tmp', JSON.stringify(task, null, 2));
  fs.renameSync(file + '.tmp', file);
  emit('clip', { plugin: clip.plugin, title: clip.title });
}

// 插件处理完后，归档服务在 clips 目录写入 <编号>.result.json；读到后回复微信并清理。
async function checkClipResults() {
  if (!account || !fs.existsSync(clipsDir)) return;
  for (const name of fs.readdirSync(clipsDir).filter(file => file.endsWith('.result.json'))) {
    const file = path.join(clipsDir, name);
    let result;
    try { result = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
    fs.rmSync(file, { force: true });
    const media = [];
    if (result.expectedImages) media.push('图片 ' + result.images + '/' + result.expectedImages);
    if (result.expectedVideo) media.push(result.video ? '视频已保存' : '视频没能保存');
    const text = result.ok
      ? '📄 全文已补进笔记：' + result.title + (media.length ? '（' + media.join(' · ') + '）' : '')
      : '⚠️ 全文没抓到：' + result.error + '\n链接已经保存在笔记里。';
    if (result.ok) emit('saved', { title: result.title + '（全文）' });
    else status('ClawBot 链接的全文没抓到：' + result.error, 'error');
    await reply(account, { from_user_id: result.toUser, context_token: result.contextToken }, text);
  }
}

function read(zip, entry) {
  return zip.get(entry)().toString('utf8');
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
  if (account?.token) startReceiving();
  else { account = null; emit('unbound', { text: '' }); }
  let checking = false;
  setInterval(() => {
    if (checking) return;
    checking = true;
    checkClipResults().catch(() => {}).finally(() => { checking = false; });
  }, 3000);
  const input = readline.createInterface({ input: process.stdin });
  input.on('line', line => {
    let command;
    try { command = JSON.parse(line); } catch { return; }
    if (command.cmd === 'bind') bind();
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
