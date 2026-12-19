import { articleReader } from './article.js';
import { inspectPage } from './capture.js';
import { htmlToMarkdown, imageSlots } from './markdown.js';

const site = 'https://www.yuque.com';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const label = value => value.replace(/\s+/g, '_').replace(/[^\p{L}\p{N}_-]/gu, '').slice(0, 30);

// 语雀的接口需要页面 Cookie，所有请求都在保留的语雀标签页里发出。
async function yuqueTab() {
  const { favoritesPage } = await chrome.storage.session.get('favoritesPage');
  let tab = favoritesPage ? await chrome.tabs.get(favoritesPage.id).catch(() => null) : null;
  if (tab?.url?.startsWith(site + '/')) return tab;
  [tab] = await chrome.tabs.query({ url: site + '/*' });
  if (!tab) {
    const queueTab = await chrome.tabs.getCurrent();
    tab = await chrome.tabs.create({ url: site + '/dashboard', active: false, windowId: queueTab?.windowId });
  }
  await chrome.storage.session.set({ favoritesPage: { id: tab.id, url: tab.pendingUrl || tab.url } });
  return tab;
}

async function run(tab, action) {
  const [response] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'ISOLATED', func: inspectPage, args: [action] });
  return response?.result;
}

async function ready(tab, paused) {
  for (let attempt = 0; attempt < 40 && !paused(); attempt++) {
    const current = await chrome.tabs.get(tab.id).catch(() => null);
    if (!current) throw new Error('语雀标签页已关闭，请重新同步。');
    if (current.status === 'complete' && current.url.startsWith(site + '/')) return;
    await delay(500);
  }
}

async function collect({ status, paused }) {
  const tab = await yuqueTab();
  const entries = new Map();
  status('正在连接语雀…');
  await ready(tab, paused);
  let state;
  for (let attempt = 0; attempt < 10 && !paused() && state?.login == null; attempt++) {
    state = await run(tab, { type: 'state' }).catch(() => null);
    if (state?.login == null) await delay(800);
  }
  if (paused()) return { entries, complete: false };
  if (!state?.login) {
    await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
    throw new Error('请先在当前浏览器登录语雀，再点同步。');
  }

  status('正在读取你的知识库…');
  let books = (await run(tab, { type: 'books' }))?.books ?? [];
  if (!books.length) {
    // 接口读不到时，从工作台的知识库列表页读取链接。
    await chrome.tabs.update(tab.id, { url: site + '/dashboard/books' });
    await delay(2500);
    await ready(tab, paused);
    books = (await run(tab, { type: 'dom-books' }))?.books ?? [];
  }
  if (!books.length && !paused()) throw new Error('没有读到你的语雀知识库，请确认语雀已登录并且工作台能打开。');

  let complete = true;
  for (const [index, book] of books.entries()) {
    if (paused()) return { entries, complete: false };
    status('正在读取知识库「' + (book.name || book.namespace) + '」（' + (index + 1) + ' / ' + books.length + '） · 已找到 ' + entries.size + ' 篇');
    const toc = await run(tab, { type: 'toc', namespace: book.namespace, bookId: book.id }).catch(() => null);
    if (!toc?.docs) { complete = false; continue; }
    const name = book.name || toc.name || book.namespace.split('/')[1];
    for (const doc of toc.docs) {
      const id = /^\d+$/.test(doc.id) ? 'doc-' + doc.id : 'doc-' + toc.bookId + '-' + doc.slug.replace(/[^A-Za-z0-9_-]/g, '').toLowerCase();
      entries.set(id, { id: id.slice(0, 80), bookId: toc.bookId, slug: doc.slug, title: doc.title.slice(0, 180) || '语雀文档',
        source: site + '/' + book.namespace + '/' + encodeURIComponent(doc.slug), author: '', text: '', video: false, images: [],
        tags: ['语雀/文档', ...(label(name) ? ['语雀/' + label(name)] : [])],
        // 按「知识库/目录分组/…」建立子文件夹。
        folder: [name, ...(doc.path ?? [])] });
    }
    await delay(500);
  }
  return { entries, complete: complete && !paused() };
}

