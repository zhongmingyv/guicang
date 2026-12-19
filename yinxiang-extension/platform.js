// 印象笔记通过官方 EDAM NoteStore 接口（Thrift 二进制协议）读取笔记。
// 凭据就是浏览器里印象笔记网页版的登录状态，不需要开发者令牌。
import { htmlToMarkdown } from './markdown.js';

const site = 'https://web.yinxiang.com';
const api = 'https://app.yinxiang.com';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const errors = { 3: '没有权限读取这条笔记。', 8: '印象笔记登录已失效，请在当前浏览器重新登录印象笔记网页版（web.yinxiang.com）后再同步。',
  9: '印象笔记登录已过期，请在当前浏览器重新登录印象笔记网页版（web.yinxiang.com）后再同步。', 19: '印象笔记限制了请求频率，请稍后再同步。' };

// ---- Thrift 二进制协议（只实现读取笔记需要的部分）----
const T = { STOP: 0, BOOL: 2, I32: 8, STRING: 11, STRUCT: 12 };

function encode(name, fields) {
  const bytes = [];
  const byte = value => bytes.push(value & 255);
  const i16 = value => { byte(value >> 8); byte(value); };
  const i32 = value => { byte(value >>> 24); byte(value >>> 16); byte(value >>> 8); byte(value); };
  const string = value => { const data = new TextEncoder().encode(value); i32(data.length); for (const item of data) bytes.push(item); };
  const struct = list => {
    for (const [id, type, value] of list) {
      if (value === undefined) continue;
      byte(type); i16(id);
      if (type === T.BOOL) byte(value ? 1 : 0);
      else if (type === T.I32) i32(value);
      else if (type === T.STRING) string(value);
      else if (type === T.STRUCT) struct(value);
    }
    byte(T.STOP);
  };
  i32(0x80010001); string(name); i32(1);
  struct(fields);
  return new Uint8Array(bytes);
}

function decode(buffer) {
  const view = new DataView(buffer);
  let offset = 0;
  const u8 = () => view.getUint8(offset++);
  const i16 = () => { const value = view.getInt16(offset); offset += 2; return value; };
  const i32 = () => { const value = view.getInt32(offset); offset += 4; return value; };
  const binary = () => { const size = i32(); const value = new Uint8Array(buffer, offset, size).slice(); offset += size; return value; };
  const value = type => {
    switch (type) {
      case 2: return u8() !== 0;
      case 3: return view.getInt8(offset++);
      case 4: { const number = view.getFloat64(offset); offset += 8; return number; }
      case 6: return i16();
      case 8: return i32();
      case 10: { const high = i32(); const low = view.getUint32(offset); offset += 4; return high * 4294967296 + low; }
      case 11: return binary();
      case 12: return struct();
      case 13: { const key = u8(), item = u8(), size = i32(); return Array.from({ length: size }, () => [value(key), value(item)]); }
      case 14: case 15: { const item = u8(), size = i32(); return Array.from({ length: size }, () => value(item)); }
      default: throw new Error('印象笔记返回了无法识别的数据。');
    }
  };
  function struct() {
    const result = {};
    for (;;) {
      const type = u8();
      if (type === T.STOP) return result;
      result[i16()] = value(type);
    }
  }
  const version = i32();
  if ((version & 0xffff0000) !== (0x80010000 | 0)) throw new Error('印象笔记返回了无法识别的数据。');
  const kind = version & 255;
  binary(); i32();
  const body = struct();
  if (kind === 3) throw new Error('印象笔记接口出错：' + text(body[1]));
  return body;
}

const text = value => value instanceof Uint8Array ? new TextDecoder().decode(value) : String(value ?? '');
const hex = bytes => [...(bytes ?? [])].map(item => item.toString(16).padStart(2, '0')).join('');

