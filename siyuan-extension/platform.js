import { connection, request, attachment, formatNote } from './note-api.js';

const site = 'http://127.0.0.1:6806';
const api = connection({
  label: '思源 API 令牌', placeholder: '未设置鉴权时可以留空',
  hint: '请打开本机思源笔记，保持默认端口 6806。令牌在思源「设置 → 鉴权」中查看。',
  url: site + '/', link: '打开本机思源'
});
const valid = id => /^\d{14}-[a-z0-9]{7}$/.test(id);
export function localFile(href) {
  let path;
  try { path = decodeURIComponent(href.split(/[?#]/)[0]).replace(/^\.?\//, ''); } catch { return; }
  if (!path.startsWith('assets/') || /[%\\:\x00-\x1f]/.test(path) ||
      path.split('/').some(segment => !segment || /^\.+$/.test(segment.trim()))) return;
  return { path, name: path.split('/').pop() };
}

export function siyuanAPI(token, send = request) {
  async function call(route, body, raw = false) {
    const key = token();
    const response = await send(site + '/api/' + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: 'Token ' + key } : {}) },
      body: JSON.stringify(body)
    }, '本机思源笔记（127.0.0.1:6806）');
    if ([401, 403].includes(response.status))
      throw Object.assign(new Error('请检查思源「设置 → 鉴权」中的 API 令牌。'), { stop: true });
    if (!response.ok) throw new Error('思源请求失败（' + response.status + '）。');
    if (raw) return attachment(response);
    const result = await response.json().catch(() => null);
    if (result?.code !== 0) throw new Error('思源未能读取文档，请检查 API 令牌和笔记本是否打开。');
    return result.data;
  }
  async function collect({ status, paused }) {
    const { notebooks } = await call('notebook/lsNotebooks', {});
    const books = new Map(notebooks.filter(b => !b.closed && valid(b.id)).map(b => [b.id, b.name]));
    const entries = new Map();
    if (!books.size) return { entries, complete: true };
    for (let offset = 0; !paused(); offset += 200) {
      const rows = await call('query/sql', {
        stmt: "SELECT id, box, hpath, content FROM blocks WHERE type = 'd' ORDER BY box, hpath, id LIMIT 200 OFFSET " + offset
      });
      if (!Array.isArray(rows)) throw new Error('思源没有返回文档列表。');
      for (const row of rows) {
        if (!valid(row.id) || !books.has(row.box)) continue;
        const parts = String(row.hpath || '').split('/').filter(Boolean);
        const title = parts.pop() || row.content || '未命名文档';
        entries.set(row.id, { id: row.id, title, folder: [books.get(row.box), ...parts], images: [],
          tags: ['思源笔记/文档'], source: 'siyuan://blocks/' + row.id });
      }
      status('已读取思源笔记 ' + entries.size + ' 篇。');
      if (rows.length < 200) break;
    }
    return { entries, complete: !paused() };
  }
  async function expand(note) {
    if (!valid(note.id)) throw new Error('思源文档 ID 无效。');
    const data = await call('export/exportMdContent', { id: note.id, preserveTaskMarkers: true });
    if (typeof data?.content !== 'string') throw new Error('思源没有返回文档正文。');
    return formatNote(note, data.content, localFile);
  }
  async function fetchFile(file) {
    if (localFile(file.path)?.path !== file.path) throw new Error('思源附件路径无效。');
    return call('file/getFile', { path: '/data/' + file.path }, true);
  }
  return { collect, expand, fetchFile };
}

export const platform = {
  name: '思源笔记', site, homePath: '/', profilePath: /^\//, api,
  text: { intro: '读取本机思源中已打开的笔记本，按笔记本和文档层级保存正文与附件。' },
  emptyMessage: '没有读到文档，请先在思源打开需要同步的笔记本。',
  ...siyuanAPI(() => api.token())
};
