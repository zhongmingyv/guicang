import { inspectPage } from './capture.js';
import { fence, htmlToMarkdown, imageSlots, tidy } from './markdown.js';

const site = 'https://note.youdao.com';
const home = site + '/web/';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const notes = /\.(?:note|md|txt|clip)$/i;

// 有道云笔记的接口需要页面 Cookie，所有请求都在保留的有道云笔记标签页里发出。
async function noteTab() {
  const { favoritesPage } = await chrome.storage.session.get('favoritesPage');
  let tab = favoritesPage ? await chrome.tabs.get(favoritesPage.id).catch(() => null) : null;
  if (tab?.url?.startsWith(site + '/')) return tab;
  [tab] = await chrome.tabs.query({ url: site + '/*' });
  if (!tab) {
    const queueTab = await chrome.tabs.getCurrent();
    tab = await chrome.tabs.create({ url: home, active: false, windowId: queueTab?.windowId });
  }
  await chrome.storage.session.set({ favoritesPage: { id: tab.id, url: tab.pendingUrl || tab.url } });
  return tab;
}

async function run(tab, action) {
  const [response] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'ISOLATED', func: inspectPage, args: [action] });
  return response?.result;
}

async function collect({ status, paused, page }) {
  const tab = await noteTab();
  const entries = new Map();
  status('正在连接有道云笔记…');
  let state;
  for (let attempt = 0; attempt < 30 && !paused(); attempt++) {
    const current = await chrome.tabs.get(tab.id).catch(() => null);
    if (!current) throw new Error('有道云笔记标签页已关闭，请重新同步。');
    if (current.status === 'complete' && current.url.startsWith(site + '/')) {
      state = await page(tab.id, { type: 'state' }).catch(() => null);
      if (state?.login || (state && attempt >= 8)) break;
    }
    await delay(600);
  }
  if (paused()) return { entries, complete: false };
  if (!state?.login) {
    await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
    throw new Error('请先在当前浏览器登录有道云笔记网页版，再点同步。');
  }
  const root = await page(tab.id, { type: 'root' });
  if (!root?.id) throw new Error('没有读到有道云笔记的文件夹，请刷新有道云笔记网页后重试。');

  let complete = true;
  // path 是从「我的文件夹」往下的完整目录层级，归档时按它建立子文件夹。
  const folders = [{ id: root.id, path: [] }];
  for (let index = 0; index < folders.length && index < 5000; index++) {
    if (paused()) return { entries, complete: false };
    const folder = folders[index];
    const result = await page(tab.id, { type: 'dir', id: folder.id });
    if (!result) { complete = false; continue; }
    if (result.count > result.entries.length) complete = false;
    for (const file of result.entries) {
      if (file.dir) { folders.push({ id: file.id, path: [...folder.path, file.name] }); continue; }
      if (!notes.test(file.name)) continue;
      // 归档记录按小写编号去重。
      const id = 'yd-' + file.id.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 77).toLowerCase();
      const label = (folder.path[0] ?? '').replace(/\s+/g, '_').replace(/[^\p{L}\p{N}_-]/gu, '').slice(0, 30);
      entries.set(id, { id, fileId: file.id, fileName: file.name, folder: folder.path,
        title: file.name.replace(notes, '').slice(0, 180) || '有道云笔记',
        source: home + '#/file/' + encodeURIComponent(folder.id) + '/note/' + encodeURIComponent(file.id) + '/',
        author: '', text: '', video: false, images: [], tags: ['有道云笔记/笔记', ...(label ? ['有道云笔记/' + label] : [])] });
    }
    status('正在读取文件夹 · 已找到 ' + entries.size + ' 篇笔记');
    await delay(300);
  }
  return { entries, complete };
}

