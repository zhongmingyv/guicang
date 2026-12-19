// 归仓 ClawBot 验证脚本：扫码绑定微信 ClawBot，把收到的每条消息原样记下来，并下载解密其中的媒体。
// 协议参考腾讯开源的 openclaw-weixin（MIT）：https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md
// 运行：node probe.mjs ，然后在浏览器打开它打印的本地地址。数据都保存在 state/clawbot-probe 下，不上传到任何别的地方。
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { exec } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';

const here = path.dirname(fileURLToPath(import.meta.url));
const stateDir = path.resolve(here, '..', '..', 'state', 'clawbot-probe');
const mediaDir = path.join(stateDir, 'media');
const accountFile = path.join(stateDir, 'account.json');
const cursorFile = path.join(stateDir, 'cursor.txt');
const logFile = path.join(stateDir, 'messages.jsonl');
fs.mkdirSync(mediaDir, { recursive: true });

const LOGIN_BASE = 'https://ilinkai.weixin.qq.com';
const CDN_BASE = 'https://novac2c.cdn.weixin.qq.com/c2c';
// 按协议要求，前三段是兼容的 openclaw-weixin 版本，自己的版本放在后缀里。
const PLUGIN_VERSION = '3.0.0';
const CHANNEL_VERSION = PLUGIN_VERSION + '/guicang-probe-0.1';
const CLIENT_VERSION = String(PLUGIN_VERSION.split('.').map(Number).reduce((v, part) => (v << 8) | (part & 0xff), 0));
const BOT_AGENT = 'Guicang/0.1';
const TYPES = { 1: '文字', 2: '图片', 3: '语音', 4: '文件', 5: '视频', 11: '工具调用开始', 12: '工具调用结果' };

const view = { phase: '准备中', qr: '', qrLink: '', pinNeeded: false, account: null, messages: [], errors: [] };
let pendingPin = '';

function note(text) {
  const line = new Date().toLocaleTimeString() + '  ' + text;
  console.log(line);
  view.errors.unshift(line);
  view.errors.length = Math.min(view.errors.length, 40);
}

function commonHeaders() {
  return { 'iLink-App-Id': 'bot', 'iLink-App-ClientVersion': CLIENT_VERSION };
}

function postHeaders(token) {
  const uin = Buffer.from(String(crypto.randomBytes(4).readUInt32BE(0)), 'utf8').toString('base64');
  return { ...commonHeaders(), 'Content-Type': 'application/json', AuthorizationType: 'ilink_bot_token', 'X-WECHAT-UIN': uin,
    ...(token ? { Authorization: 'Bearer ' + token } : {}) };
}

