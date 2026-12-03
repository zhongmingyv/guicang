// inspectPage 注入到 CSDN 页面（ISOLATED world）运行，必须自包含。收藏数据来自个人中心网页自己使用的接口。
// 动作：{type:'folders'}、{type:'items',id,page}；无动作时读取当前文章。
export async function inspectPage(action) {
  const api = 'https://mp-action.csdn.net/interact/wrapper/pc/favorite/v1/api/';
  const user = /(?:^|;\s*)UserName=([^;]+)/.exec(document.cookie)?.[1] ?? '';
  const clean = value => String(value ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  const get = async path => {
    try {
      const response = await fetch(api + path, { credentials: 'include', signal: AbortSignal.timeout(15000) });
      const body = await response.json();
      return body?.code === 200 ? body.data ?? {} : null;
    } catch { return null; }
  };
  if (action?.type === 'folders') {
    if (!user) return { login: false };
    const data = await get('getFolderList?username=' + user + '&pageSize=200');
    return { login: true, folders: data ? (data.list ?? []).map(item => ({ id: String(item.id), name: clean(item.name) }))
      .filter(item => /^\d+$/.test(item.id)) : null };
  }
  if (action?.type === 'items') {
    const data = await get('getFavoritesByFolderId?folderId=' + action.id + '&page=' + action.page + '&pageSize=50&sources=&username=' + user);
    if (!data) return null;
    const list = data.list ?? [];
    const kinds = { BLOG: '博客', DOWNLOAD: '下载', BBS: '论坛', ASK: '问答', EDU: '学院', MALL: '商城' };
    const links = list.map(item => {
      let url;
      try { url = new URL(item.url); } catch { return null; }
      if (!['https:', 'http:'].includes(url.protocol)) return null;
      const article = /(^|\.)csdn\.net$/.test(url.hostname) && /\/article\/details\/(\d+)/.exec(url.pathname)?.[1];
      return { id: article ? 'blog-' + article : 'fav-' + item.id, title: clean(item.title).slice(0, 180) || 'CSDN 收藏',
        source: url.href, author: clean(item.author).slice(0, 120), text: clean(item.description).slice(0, 5000),
        video: false, images: [], tags: ['CSDN/' + (kinds[item.source] ?? '其他')] };
    }).filter(Boolean);
    return { count: list.length, total: Number(data.total) || 0, links };
  }
  const article = /\/article\/details\/(\d+)/.exec(location.pathname)?.[1];
  if (!article) return { links: [] };
  return { links: [], detail: { id: 'blog-' + article, title: clean(document.querySelector('#articleContentId, h1')?.textContent || document.title).slice(0, 180),
    source: location.origin + location.pathname, author: '', text: '', video: false, images: [], tags: ['CSDN/博客'] } };
}
