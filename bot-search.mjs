// 私聊查笔记。只留本次查询的结果和阅读位置，正文从当前笔记库按需读取。
import * as files from 'node:fs/promises';
import path from 'node:path';
import { markdownFiles, parseFrontmatter } from './archive-history.mjs';

const PAGE_SIZE = 5;
const IDLE_MS = 10 * 60 * 1000;
const PART_BYTES = 3000; // 另给「继续」等操作提示留出空间
const HELP = '发送「查 关键词」搜索笔记，例如「查 咖啡」。';
const LOGIN_HINT = '正在登录平台。请先完成登录或回复 0 取消登录，再发送「查 关键词」。';

function shorten(value, length) {
  const chars = Array.from(value.replace(/\s+/g, ' ').trim());
  return chars.length > length ? chars.slice(0, length).join('') + '…' : chars.join('');
}

function plainBody(body, props) {
  // 对应 archive.mjs 和 clawbot.mjs 的笔记模板，去掉重复的标题、来源和抓全文前的转发卡片。
  let text = body.replace(/\r\n?/g, '\n').trim();
  // 补全文会隐藏尾部转发卡片，先单独取出图片正文，避免丢掉卡片之后的识别结果。
  const images = [];
  text = text.replace(/^<!-- guicang-ocr:v1:[a-f0-9]{64} -->\n> \[!note\]- 图片 \d+ 识别文字\n((?:> [^\n]*\n)+)<!-- \/guicang-ocr -->$/gm,
    (_, lines) => {
      images.push(lines.replace(/^> /gm, '').replace(/\\([\\<>\x60*_\[\]#~!|])/g, '$1').trim());
      return '';
    });
  if (props.clip_plugin) text = text.split(/\n---\n+## (?:ClawBot|飞书|钉钉|QQ|企业微信) 收到的消息\n/)[0];
  text = text.replace(/^# [^\n]*(?:\n+|$)/, '')
    .replace(/^收到时间：\d{4}-\d\d-\d\d \d\d:\d\d(?:\n+|$)/, '')
    .replace(/^\[打开原文\]\([^\n]*\)(?:\n+|$)/, '')
    .replace(/^视频 · (?:已保存到本地|仅保留原文链接)(?:\n+|$)/, '')
    .replace(/^图片 · 已保存 \d+ \/ \d+ 张(?:\n+|$)/, '');
  const plain = text
    .replace(/!\[\[[^\]\n]*附件\/[^\]\n]*\]\]/g, '')
    .replace(/!?\[([^\[\]\n]*)\]\(<?(?:\.\.\/)+附件\/[^)\n]*\)/g, (_, label) => label.startsWith('📎') ? label : '')
    .replace(/(?:^|\n)## 附件\s*$/, '')
    .replace(/\[([^\[\]\n]*)\]\(<(https?:\/\/[^>\n]+)>\)/gi, (_, label, url) =>
      url === props.source ? label : label + ' ' + url)
    .replace(/<(https?:\/\/[^>\n]+)>/gi, '$1')
    .replace(/\\([\\<>\x60*_\[\]#~!|])/g, '$1')
    .replace(/^\\(\s*[-+]|\s*\d+\.) /gm, '$1 ')
    .replace(/\n{3,}/g, '\n\n').trim();
  return [plain, ...images].filter(Boolean).join('\n\n');
}

async function readNote(file, scope) {
  const raw = await files.readFile(file, 'utf8');
  const { props, body } = parseFrontmatter(raw) ?? { props: {}, body: raw.replace(/^\uFEFF/, '') };
  const id = props.source_id || props.xiaohongshu_id;
  const plugin = props.source_plugin || (props.xiaohongshu_id && '小红书');
  const parts = path.relative(scope.vault, file).split(path.sep);
  const archived = id && plugin === parts[0] && (parts[1] === '收藏' || /^账号-[0-9a-f]{12}$/.test(parts[1]));
  const heading = /^#\s+([^\r\n]+)/.exec(body.trim());
  const title = props.title || heading?.[1].trim() || path.parse(file).name;
  const url = [props.source, props.source_url, props.url].find(value => /^https?:\/\/[^\s<>]+$/i.test(value) ||
    (props.source_key === 'siyuan' && /^siyuan:\/\/blocks\/\d{14}-[a-z0-9]{7}$/.test(value))) || '';
  if (archived) return { file, source: plugin, id, title, url, body: plainBody(body, props), date: Date.parse(props.archived) || 0 };
  // 手写笔记保留正文排版，不套用归仓的模板清理规则。
  const content = heading && heading[1].trim() === title ? body.trim().slice(heading[0].length).trim() : body.trim();
  return { file, source: parts.at(-2) || '笔记库根目录', id: null, title, url, body: content,
    date: (await files.stat(file)).mtimeMs };
}

const normalize = text => text.normalize('NFKC').toLowerCase();
export const pathKey = value => value.replace(/\\/g, '/').replace(/\/+$/, '').toUpperCase();

export async function searchScope({ Vault, ClawBotSearch }) {
  if (typeof Vault !== 'string' || !path.isAbsolute(Vault)) throw new Error('未选择笔记库');
  const vault = await files.realpath(Vault);
  const key = Object.keys(ClawBotSearch ?? {}).find(name => pathKey(name) === pathKey(Vault));
  // 兼容旧配置，只读取已有保护列表，搜索无需再单独开启全库模式。
  const options = key === undefined ? { ProtectedFolders: [] } : ClawBotSearch[key];
  if (!Array.isArray(options?.ProtectedFolders) ||
      options.ProtectedFolders.some(name => typeof name !== 'string' || pathKey(name).split('/').some(part => !part || part === '.' || part === '..')))
    throw new TypeError('保护列表无效');
  const protectedFolders = new Set(options.ProtectedFolders.map(pathKey));
  return { vault, protectedFolders, signature: JSON.stringify([...protectedFolders].sort()) };
}

function searchableFiles({ vault, protectedFolders }) {
  // 进入目录前排除保护项。按完整相对路径匹配，保护「日记」不影响「日记素材」。
  return markdownFiles(vault, directory => {
    const relative = pathKey(path.relative(vault, directory));
    return !protectedFolders.has(relative) && !/^[^/]+\/附件$/.test(relative);
  });
}

async function findNotes(scope, query) {
  const terms = normalize(query).split(/\s+/);
  const phrase = terms.join(' ');
  const matches = [];
  async function check(file) {
    const note = await readNote(file, scope).catch(() => null);
    if (!note) return;
    const title = normalize(note.title);
    // Obsidian 侧栏显示文件名，笔记属性和一级标题可能与它完全不同。
    const filename = note.id ? '' : path.parse(file).name;
    const name = normalize(filename);
    const inHeading = term => title.includes(term) || name.includes(term);
    const headingMatch = terms.every(inHeading);
    if (!headingMatch) {
      const body = normalize(note.body);
      if (!terms.every(term => inHeading(term) || body.includes(term))) return;
    }
    const score = title === phrase || name === phrase ? 2 : Number(headingMatch);
    const label = name === phrase || terms.some(term => name.includes(term) && !title.includes(term)) ? filename : note.title;
    matches.push({ file, source: note.source, id: note.id, title: note.title, label, date: note.date, score });
  }
  // 分批读，避免收藏多时同时打开大量文件或把全部正文常驻内存。
  const batch = [];
  for await (const file of searchableFiles(scope)) {
    batch.push(check(file));
    if (batch.length === 8) await Promise.all(batch.splice(0));
  }
  await Promise.all(batch);
  return matches.sort((a, b) => b.score - a.score || b.date - a.date || a.file.localeCompare(b.file));
}

function menu({ results, start }) {
  const page = results.slice(start, start + PAGE_SIZE);
  const lines = ['找到 ' + results.length + ' 篇笔记' +
    '（第 ' + (start / PAGE_SIZE + 1) + '/' + Math.ceil(results.length / PAGE_SIZE) + ' 页）'];
  page.forEach((item, i) => lines.push((i + 1) + '. ' + shorten(item.label, 42) + ' · ' + shorten(item.source, 32)));
  const actions = ['回复 ' + (page.length === 1 ? '1' : '1–' + page.length) + ' 看正文'];
  if (start > 0) actions.push('8 上一页');
  if (start + PAGE_SIZE < results.length) actions.push('9 下一页');
  actions.push('0 退出');
  return lines.join('\n') + '\n\n' + actions.join(' · ');
}

// 按 UTF-8 字节分段，优先在段落或句末停下，连续长句也不拆开一个 Unicode 码点。
function readPart(text, offset) {
  let bytes = 0, end = offset, boundary = offset;
  for (const char of text.slice(offset, offset + PART_BYTES + 1)) {
    bytes += Buffer.byteLength(char);
    if (bytes > PART_BYTES) break;
    end += char.length;
    if (bytes >= PART_BYTES / 2 && /[\n。！？]/.test(char)) boundary = end;
  }
  if (end < text.length && boundary > offset) end = boundary;
  const hint = end < text.length ? '回复「继续」看下文 · 0 退出' : '回复「列表」重选 · 0 退出';
  return { text: text.slice(offset, end) + '\n\n' + hint, end };
}

function article(note) {
  const { title, url } = note;
  let body = note.body;
  // 直接转发的文字会用第一行作标题。纯链接或未抓到正文的分享卡片也只列一次。
  const card = /^\[(?:链接|视频号|小程序|公众号|音乐|视频)\] (.+)$/.exec(body);
  if (url && (body === url || card?.[1] === title)) body = '';
  const header = [];
  if (title !== url && !body.startsWith(title)) header.push(shorten(title, 80));
  if (url && !header[0]?.includes(url) && !body.slice(0, 500).includes(url)) header.push('原文 ' + url);
  if (!body && !url) body = '这篇笔记没有文字正文。';
  return [header.join('\n'), body].filter(Boolean).join('\n\n');
}

export function commandText(message) {
  const items = message.items;
  return items?.length === 1 && items[0].type === 'text' ? items[0].text.trim() : '';
}

function showMenu(session) {
  const { start, results } = session;
  const actions = results.slice(start, start + PAGE_SIZE).map((_, index) => String(index + 1));
  if (start > 0) actions.push('8');
  if (start + PAGE_SIZE < results.length) actions.push('9');
  return { text: menu(session), actions: [...actions, '0'] };
}

// 每次连接只服务绑定者的私聊。返回 null 才交给普通归档流程，空回复用于忽略非本人的查询。
export function createSearch(account, readSettings, loginPending) {
  let session = null;
  // 桌面端随时可以修改保护列表，旧菜单和续读都不能沿用之前的权限。
  function changed(previous, current) {
    if (previous.vault === current.vault && previous.signature === current.signature) return null;
    session = null;
    return { text: (previous.vault !== current.vault ? '笔记库已切换。' : '搜索范围已更新。') + HELP };
  }
  return async function search(message) {
    const text = commandText(message);
    if (!text) return null;
    const query = text.startsWith('查') && !/[\r\n]/.test(text);
    if (!query && !(session && /^(\d{1,2}|继续|列表|取消)$/.test(text))) return null;
    if (!message.direct || !account.userId || message.sender !== account.userId || message.botId !== account.botId) return { text: '' };

    if (loginPending()) {
      session = null;
      return { text: LOGIN_HINT };
    }
    const keywords = query ? text.slice(1).trim().replace(/^[+＋]/, '').trim() : '';
    if (query) {
      session = null;
      if (!keywords) return { text: HELP };
    } else if (text === '0' || text === '取消') {
      session = null;
      return { text: '已退出查询。' };
    } else if (Date.now() - session.last > IDLE_MS) {
      session = null;
      return { text: '查询已过期。' + HELP };
    }

    let scope;
    try { scope = await searchScope(readSettings()); }
    catch (error) {
      session = null;
      if (error instanceof TypeError) return { text: '请在归仓的「设置 → 搜索访问」中检查并保存保护列表。' };
      return { text: '找不到笔记库，请先在电脑上的归仓里选择笔记库。' };
    }
    if (query) {
      let results;
      try {
        results = await findNotes(scope, keywords);
        // 搜索期间抓全文任务可能触发登录，桌面端也可能切换笔记库。
        if (loginPending()) return { text: LOGIN_HINT };
        const notice = changed(scope, await searchScope(readSettings()));
        if (notice) return notice;
      }
      catch { return { text: '读取笔记失败，请检查笔记库是否可访问。' }; }
      if (!results.length) return { text: '没有找到匹配的笔记。已跳过受保护的文件夹。' };
      session = { scope, results, start: 0, last: Date.now() };
      return showMenu(session);
    }
    const notice = changed(session.scope, scope);
    if (notice) return notice;
    session.last = Date.now();
    if (text === '列表' || text === '8' || text === '9') {
      const start = session.start + (text === '9' ? PAGE_SIZE : text === '8' ? -PAGE_SIZE : 0);
      if (start >= 0 && start < session.results.length) session.start = start;
      session.reading = null;
      return showMenu(session);
    }

    const reading = text === '继续' ? session.reading : null;
    if (text === '继续' && !reading) return { text: '没有待续的正文。\n' + menu(session) };
    const number = Number(text);
    const item = reading?.item ?? (number >= 1 && number <= PAGE_SIZE && session.results[session.start + number - 1]);
    if (!item) return { text: '编号无效，请按本页编号选择。\n' + menu(session) };
    try {
      // 列表发出后文件可能被移动、删除或换成链接。续读时也要确认仍然是同一版正文。
      if (await files.realpath(item.file) !== item.file) throw new Error();
      const { mtimeMs } = await files.stat(item.file);
      if (reading && reading.mtimeMs !== mtimeMs) throw new Error();
      const note = await readNote(item.file, scope);
      if (note?.id !== item.id || (!item.id && note.title !== item.title)) throw new Error();
      const update = changed(scope, await searchScope(readSettings()));
      if (update) return update;
      const full = article(note);
      const { text: part, end } = readPart(full, reading?.offset ?? 0);
      const next = end < full.length ? { item, mtimeMs, offset: end } : null;
      // 发送失败时用户仍可回复「继续」重试同一段。
      return { text: part, actions: next ? ['继续', '列表', '0'] : ['列表', '0'], delivered() { session.reading = next; } };
    } catch {
      session.reading = null;
      return { text: '这篇笔记已变动或无法读取，请重新查询。' };
    }
  };
}
