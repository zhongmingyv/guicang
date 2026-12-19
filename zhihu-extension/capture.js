// inspectPage 注入到知乎页面（ISOLATED world）运行，必须自包含。优先用网页自身的接口，接口不可用时读取页面。
// 动作：{type:'me'}、{type:'folders',token,offset}、{type:'items',id,offset}、{type:'dom-folders'}、{type:'dom-items'}；无动作时读取当前页。
export async function inspectPage(action) {
  const site = 'https://www.zhihu.com';
  const clean = value => String(value ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  function entry(value, title, author, text) {
    let url;
    try { url = new URL(String(value ?? '').replace(/^http:/, 'https:'), site); } catch { return null; }
    if (!/(^|\.)zhihu\.com$/.test(url.hostname)) return null;
    const path = url.pathname.replace(/^\/api\/v4/, '');
    let match, id, source, type;
    if ((match = /^\/questions?\/(\d+)\/answers?\/(\d+)/.exec(path))) {
      type = '回答'; id = 'answer-' + match[2]; source = site + '/question/' + match[1] + '/answer/' + match[2];
    } else if ((match = /^\/answers?\/(\d+)/.exec(path))) {
      type = '回答'; id = 'answer-' + match[1]; source = site + '/answer/' + match[1];
    } else if ((match = /^\/(?:p|articles)\/(\d+)/.exec(path))) {
      type = '文章'; id = 'article-' + match[1]; source = 'https://zhuanlan.zhihu.com/p/' + match[1];
    } else if ((match = /^\/pins?\/(\d+)/.exec(path))) {
      type = '想法'; id = 'pin-' + match[1]; source = site + '/pin/' + match[1];
    } else if ((match = /^\/zvideos?\/(\d+)/.exec(path))) {
      type = '视频'; id = 'zvideo-' + match[1]; source = site + '/zvideo/' + match[1];
    } else return null;
    return { id, title: clean(title).slice(0, 180) || '知乎' + type, source, author: clean(author).slice(0, 120),
      text: clean(text).slice(0, 5000), video: false, images: [], tags: ['知乎/' + type] };
  }
  const get = async path => {
    try {
      const response = await fetch(site + path, { credentials: 'include', headers: { 'x-requested-with': 'fetch' }, signal: AbortSignal.timeout(15000) });
      return response.ok ? await response.json() : null;
    } catch { return null; }
  };
  const blocked = /^\/account\/unhuman/.test(location.pathname);
  const login = !/^\/signin/.test(location.pathname) && Boolean(document.querySelector('.AppHeader-profile, .AppHeader-profileEntry, [class*="SelfCollection"]'));

  if (action?.type === 'me') {
    const data = await get('/api/v4/me');
    return { blocked, login: login || Boolean(data?.url_token), token: data?.url_token ?? '' };
  }
  if (action?.type === 'folders') {
    const data = await get('/api/v4/people/' + encodeURIComponent(action.token) + '/collections?offset=' + action.offset + '&limit=20');
    if (!Array.isArray(data?.data)) return {};
    return { end: data.paging?.is_end !== false || !data.data.length,
      folders: data.data.map(item => ({ id: String(item.id), name: clean(item.title) })).filter(item => /^\d+$/.test(item.id)) };
  }
  if (action?.type === 'items') {
    const data = await get('/api/v4/collections/' + action.id + '/items?offset=' + action.offset + '&limit=20');
    if (!Array.isArray(data?.data)) return {};
    const links = data.data.map(({ content }) => {
      if (!content) return null;
      const address = content.type === 'answer' && content.question?.id ? site + '/question/' + content.question.id + '/answer/' + content.id
        : content.type === 'pin' ? site + '/pin/' + content.id
        : content.type === 'article' ? 'https://zhuanlan.zhihu.com/p/' + content.id
        : content.type === 'zvideo' ? site + '/zvideo/' + content.id : content.url;
      const item = entry(address, content.title || content.question?.title || content.excerpt_title, content.author?.name, content.excerpt);
      // 收藏夹接口已带全文 HTML（页面上「阅读全文」展开的就是它）。直接保存，避免逐篇打开原文触发知乎的 40362 访问限制。
      if (item) {
        const body = Array.isArray(content.content)
          ? content.content.map(part => part?.type === 'image' && part.url ? '<img src="' + String(part.url).replace(/"/g, '&quot;') + '">'
            : typeof part?.content === 'string' ? '<p>' + part.content + '</p>' : '').join('')
          : typeof content.content === 'string' ? content.content : '';
        if (body.trim()) item.html = body;
        const time = Number(content.updated_time ?? content.updated ?? content.created_time ?? content.created ?? 0);
        if (time) item.published = new Date(time * 1000).toISOString().slice(0, 10);
      }
      return item;
    }).filter(Boolean);
    return { end: data.paging?.is_end !== false || !data.data.length, links };
  }
  const next = () => {
    const button = document.querySelector('.Pagination .PaginationButton-next');
    return Boolean(button && !button.disabled);
  };
  if (action?.type === 'dom-folders') {
    const folders = new Map();
    for (const link of document.querySelectorAll('[class*="SelfCollectionItem"] a[href*="/collection/"]')) {
      const id = /\/collection\/(\d+)/.exec(link.getAttribute('href'))?.[1];
      if (id && !folders.has(id) && clean(link.textContent)) folders.set(id, { id, name: clean(link.textContent) });
    }
    return { blocked, folders: [...folders.values()], next: next() };
  }
  const links = new Map();
  for (const item of document.querySelectorAll('.ContentItem')) {
    const heading = item.querySelector('.ContentItem-title');
    const candidates = [heading?.querySelector('a')?.href, ...[...item.querySelectorAll('meta[itemprop="url"]')].map(meta => meta.content),
      ...[...item.querySelectorAll('.ContentItem-time a, a[href*="/pin/"], a[href*="/zvideo/"]')].map(link => link.href)];
    const found = candidates.map(url => url && entry(url, heading?.textContent || item.innerText.slice(0, 40),
      item.querySelector('.AuthorInfo meta[itemprop="name"]')?.content, '')).find(Boolean);
    if (found && !links.has(found.id)) links.set(found.id, found);
  }
  if (action?.type === 'dom-items') return { blocked, links: [...links.values()], next: next() };
  if (/^\/collection\/\d+/.test(location.pathname)) return { links: [...links.values()] };
  const detail = entry(location.href, document.querySelector('h1')?.textContent || document.title, '', '');
  return detail ? { links: [], detail } : { links: [] };
}