// 印象笔记网页版（web.yinxiang.com）本身就不带令牌：接口请求带上登录后 app.yinxiang.com 的 Cookie，令牌留空。
// 这里同样这样做，所以只要在浏览器里登录过网页版即可；分片编号由用户接口 getUser 返回。
let cachedAuth = null;
async function credentials() {
  if (cachedAuth && Date.now() - cachedAuth.at < 10 * 60 * 1000) return cachedAuth;
  const cookie = await chrome.cookies.get({ url: api + '/', name: 'auth' }).catch(() => null);
  let token = '';
  try { token = decodeURIComponent(cookie?.value ?? ''); } catch { token = cookie?.value ?? ''; }
  // auth Cookie 若是传统令牌格式（S=s1:U=…）就直接用，否则留空，完全依靠 Cookie。
  if (!/(?:^|:)S=s\d+/.test(token)) token = '';
  const auth = { token, at: Date.now(), store: api + '/edam/user' };
  const user = await call(auth, 'getUser', [], '请先在当前浏览器登录印象笔记网页版（web.yinxiang.com），再点同步。');
  const shard = text(user?.[14]);
  if (!/^s\d+$/.test(shard)) throw new Error('没有读到印象笔记账号信息，请在当前浏览器重新登录印象笔记网页版后再同步。');
  cachedAuth = { ...auth, shard, user: typeof user?.[1] === 'number' ? user[1] : null, store: api + '/shard/' + shard + '/notestore' };
  return cachedAuth;
}

async function call(auth, name, fields, loginHint) {
  let response;
  try {
    response = await fetch(auth.store, { method: 'POST', credentials: 'include', body: encode(name, [[1, T.STRING, auth.token], ...fields]),
      headers: { 'Content-Type': 'application/x-thrift', Accept: 'application/x-thrift' }, signal: AbortSignal.timeout(60000) });
  } catch { throw new Error('无法连接印象笔记，请检查网络后重试。'); }
  if (response.status === 401 || response.status === 403) {
    cachedAuth = null;
    const error = new Error(loginHint ?? errors[8]);
    error.stop = true;
    throw error;
  }
  if (!response.ok) throw new Error('印象笔记接口返回 HTTP ' + response.status + '。');
  const result = decode(await response.arrayBuffer());
  const failure = result[1] ?? result[2] ?? result[3];
  if (failure) {
    if ([8, 9].includes(failure[1])) cachedAuth = null;
    const error = new Error((loginHint && [8, 9].includes(failure[1]) ? loginHint : errors[failure[1]]) ??
      ('印象笔记接口出错（' + (failure[1] ?? '') + ' ' + text(failure[2]) + '）。'));
    if ([8, 9, 19].includes(failure[1])) error.stop = true;
    throw error;
  }
  return result[0];
}

const label = value => value.replace(/\s+/g, '_').replace(/[^\p{L}\p{N}_-]/gu, '').slice(0, 30);
const noteLink = (auth, guid) => auth.user ? api + '/shard/' + auth.shard + '/nl/' + auth.user + '/' + guid + '/' : api + '/Home.action#n=' + guid;

async function collect({ status, paused }) {
  const entries = new Map();
  const auth = await credentials();
  status('正在读取印象笔记的笔记本…');
  const notebooks = new Map((await call(auth, 'listNotebooks', []) ?? []).map(book => [text(book[1]), { name: text(book[2]), stack: text(book[12]) }]));
  let complete = true;
  for (let offset = 0; !paused(); offset += 100) {
    // NoteFilter.order=2 按更新时间；结果包含标题、笔记本和属性。
    const list = await call(auth, 'findNotesMetadata', [
      [2, T.STRUCT, [[1, T.I32, 2], [2, T.BOOL, false]]], [3, T.I32, offset], [4, T.I32, 100],
      [5, T.STRUCT, [[2, T.BOOL, true], [11, T.BOOL, true], [14, T.BOOL, true]]]
    ]);
    const notes = list?.[3] ?? [];
    for (const note of notes) {
      const guid = text(note[1]).toLowerCase();
      if (!/^[0-9a-f-]{36}$/.test(guid)) continue;
      const book = notebooks.get(text(note[11]));
      const tags = ['印象笔记/笔记', ...[book?.stack, book?.name].filter(Boolean).map(name => '印象笔记/' + label(name)).filter(tag => !tag.endsWith('/'))];
      entries.set('yx-' + guid, { id: 'yx-' + guid, guid, title: text(note[2]).slice(0, 180) || '印象笔记', source: noteLink(auth, guid),
        author: text(note[14]?.[13]).slice(0, 120), text: '', video: false, images: [], tags,
        // 按「笔记本组/笔记本」建立子文件夹。
        folder: [book?.stack, book?.name].filter(Boolean) });
    }
    status('正在读取笔记列表 · 已找到 ' + entries.size + ' 篇');
    if (!notes.length || offset + notes.length >= (list?.[2] ?? 0)) break;
    await delay(300);
  }
  if (paused()) complete = false;
  return { entries, complete };
}