// 新版编辑器的笔记是压缩过的 Slate 文档。键名和类型名的对照表取自有道云笔记编辑器（newEditorV1）的源码：
// 带 __compress__ 标记时，键和 type/name 的值都换成了短名；没有 type 的节点是 block，没有 name 的 block 是段落。
const longKeys = { 0: 'value', 1: 'document', 2: 'type', 3: 'id', 4: 'data', 5: 'nodes', 6: 'name', 7: 'leaves', 8: 'text', 9: 'marks',
  ft: 'footer', p: 'page', l: 'level', s: 'style', hf: 'href', u: 'url', w: 'width', h: 'height', ta: 'targetId', hd: 'header',
  la: 'language', th: 'theme', re: 'resource', sr: 'source', fn: 'fileName', fl: 'fileLength', cw: 'colsWidth', rh: 'rowsHeight',
  cs: 'colSpan', rs: 'rowSpan', c: 'checked', ri: 'resourceId', li: 'listId', lt: 'listType', ll: 'listLevel', tp: 'templateId',
  fv: 'fileVersion', t: 'textAlign', ti: 'textIndent', lh: 'lineHeight', bg: 'backgroundColor', pd: 'padding', mg: 'margin',
  co: 'color', fo: 'float', in: 'indent' };
const longValues = { 0: 'block', 1: 'document', 2: 'text', 3: 'inline', p: 'paragraph', h: 'heading', li: 'link', im: 'image',
  a: 'attachment', td: 'todo', q: 'quote', ca: 'catalog', ci: 'catalog-item', cd: 'code', cl: 'code-line', hw: 'handwriting',
  l: 'list-item', t: 'table', tr: 'table-row', tc: 'table-cell', la: 'layout', b: 'bold', i: 'italic', u: 'underline', d: 'delete',
  c: 'color', bg: 'backgroundColor', ff: 'fontFamily', fs: 'fontSize', hf: 'href' };

function expandSlate(value, compressed) {
  if (Array.isArray(value)) return value.map(item => expandSlate(item, compressed));
  if (!value || typeof value !== 'object') return value;
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    const name = compressed && Object.hasOwn(longKeys, key) ? longKeys[key] : key;
    result[name] = (name === 'type' || name === 'name') && compressed && Object.hasOwn(longValues, item) ? longValues[item] : expandSlate(item, compressed);
  }
  if (result.id && !result.type) result.type = 'block';
  if (result.type === 'block' && !result.name) result.name = 'paragraph';
  return result;
}