async function getJson(url, timeoutMs) {
  const response = await fetch(url, { headers: commonHeaders(), signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error('HTTP ' + response.status + ' ' + url.split('?')[0]);
  return response.json();
}

async function postJson(base, route, body, { token, timeoutMs = 15000, withBase = true } = {}) {
  const payload = withBase ? { ...body, base_info: { channel_version: CHANNEL_VERSION, bot_agent: BOT_AGENT } } : body;
  const response = await fetch(new URL(route, base.endsWith('/') ? base : base + '/'), {
    method: 'POST', headers: postHeaders(token), body: JSON.stringify(payload), signal: AbortSignal.timeout(timeoutMs)
  });
  const text = await response.text();
  if (!response.ok) throw new Error('HTTP ' + response.status + ' ' + route + ' ' + text.slice(0, 200));
  return text ? JSON.parse(text) : {};
}

// ---------- 扫码绑定 ----------

async function newQr() {
  const data = await postJson(LOGIN_BASE, 'ilink/bot/get_bot_qrcode?bot_type=3', { local_token_list: [] }, { withBase: false });
  if (!data.qrcode || !data.qrcode_img_content) throw new Error('获取二维码失败：' + JSON.stringify(data).slice(0, 200));
  view.qrLink = data.qrcode_img_content;
  view.qr = await QRCode.toDataURL(data.qrcode_img_content, { margin: 2, width: 320 });
  view.phase = '请用手机微信扫码，绑定 ClawBot';
  return data.qrcode;
}

async function login() {
  let qrcode = await newQr();
  let host = LOGIN_BASE, sentPin = '', refreshes = 1;
  for (;;) {
    const query = new URLSearchParams({ qrcode });
    if (pendingPin) { query.set('verify_code', pendingPin); sentPin = pendingPin; pendingPin = ''; }
    let status;
    try { status = await getJson(host + '/ilink/bot/get_qrcode_status?' + query, 40000); }
    catch { status = { status: 'wait' }; }
    const state = String(status.status ?? 'wait');
    if (state.includes('need_verifycode')) {
      if (!view.pinNeeded) note(sentPin ? 'PIN 不对，请重新输入手机上显示的数字' : '手机上显示了数字，请在网页里输入');
      view.pinNeeded = true;
      view.phase = '请输入手机微信上显示的数字';
      while (!pendingPin) await sleep(500);
      continue;
    }
    if (state === 'scaned') { view.pinNeeded = false; view.phase = '已扫码，请在手机上确认'; continue; }
    if (state === 'scaned_but_redirect' && status.redirect_host) { host = 'https://' + status.redirect_host; continue; }
    if (state === 'confirmed') {
      const account = { token: status.bot_token, botId: status.ilink_bot_id, baseUrl: status.baseurl || LOGIN_BASE,
        userId: status.ilink_user_id, boundAt: new Date().toISOString() };
      fs.writeFileSync(accountFile, JSON.stringify(account, null, 2));
      view.qr = ''; view.pinNeeded = false;
      return account;
    }
    if (state === 'binded_redirect') throw new Error('这个 ClawBot 已经绑定在别处，没有签发新的凭证。请在微信「设置 → 插件 → ClawBot」里解绑后重试。');
    if (state === 'expired' || state === 'verify_code_blocked') {
      if (++refreshes > 3) throw new Error('二维码多次过期，请稍后重新运行。');
      note(state === 'expired' ? '二维码过期，已换一张' : 'PIN 错误次数过多，已换一张二维码');
      view.pinNeeded = false;
      qrcode = await newQr();
      host = LOGIN_BASE;
    }
  }
}

// ---------- 收消息 ----------

function aesKey(item, media) {
  if (item.aeskey && /^[0-9a-f]{32}$/i.test(item.aeskey)) return Buffer.from(item.aeskey, 'hex');
  if (!media?.aes_key) return null;
  const decoded = Buffer.from(media.aes_key, 'base64');
  if (decoded.length === 16) return decoded;
  if (decoded.length === 32 && /^[0-9a-f]{32}$/i.test(decoded.toString('ascii'))) return Buffer.from(decoded.toString('ascii'), 'hex');
  throw new Error('无法识别的 aes_key（' + decoded.length + ' 字节）');
}

function extension(bytes, fallback) {
  const hex = bytes.subarray(0, 12).toString('hex');
  if (hex.startsWith('ffd8ff')) return '.jpg';
  if (hex.startsWith('89504e47')) return '.png';
  if (hex.startsWith('47494638')) return '.gif';
  if (hex.startsWith('52494646') && hex.slice(16, 24) === '57454250') return '.webp';
  if (hex.slice(8, 16) === '66747970') return '.mp4';
  if (hex.startsWith('2321414d52')) return '.amr';
  if (bytes.subarray(0, 10).toString('latin1').includes('SILK')) return '.silk';
  return fallback;
}

// 微信 CDN 解析出的部分节点会连不上，换一次连接通常就好，所以失败后重试几次。
async function download(url, kind) {
  let lastError;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(120000) });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      lastError = error;
      note(kind + '下载第 ' + attempt + ' 次失败：' + (error.cause?.code || error.message));
      await sleep(1000 * attempt);
    }
  }
  throw new Error(kind + '下载失败：' + (lastError.cause?.code || lastError.message));
}