// 把 ENML 转成 Markdown；en-media 指向的图片换成本页 blob 地址，由归档流程保存为附件。
function enml(content, resources) {
  let doc = new DOMParser().parseFromString(content, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) doc = new DOMParser().parseFromString(content, 'text/html');
  const root = doc.getElementsByTagName('en-note')[0] ?? doc.body ?? doc.documentElement;
  const escape = value => value.replace(/([\\`*_\[\]<>#|~])/g, '\\$1');
  return htmlToMarkdown(root, { base: api + '/', special(node, slots) {
    const tag = node.localName.toLowerCase();
    if (tag === 'en-media') {
      const resource = resources.get((node.getAttribute('hash') ?? '').toLowerCase());
      if (resource?.url) return slots.picture(resource.url);
      return '\n\n（附件：' + escape(resource?.name || node.getAttribute('type') || '未命名') + '，未保存）\n\n';
    }
    if (tag === 'en-todo') return node.getAttribute('checked') === 'true' ? '[x] ' : '[ ] ';
    if (tag === 'en-crypt') return '\n\n（加密内容，未保存）\n\n';
    return undefined;
  } });
}

async function expand(note) {
  const guid = note.guid ?? note.id.replace(/^yx-/, '');
  const auth = await credentials();
  // getNote(guid, withContent, withResourcesData, withResourcesRecognition, withResourcesAlternateData)
  const full = await call(auth, 'getNote', [[2, T.STRING, guid], [3, T.BOOL, true], [4, T.BOOL, true], [5, T.BOOL, false], [6, T.BOOL, false]]);
  await delay(300 + Math.random() * 300);
  const resources = new Map();
  for (const resource of full?.[13] ?? []) {
    const mime = text(resource[4]).toLowerCase(), body = resource[3]?.[3];
    const url = body && mime.startsWith('image/') && !mime.includes('svg') ? URL.createObjectURL(new Blob([body], { type: mime })) : '';
    if (url) setTimeout(() => URL.revokeObjectURL(url), 10 * 60 * 1000);
    resources.set(hex(resource[3]?.[1]), { url, name: text(resource[11]?.[10]) });
  }
  const { markdown, images } = enml(text(full?.[3]), resources);
  const clipped = href => /^https?:\/\//.test(href) ? '> 剪藏自 <' + href.replace(/[<>]/g, encodeURIComponent) + '>\n\n' : '';
  return { ...note, title: text(full?.[2]).slice(0, 180) || note.title, source: note.source || noteLink(auth, guid),
    author: note.author || text(full?.[14]?.[13]).slice(0, 120), markdown: clipped(text(full?.[14]?.[15])) + markdown, images };
}

export const platform = {
  name: '印象笔记',
  site,
  pageOrigins: [site, api],
  homePath: '/',
  profilePath: /^\/(?:$|client\/web|Home\.action)/,
  label: '笔记列表',
  emptyMessage: '印象笔记里暂时没有可归档的笔记。',
  text: { intro: '通过印象笔记官方接口读取你的全部笔记，把正文排版、代码和图片写入笔记库，按笔记本加标签。' },
  collect,
  expand
};