// 语雀 lake 原文：正文是 HTML，图片、代码块、公式、附件以及部分表格是 <card name=… value="data:{JSON}"> 卡片。
// 先把卡片换成等价的普通 HTML，再交给共用的 HTML 转 Markdown。
function lakeToMarkdown(lake) {
  const page = new DOMParser().parseFromString(lake, 'text/html');
  const make = (tag, attributes = {}, text) => {
    const element = page.createElement(tag);
    for (const [key, value] of Object.entries(attributes)) if (value) element.setAttribute(key, value);
    if (text !== undefined) element.textContent = text;
    return element;
  };
  for (const card of [...page.querySelectorAll('card')]) {
    let value = {};
    try { value = JSON.parse(decodeURIComponent(String(card.getAttribute('value') ?? '').replace(/^data:/, ''))); } catch { }
    const name = String(card.getAttribute('name') ?? '').toLowerCase();
    let replacement = null;
    if (name === 'image') replacement = make('img', { src: value.src });
    else if (name === 'codeblock') {
      replacement = make('pre');
      replacement.append(make('code', { class: 'language-' + String(value.mode ?? '').replace(/[^a-z0-9+#]/gi, '') }, String(value.code ?? '')));
    } else if (name === 'math') replacement = make('code', {}, String(value.code ?? ''));
    else if (name === 'hr') replacement = make('hr');
    else if (name === 'file' && value.src) replacement = make('a', { href: value.src }, String(value.name || '附件'));
    else if (name === 'table' && typeof value.html === 'string') {
      replacement = make('div');
      replacement.innerHTML = value.html;
    } else if (/sheet|table/.test(name)) replacement = make('p', {}, '（语雀数据表格无法导出为 Markdown，请在语雀中查看原文。）');
    if (replacement) card.replaceWith(replacement); else card.remove();
  }
  return htmlToMarkdown(page.body, { base: site + '/' });
}

// 语雀「表格」文档（lakesheet）：content 是 JSON，其中 sheet 字段是 zlib 压缩的工作表数组，
// 每个工作表有 name 和 data（按行号、列号索引的单元格，值在 v 里）。每个工作表输出为一个 Markdown 表格。
async function inflateText(value) {
  const attempts = [];
  if (![...value].some(char => char.charCodeAt(0) > 255)) attempts.push(Uint8Array.from(value, char => char.charCodeAt(0)));
  attempts.push(new TextEncoder().encode(value));
  try { attempts.push(Uint8Array.from(atob(value), char => char.charCodeAt(0))); } catch { }
  for (const bytes of attempts) for (const format of ['deflate', 'deflate-raw', 'gzip']) {
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(format));
      return await new Response(stream).text();
    } catch { }
  }
  return '';
}

async function sheetToMarkdown(content, slots) {
  let sheets;
  try {
    const raw = JSON.parse(content).sheet;
    if (typeof raw !== 'string' || !raw) return '';
    sheets = JSON.parse(raw.trimStart().startsWith('[') ? raw : await inflateText(raw));
  } catch { return ''; }
  if (!Array.isArray(sheets)) return '';
  const cellText = value => {
    if (value === null || value === undefined || value === '') return '';
    if (typeof value !== 'object') return String(value).replace(/([\\`*_\[\]<>#|~])/g, '\\$1');
    if (value.class === 'image' && value.src) { slots.picture(value.src); return '（图片）'; }
    if (value.class === 'checkbox') return value.value ? '☑' : '☐';
    if (value.class === 'link') return value.url ? '[' + String(value.text || value.url).replace(/[\[\]|]/g, ' ') + '](' + String(value.url).replace(/[()\s<>|]/g, encodeURIComponent) + ')' : String(value.text ?? '');
    if (value.class === 'select') return [].concat(value.value ?? []).join('，');
    return String(value.text ?? value.value ?? '');
  };
  const parts = [];
  for (const sheet of sheets) {
    const data = sheet?.data ?? {};
    const rows = Object.keys(data).map(Number).filter(row => Number.isInteger(row) && Object.values(data[row] ?? {}).some(cell => cellText(cell?.v ?? cell?.m)))
      .sort((a, b) => a - b);
    if (!rows.length) continue;
    const width = 1 + Math.max(...rows.flatMap(row => Object.keys(data[row]).map(Number).filter(col => Number.isInteger(col) && cellText(data[row][col]?.v ?? data[row][col]?.m))));
    const line = row => '| ' + Array.from({ length: width }, (_, col) =>
      cellText(data[row]?.[col]?.v ?? data[row]?.[col]?.m).replace(/\r?\n/g, '<br>').trim() || ' ').join(' | ') + ' |';
    parts.push((sheets.length > 1 ? '## ' + String(sheet.name || '工作表') + '\n\n' : '') +
      [line(rows[0]), '|' + ' --- |'.repeat(width), ...rows.slice(1).map(line)].join('\n'));
  }
  const pictures = slots.images.map((_, index) => '<<cm-image:' + index + '>>').join('\n\n');
  return parts.join('\n\n') + (pictures ? '\n\n' + pictures : '');
}

// Markdown 里的表格比 lake 原文少时，说明导出丢了表格，改用 lake 原文转换。
function tableCount(markdown) {
  return (markdown.match(/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/gm) ?? []).length + (markdown.match(/<table\b/gi) ?? []).length;
}
function lakeTables(lake) {
  return (lake.match(/<table\b/gi) ?? []).length + (lake.match(/<card\b[^>]*\bname="[^"]*(?:table|sheet)[^"]*"/gi) ?? []).length;
}

// 接口读不到正文时，打开文档页读取网页上显示的内容。
const read = articleReader({ site: '语雀', pause: 1000, stopOnVerify: true,
  normalize: (_, note) => ({ title: note.title, author: note.author }) });

async function expand(note) {
  if (!note.slug) return read(note);
  const tab = await yuqueTab();
  const doc = await run(tab, { type: 'doc', bookId: note.bookId, slug: note.slug }).catch(() => null);
  await delay(300 + Math.random() * 300);
  if (doc?.status === 401 || doc?.status === 403) {
    const error = new Error('语雀要求重新登录，请在语雀标签页登录后再同步。');
    error.stop = true;
    throw error;
  }
  // 表格、画板等没有 Markdown 源码的文档改为读取网页。
  if (!doc?.markdown && !doc?.lake) return read(note);
  if (/^\s*\{/.test(doc.lake ?? '') && /"sheet"\s*:/.test(doc.lake)) {
    const slots = imageSlots();
    const markdown = await sheetToMarkdown(doc.lake, slots);
    if (!markdown) throw new Error('语雀表格文档解析失败，下次同步会重试。');
    return { ...note, title: doc.title || note.title, author: doc.author || note.author, markdown, images: slots.images };
  }
  if (doc.lake && (!doc.markdown || lakeTables(doc.lake) > tableCount(doc.markdown))) {
    const { markdown, images } = lakeToMarkdown(doc.lake);
    if (markdown) return { ...note, title: doc.title || note.title, author: doc.author || note.author, markdown, images };
  }
  if (!doc.markdown) return read(note);
  return { ...note, title: doc.title || note.title, author: doc.author || note.author, markdown: doc.markdown, images: doc.images };
}

export const platform = {
  name: '语雀',
  site,
  pageOrigins: [site],
  homePath: '/dashboard',
  profilePath: /^\/dashboard/,
  label: '我的知识库',
  emptyMessage: '语雀知识库里暂时没有可归档的文档。',
  text: { intro: '读取你在语雀的全部知识库，把每篇文档的正文、代码和图片写入笔记库，按知识库加标签。' },
  collect,
  expand,
  imageReferrerPolicy: 'no-referrer'
};
