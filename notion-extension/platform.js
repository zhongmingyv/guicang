import { connection, request, attachment, formatNote } from './note-api.js';

const site = 'https://www.notion.so';
const api = connection({
  label: 'Notion 令牌', placeholder: '粘贴内部连接的令牌',
  hint: '在 Notion 创建只读内部连接，并通过页面的「连接」菜单授权需要归档的页面。',
  required: true, url: site + '/my-integrations', link: '管理 Notion 连接'
});
const cleanId = id => typeof id === 'string' && /^[0-9a-f]{32}$/i.test(id.replaceAll('-', ''))
  ? id.replaceAll('-', '').toLowerCase() : '';
const plain = values => Array.isArray(values) ? values.map(t => t.plain_text || t.text?.content || '').join('').trim() : '';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export function notionAPI(token, send = request, delay = wait) {
  let last = 0;
  async function call(route, body) {
    for (let retry = 0; retry < 4; retry++) {
      const interval = last + 350 - Date.now();
      if (interval > 0) await delay(interval);
      last = Date.now();
      const res = await send('https://api.notion.com/v1/' + route, {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: 'Bearer ' + token(), 'Notion-Version': '2026-03-11', 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined
      }, 'Notion');
      if (res.status === 429) {
        await delay(Math.min(60000, Math.max(1000, (Number(res.headers.get('retry-after')) || 1) * 1000)));
        continue;
      }
      if (res.status === 401 || res.status === 403)
        throw Object.assign(new Error('请检查 Notion 令牌、读取权限和页面的连接授权。'), { stop: true });
      if (res.status === 404) throw new Error('Notion 页面不可用，请检查是否已分享给此连接。');
      if (!res.ok) throw new Error('Notion 请求失败（' + res.status + '），请稍后重试。');
      return res.json();
    }
    throw Object.assign(new Error('Notion 请求过于频繁，请稍后再试。'), { stop: true });
  }
  async function collect({ status, paused }) {
    const nodes = new Map(), sources = new Set(), entries = new Map();
    async function list(route, parent) {
      let cursor;
      const cursors = new Set();
      do {
        if (paused()) return;
        const result = await call(route, { page_size: 100, start_cursor: cursor });
        if (!Array.isArray(result.results)) throw new Error('Notion 没有返回页面列表。');
        for (const item of result.results) {
          const key = cleanId(item.id);
          if (!key || item.archived || item.in_trash || !['page', 'data_source'].includes(item.object)) continue;
          const data = item.object === 'data_source';
          const prop = Object.values(item.properties ?? {}).find(p => p?.type === 'title');
          const title = plain(data ? item.title : prop?.title) || (data ? '未命名数据库' : '未命名页面');
          if (data) sources.add(key);
          const owner = parent || cleanId(item.parent?.page_id || item.parent?.data_source_id);
          nodes.set(key, { title, owner, data, url: item.url });
        }
        status('正在读取 Notion，已找到 ' + (nodes.size - sources.size) + ' 个页面。');
        if (!result.has_more) break;
        cursor = result.next_cursor;
        if (!cursor || cursors.has(cursor)) throw new Error('Notion 的分页已中断，请稍后重试。');
        cursors.add(cursor);
      } while (cursor);
    }
    await list('search');
    for (const key of sources) {
      if (paused()) break;
      await list('data_sources/' + key + '/query', key);
    }
    for (const [key, node] of nodes) {
      if (node.data) continue;
      const folder = [], seen = new Set([key]);
      let owner = node.owner;
      while (nodes.has(owner) && !seen.has(owner)) {
        seen.add(owner);
        folder.unshift(nodes.get(owner).title);
        owner = nodes.get(owner).owner;
      }
      const id = 'page-' + key;
      entries.set(id, { id, title: node.title, folder, tags: ['Notion/页面'], images: [],
        source: /^https:\/\/(?:www\.)?notion\.so\//i.test(node.url) ? node.url : site + '/' + key });
    }
    return { entries, complete: !paused() };
  }

  async function expand(note) {
    const id = cleanId(note.id.slice(5));
    if (!id) throw new Error('Notion 页面 ID 无效。');
    const page = await call('pages/' + id + '/markdown');
    if (typeof page.markdown !== 'string') throw new Error('Notion 未返回正文。');
    if (page.truncated) throw new Error('正文不完整，请检查子页面授权或分拆超长页面后再同步。');
    const text = page.markdown.replace(/<(page|database)\s+[^>]*?url="(https:\/\/[^"]+)"[^>]*>([^<]*)<\/\1>/gi,
      (_, kind, url, title) => '[' + (title || 'Notion') + '](<' + url + '>)');
    return formatNote(note, text, notionFile);
  }
  return { collect, expand };
}

export function notionFile(href, label) {
  let url;
  try { url = new URL(href); } catch { return; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return;
  if (!/(^|\.)(notion\.so|notion-static\.com|notionusercontent\.com|notion\.site)$/.test(url.hostname) &&
      !/^(?:prod-files-secure|prod-files|secure\.notion-static\.com|prod-files-secure-us-west-2)\.s3[.-][a-z0-9-]+\.amazonaws\.com$/.test(url.hostname) &&
      !(url.hostname === 's3.us-west-2.amazonaws.com' && /^\/(?:secure\.notion-static\.com|prod-files-secure)\//.test(url.pathname))) return;
  let name;
  try { name = decodeURIComponent(url.pathname.split('/').pop()); } catch { return; }
  if (!/\.[a-z0-9]{1,10}$/i.test(name) && !/\.[a-z0-9]{1,10}$/i.test(label)) return;
  return { path: url.href, name: /\.[a-z0-9]{1,10}$/i.test(name) ? name : label };
}

export const platform = {
  name: 'Notion', site, homePath: '/', profilePath: /^\//, api,
  text: { intro: '把已授权的页面和数据库条目按目录保存为本地 Markdown。' },
  emptyMessage: '没有读到页面，请在 Notion 把页面分享给此连接，再等待索引更新。',
  ...notionAPI(() => api.token()),
  async fetchFile(file) {
    if (!notionFile(file.path, file.name)) throw new Error('附件来源无效。');
    // 文件签名 URL 不得携带 Notion 的 API 令牌。
    return attachment(await request(file.path, {}, 'Notion 附件'));
  }
};