// 微信语音是 SILK 格式，转成 WAV 后系统播放器就能直接打开。
export async function silkToWav(silk) {
  const { decode } = await import('silk-wasm');
  const { data } = await decode(silk, 24000);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.byteLength, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(24000, 24); header.writeUInt32LE(48000, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(data.byteLength, 40);
  return Buffer.concat([header, Buffer.from(data.buffer, data.byteOffset, data.byteLength)]);
}

async function saveMedia(item, kind, media, stem, fallbackName) {
  if (!media?.encrypt_query_param && !media?.full_url) return null;
  const url = media.full_url || CDN_BASE + '/download?encrypted_query_param=' + encodeURIComponent(media.encrypt_query_param);
  let bytes = await download(url, kind);
  const key = aesKey(item, media);
  if (key) {
    const decipher = crypto.createDecipheriv('aes-128-ecb', key, null);
    bytes = Buffer.concat([decipher.update(bytes), decipher.final()]);
  }
  let ext = extension(bytes, '.bin');
  if (ext === '.silk') {
    try { bytes = await silkToWav(bytes); ext = '.wav'; } catch (error) { note('语音转 WAV 失败，保留 SILK：' + error.message); }
  }
  const name = fallbackName ? stem + '-' + fallbackName.replace(/[\\/:*?"<>|]/g, '_') : stem + ext;
  fs.writeFileSync(path.join(mediaDir, name), bytes);
  return { file: name, size: bytes.length };
}

async function handleItem(item, stem) {
  const type = TYPES[item.type] ?? '未知类型 ' + item.type;
  const summary = { type, saved: [] };
  if (item.text_item?.text) summary.text = item.text_item.text;
  if (item.voice_item?.text) summary.text = '（语音转文字）' + item.voice_item.text;
  if (item.file_item?.file_name) summary.fileName = item.file_item.file_name;
  if (item.ref_msg) summary.quote = item.ref_msg.title || TYPES[item.ref_msg.message_item?.type] || '（引用消息）';
  const tasks = [
    ['图片', item.image_item, item.image_item?.media],
    ['语音', item.voice_item, item.voice_item?.media],
    ['文件', item.file_item, item.file_item?.media, item.file_item?.file_name],
    ['视频', item.video_item, item.video_item?.media]
  ];
  for (const [kind, holder, media, name] of tasks) {
    if (!holder) continue;
    try {
      const saved = await saveMedia(holder, kind, media, stem, name);
      if (saved) summary.saved.push(saved);
      else summary.saved.push({ error: kind + '没有可下载的地址' });
    } catch (error) { summary.saved.push({ error: error.message }); }
  }
  return summary;
}

async function reply(account, message, text) {
  try {
    await postJson(account.baseUrl, 'ilink/bot/sendmessage', { msg: {
      from_user_id: '', to_user_id: message.from_user_id, client_id: 'guicang-' + crypto.randomUUID(),
      message_type: 2, message_state: 2, context_token: message.context_token,
      item_list: [{ type: 1, text_item: { text } }]
    } }, { token: account.token });
  } catch (error) { note('回复失败：' + error.message); }
}

async function handleMessage(account, message) {
  fs.appendFileSync(logFile, JSON.stringify({ receivedAt: new Date().toISOString(), message }) + '\n');
  if (message.message_type === 2) return; // 机器人自己发出的消息
  const stem = new Date(message.create_time_ms || Date.now()).toISOString().replace(/[:.]/g, '-') + '-' + String(message.message_id ?? message.seq ?? '').slice(-6);
  const items = [];
  for (const [index, item] of (message.item_list ?? []).entries()) items.push(await handleItem(item, stem + '-' + index));
  const entry = { at: new Date(message.create_time_ms || Date.now()).toLocaleString(), from: message.from_user_id, group: message.group_id, items, raw: message };
  view.messages.unshift(entry);
  view.messages.length = Math.min(view.messages.length, 200);
  const lines = items.map(item => item.type + (item.text ? '：' + item.text.slice(0, 40) : '') + (item.fileName ? '：' + item.fileName : '')
    + (item.saved.some(saved => saved.file) ? '（已保存）' : '') + (item.saved.some(saved => saved.error) ? '（下载失败）' : ''));
  console.log('收到消息：' + (lines.join('；') || '（没有内容）'));
  await reply(account, message, '归仓验证脚本已收到：' + (lines.join('；') || '一条没有可识别内容的消息，原始数据已记录'));
}

async function receive(account) {
  view.account = { botId: account.botId, userId: account.userId, boundAt: account.boundAt };
  view.phase = '已连接。现在从手机转发各种内容给 ClawBot 试试';
  try { await postJson(account.baseUrl, 'ilink/bot/msg/notifystart', {}, { token: account.token }); } catch (error) { note('notifystart：' + error.message); }
  let cursor = fs.existsSync(cursorFile) ? fs.readFileSync(cursorFile, 'utf8') : '';
  let timeoutMs = 35000, failures = 0;
  for (;;) {
    let data;
    try {
      data = await postJson(account.baseUrl, 'ilink/bot/getupdates', { get_updates_buf: cursor }, { token: account.token, timeoutMs: timeoutMs + 10000 });
    } catch (error) {
      if (error.name === 'TimeoutError') continue;
      failures++;
      note('收消息出错（第 ' + failures + ' 次）：' + error.message);
      await sleep(Math.min(60000, 2000 * failures));
      continue;
    }
    if ((data.ret && data.ret !== 0) || (data.errcode && data.errcode !== 0)) {
      if (data.ret === -14 || data.errcode === -14) {
        view.phase = '登录已失效（-14）。删除 state/clawbot-probe/account.json 后重新运行扫码';
        note('服务端返回 -14：会话失效或被暂停，' + (data.errmsg || ''));
        return;
      }
      failures++;
      note('getupdates 返回 ret=' + data.ret + ' errcode=' + data.errcode + ' ' + (data.errmsg || ''));
      await sleep(Math.min(60000, 2000 * failures));
      continue;
    }
    failures = 0;
    if (data.longpolling_timeout_ms) timeoutMs = data.longpolling_timeout_ms;
    if (data.get_updates_buf) { cursor = data.get_updates_buf; fs.writeFileSync(cursorFile, cursor); }
    for (const message of data.msgs ?? []) {
      try { await handleMessage(account, message); } catch (error) { note('处理消息出错：' + error.message); }
    }
  }
}

// ---------- 本地网页 ----------

const page = `<!doctype html><meta charset="utf-8"><title>归仓 · ClawBot 验证</title>
<style>body{font:14px/1.6 system-ui,"Microsoft YaHei";margin:24px;max-width:960px;color:#222}h1{font-size:20px}
.box{border:1px solid #ddd;border-radius:8px;padding:12px 16px;margin:12px 0}.muted{color:#888}
.msg{border-top:1px solid #eee;padding:8px 0}pre{background:#f6f6f6;padding:8px;overflow:auto;max-height:240px;font-size:12px}
img.thumb{max-width:200px;max-height:200px;display:block;margin:4px 0}.err{color:#b00}</style>
<h1>归仓 · ClawBot 验证</h1><div class="box"><b id="phase"></b><div id="qr"></div><div id="pin" hidden>
手机上显示的数字：<input id="pinv" size="8"> <button onclick="sendPin()">提交</button></div><div id="acct" class="muted"></div></div>
<div class="box"><b>建议依次转发给 ClawBot 测试：</b> 纯文字、图片、文件、视频、语音、公众号文章、小红书/抖音/B站分享链接、视频号、
<b>合并转发的聊天记录</b>、引用回复。每收到一条，ClawBot 会回复一句它看到了什么。</div>
<div class="box"><b>收到的消息</b><div id="msgs" class="muted">还没有</div></div>
<div class="box"><b>日志</b><pre id="log"></pre></div>
<script>
async function sendPin(){await fetch('/pin',{method:'POST',body:document.getElementById('pinv').value.trim()});}
function esc(s){return String(s??'').replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));}
async function tick(){try{const v=await (await fetch('/state')).json();
document.getElementById('phase').textContent=v.phase;
document.getElementById('qr').innerHTML=v.qr?'<img src="'+v.qr+'"><div class="muted">二维码内容：'+esc(v.qrLink)+'</div>':'';
document.getElementById('pin').hidden=!v.pinNeeded;
document.getElementById('acct').textContent=v.account?('Bot：'+v.account.botId+'　绑定用户：'+v.account.userId+'　绑定时间：'+v.account.boundAt):'';
document.getElementById('log').textContent=v.errors.join('\\n');
document.getElementById('msgs').innerHTML=v.messages.length?v.messages.map(m=>'<div class="msg"><b>'+esc(m.at)+'</b>'+(m.group?' 群：'+esc(m.group):'')+
m.items.map(i=>'<div>【'+esc(i.type)+'】'+esc(i.text||'')+(i.fileName?' 文件名：'+esc(i.fileName):'')+(i.quote?' 引用：'+esc(i.quote):'')+
i.saved.map(s=>s.file?(/\\.(jpg|png|gif|webp)$/.test(s.file)?'<img class="thumb" src="/media/'+encodeURIComponent(s.file)+'">':'')+
'<a href="/media/'+encodeURIComponent(s.file)+'" target="_blank">'+esc(s.file)+'</a> ('+s.size+' 字节)':'<span class="err">'+esc(s.error)+'</span>').join(' ')+'</div>').join('')+
'<details><summary>原始数据</summary><pre>'+esc(JSON.stringify(m.raw,null,2))+'</pre></details></div>').join(''):'还没有';
}catch{}setTimeout(tick,1500);}tick();
</script>`;

const server = http.createServer((request, response) => {
  if (request.url === '/state') {
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return response.end(JSON.stringify(view));
  }
  if (request.url === '/pin' && request.method === 'POST') {
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => { if (/^\d{1,10}$/.test(body)) pendingPin = body; response.end('ok'); });
    return;
  }
  if (request.url.startsWith('/media/')) {
    const file = path.join(mediaDir, path.basename(decodeURIComponent(request.url.slice(7))));
    if (fs.existsSync(file)) { response.writeHead(200); return fs.createReadStream(file).pipe(response); }
    response.writeHead(404); return response.end();
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end(page);
});

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

// --replay：把已记录的消息重新处理一遍（重新下载媒体），不回复、不连接收消息接口。
if (process.argv.includes('--replay')) {
  for (const line of fs.readFileSync(logFile, 'utf8').trim().split('\n')) {
    const { message } = JSON.parse(line);
    if (message.message_type === 2) continue;
    const stem = new Date(message.create_time_ms).toISOString().replace(/[:.]/g, '-') + '-' + String(message.message_id ?? message.seq ?? '').slice(-6);
    for (const [index, item] of (message.item_list ?? []).entries()) {
      const summary = await handleItem(item, stem + '-' + index);
      console.log(summary.type, JSON.stringify(summary.saved));
    }
  }
  process.exit(0);
}

server.listen(0, '127.0.0.1', async () => {
  const address = 'http://127.0.0.1:' + server.address().port + '/';
  console.log('验证页面：' + address);
  if (!process.argv.includes('--no-open')) exec('start "" "' + address + '"');
  try {
    let account = fs.existsSync(accountFile) ? JSON.parse(fs.readFileSync(accountFile, 'utf8')) : null;
    if (!account?.token) account = await login();
    console.log('已绑定 ClawBot：' + account.botId);
    await receive(account);
  } catch (error) {
    view.phase = '出错：' + error.message;
    note(error.stack || error.message);
  }
});