function slateToMarkdown(raw, slots) {
  const root = expandSlate(raw, raw.__compress__ === true);
  const doc = root.document ?? root.value?.document ?? root;
  const escape = value => value.replace(/([\\`*_\[\]<>#|~])/g, '\\$1');
  const wrap = (value, mark) => {
    const core = value.trim();
    if (!core || core.includes('\n')) return value;
    const start = value.indexOf(core);
    return value.slice(0, start) + mark + core + mark + value.slice(start + core.length);
  };
  const link = (label, href) => {
    try {
      const url = new URL(String(href ?? ''));
      return ['https:', 'http:'].includes(url.protocol) && label.trim() ? '[' + label.trim() + '](' + url.href.replace(/[()\s<>]/g, encodeURIComponent) + ')' : label;
    } catch { return label; }
  };
  // 行内内容：文字片段带粗体、斜体、删除线和链接标记，行内链接节点包着文字。
  const inline = node => {
    if (node.type === 'text') return (node.leaves ?? [{ text: node.text ?? '' }]).map(leaf => {
      let value = escape(String(leaf.text ?? ''));
      const marks = (leaf.marks ?? []).map(mark => mark.type);
      if (marks.includes('bold')) value = wrap(value, '**');
      if (marks.includes('italic')) value = wrap(value, '*');
      if (marks.includes('delete')) value = wrap(value, '~~');
      const href = (leaf.marks ?? []).find(mark => mark.type === 'href')?.data?.href;
      return href ? link(value, href) : value;
    }).join('');
    if (node.type === 'inline' && node.name === 'link') return link((node.nodes ?? []).map(inline).join(''), node.data?.href);
    if (node.type === 'inline' && node.name === 'image') return slots.picture(absolute(node.data?.url || node.data?.source || node.data?.src));
    return (node.nodes ?? []).map(inline).join('');
  };
  const plain = node => node.type === 'text' ? (node.leaves ?? []).map(leaf => String(leaf.text ?? '')).join('')
    : (node.nodes ?? []).map(plain).join(node.type === 'block' ? '\n' : '');
  const hasBlocks = node => (node.nodes ?? []).some(child => child.type === 'block');
  const block = node => {
    if (node.type !== 'block') return inline(node);
    const data = node.data ?? {}, children = node.nodes ?? [];
    switch (node.name) {
      case 'heading': {
        const level = Math.min(6, Number(/\d/.exec(String(data.level ?? ''))?.[0]) || 2);
        return '\n\n' + '#'.repeat(level) + ' ' + children.map(inline).join('').replace(/\n/g, ' ') + '\n\n';
      }
      case 'image': return slots.picture(absolute(data.url || data.source || data.src));
      case 'code': return fence(children.map(plain).join('\n'), data.language);
      case 'quote': {
        const value = children.map(block).join('').replace(/\n{3,}/g, '\n\n').trim();
        return value ? '\n\n' + value.split('\n').map(line => '> ' + line).join('\n') + '\n\n' : '';
      }
      case 'todo': return '\n- [' + (data.checked ? 'x' : ' ') + '] ' + children.map(inline).join('').replace(/\n/g, ' ');
      case 'list-item': {
        const depth = Math.max(0, Number(data.listLevel ?? data.level ?? 1) - 1);
        const ordered = /^(ordered|order|ol|num|number|decimal)/i.test(String(data.listType ?? ''));
        return '\n' + '   '.repeat(depth) + (ordered ? '1. ' : '- ') + (hasBlocks(node) ? children.map(block).join(' ').replace(/\s*\n\s*/g, ' ').trim() : children.map(inline).join('').replace(/\n/g, ' '));
      }
      case 'table': {
        const rows = children.filter(row => row.name === 'table-row').map(row => (row.nodes ?? [])
          .map(cell => (cell.nodes ?? []).map(child => child.type === 'block' ? block(child) : inline(child)).join(' ')
            .replace(/<<cm-image:\d+>>/g, '').replace(/\s*\n\s*/g, ' ').replace(/\|/g, '\\|').trim() || ' '));
        if (!rows.length) return '';
        const width = Math.max(...rows.map(row => row.length));
        const line = row => '| ' + Array.from({ length: width }, (_, index) => row[index] ?? ' ').join(' | ') + ' |';
        return '\n\n' + [line(rows[0]), '|' + ' --- |'.repeat(width), ...rows.slice(1).map(line)].join('\n') + '\n\n';
      }
      case 'attachment': {
        // 编辑器源码里附件的地址在 source（下载地址）或 resource（资源路径），文件名在 fileName。
        const placeholder = slots.file?.(data.source || data.resource || data.url, data.fileName);
        if (placeholder) return placeholder;
        return '\n\n（附件：' + escape(String(data.fileName || '附件')) + '）\n\n';
      }
      case 'catalog': case 'handwriting': return '';
      case 'paragraph': return hasBlocks(node) ? children.map(block).join('') : '\n\n' + children.map(inline).join('') + '\n\n';
      default: return hasBlocks(node) ? children.map(block).join('') : '\n\n' + children.map(inline).join('') + '\n\n';
    }
  };
  return tidy((doc.nodes ?? []).map(block).join(''));
}

// 资源地址可能是 /yws/res/… 这样的相对路径，统一补成完整地址。
function absolute(value) {
  try {
    const url = new URL(String(value ?? '').trim(), site + '/');
    return /^https?:$/.test(url.protocol) ? url.href : '';
  } catch { return ''; }
}

// 有道云笔记的四种正文格式：Markdown、新版 JSON、旧版 XML、剪藏网页 HTML。
function convert(raw, name) {
  const slots = imageSlots();
  // 附件文件：正文里用 <<cm-file:N>> 占位，归档时下载到本地后换成链接。
  slots.files = [];
  slots.file = (value, fileName) => {
    const url = absolute(value);
    if (!url || slots.files.length >= 20) return '';
    slots.files.push({ url, name: String(fileName || decodeURIComponent(new URL(url).pathname.split('/').pop() || '') || '附件').slice(0, 120) });
    return '\n\n<<cm-file:' + (slots.files.length - 1) + '>>\n\n';
  };
  const text = raw.replace(/^﻿/, '').trimStart();
  if (/\.md$/i.test(name)) {
    const markdown = text.replace(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g, (_, url) => {
      try { return slots.picture(new URL(url, site + '/').href); } catch { return _; }
    });
    return { markdown: markdown.replace(/\n{3,}/g, '\n\n').trim(), images: slots.images };
  }
  if (text.startsWith('{')) {
    let note;
    try { note = JSON.parse(text); } catch { return { markdown: text, images: [] }; }
    return { markdown: slateToMarkdown(note, slots), images: slots.images, files: slots.files };
  }
  if (text.startsWith('<')) {
    const xml = new DOMParser().parseFromString(text, 'application/xml');
    const body = xml.documentElement?.localName === 'note' && !xml.getElementsByTagName('parsererror').length
      ? xml.getElementsByTagName('body')[0] : null;
    if (!body) {
      // 剪藏的网页和部分旧笔记直接保存为 HTML。
      const html = new DOMParser().parseFromString(text, 'text/html');
      return htmlToMarkdown(html.body, { slots, base: site + '/' });
    }
    // 旧版笔记的 XML：para、heading、image、list-item、code 等块元素。
    const own = (node, tag) => [...node.children].find(child => child.localName === tag)?.textContent ?? '';
    const block = node => {
      switch (node.localName) {
        case 'image': { try { return slots.picture(new URL(own(node, 'source').trim(), site + '/').href); } catch { return ''; } }
        case 'attachment': return slots.file(own(node, 'source') || own(node, 'resource'), own(node, 'filename') || own(node, 'fileName')) ||
          '\n\n（附件：' + (own(node, 'filename') || '未命名') + '）\n\n';
        case 'code': return fence(own(node, 'text'), own(node, 'language'));
        case 'horizontal-line': return '\n\n---\n\n';
        case 'heading': return '\n\n' + '#'.repeat(Math.min(6, Number(node.getAttribute('level')) || 2)) + ' ' + own(node, 'text').replace(/\n/g, ' ') + '\n\n';
        case 'list-item': return '\n' + '   '.repeat(Math.max(0, (Number(node.getAttribute('level')) || 1) - 1)) + '- ' + own(node, 'text') + '\n';
        case 'para': return '\n\n' + own(node, 'text') + '\n\n';
        case 'table': return '\n\n' + node.textContent.trim() + '\n\n';
        default: {
          const children = [...node.children].filter(child => !['text', 'inline-styles', 'styles', 'coId', 'source', 'language'].includes(child.localName));
          if (children.length) {
            const inner = children.map(block).join('');
            return node.localName === 'quote' ? '\n\n' + inner.trim().split('\n').map(line => '> ' + line).join('\n') + '\n\n' : inner;
          }
          return own(node, 'text') ? '\n\n' + own(node, 'text') + '\n\n' : '';
        }
      }
    };
    return { markdown: tidy([...body.children].map(block).join('')), images: slots.images, files: slots.files };
  }
  return { markdown: text.trim(), images: [] };
}

// 按文件头识别图片格式；返回 MIME 类型，不是图片时返回空字符串。
function imageType(bytes) {
  const head = [...bytes.slice(0, 12)];
  return head[0] === 0xff && head[1] === 0xd8 ? 'image/jpeg'
    : head[0] === 0x89 && head[1] === 0x50 ? 'image/png'
    : head[0] === 0x47 && head[1] === 0x49 ? 'image/gif'
    : head[0] === 0x42 && head[1] === 0x4d ? 'image/bmp'
    : head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50 ? 'image/webp'
    : String.fromCharCode(...head.slice(4, 12)).startsWith('ftypavi') ? 'image/avif' : '';
}

async function extensionImage(url) {
  try {
    const own = /(^|\.)youdao\.com$/.test(new URL(url).hostname);
    const response = await fetch(url, { credentials: own ? 'include' : 'omit', redirect: 'follow', referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(45000) });
    if (!response.ok) return '';
    const bytes = new Uint8Array(await response.arrayBuffer());
    const type = bytes.length && bytes.length <= 25 * 1024 * 1024 ? imageType(bytes) : '';
    if (!type) return '';
    const local = URL.createObjectURL(new Blob([bytes], { type }));
    setTimeout(() => URL.revokeObjectURL(local), 10 * 60 * 1000);
    return local;
  } catch { return ''; }
}

// 有道云的图片需要登录 Cookie：在有道云标签页里读取，再转成本页的 blob 地址交给归档流程保存为附件。
async function localImage(tab, url) {
  if (!/^https?:\/\//.test(url)) return url;
  // /yws/res/ 会跳转到其他域名的 CDN：在有道页面里下载会被跨域拦下，所以先由扩展自己下载
  // （扩展有全部 https 站点权限，不受跨域限制，并带上有道的登录 Cookie），失败再在页面里试。
  const direct = await extensionImage(url);
  if (direct) return direct;
  const result = await run(tab, { type: 'image', url }).catch(() => null);
  if (!result?.data) return url;
  const bytes = Uint8Array.from(atob(result.data), character => character.charCodeAt(0));
  const local = URL.createObjectURL(new Blob([bytes], { type: result.type }));
  setTimeout(() => URL.revokeObjectURL(local), 10 * 60 * 1000);
  return local;
}

async function expand(note) {
  if (!note.fileId) return note;
  const tab = await noteTab();
  const result = await run(tab, { type: 'note', id: note.fileId });
  await delay(400 + Math.random() * 400);
  if (!result?.raw && result?.raw !== '') throw new Error('笔记内容读取失败，下次同步会重试。');
  const { markdown, images, files = [] } = convert(result.raw, note.fileName ?? '');
  // 服务器认为客户端不支持新版编辑器时，返回的是一段提示而不是正文：不保存，下次同步重试。
  if (/客户端版本过低|当前笔记内容暂时无法查看/.test(markdown.slice(0, 400)))
    throw new Error('有道云笔记返回了「客户端版本过低」的提示，没有拿到正文，下次同步会重试。');
  const local = [];
  for (const url of images) local.push(await localImage(tab, url));
  return { ...note, markdown, images: local, files };
}

// 附件文件（PDF、Office 文档等）在有道页面里带登录 Cookie 下载，按原文件名保存。
async function fetchFile(file) {
  const tab = await noteTab();
  const result = await run(tab, { type: 'file', url: file.url, name: file.name }).catch(() => null);
  if (!result?.data) return null;
  const bytes = Uint8Array.from(atob(result.data), character => character.charCodeAt(0));
  return new Blob([bytes], { type: 'application/octet-stream' });
}

export const platform = {
  name: '有道云笔记',
  site,
  pageOrigins: [site],
  homePath: '/web/',
  profilePath: /^\/web\/?$/,
  label: '我的文件夹',
  emptyMessage: '有道云笔记里暂时没有可归档的笔记。',
  text: { intro: '读取有道云笔记网页版里的全部笔记，按原来的文件夹层级保存正文、代码和图片。' },
  collect,
  expand,
  fetchFile
};
