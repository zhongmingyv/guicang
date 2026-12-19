// inspectPage 注入到语雀页面（ISOLATED world）运行，必须自包含。使用语雀网页自己的接口，凭据为页面 Cookie。
// 动作：{type:'state'}、{type:'books'}、{type:'dom-books'}、{type:'toc',namespace}、{type:'doc',bookId,slug}；无动作时读取当前页。
export async function inspectPage(action) {
  const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
  const get = async (path, type = 'json') => {
    try {
      const response = await fetch(path, { credentials: 'include', headers: type === 'json' ? { accept: 'application/json' } : {},
        signal: AbortSignal.timeout(30000) });
      if (!response.ok) return { status: response.status };
      return { status: response.status, body: type === 'json' ? await response.json() : await response.text() };
    } catch { return { status: 0 }; }
  };
  const reserved = new Set(['dashboard', 'r', 'api', 'settings', 'explore', 'help', 'login', 'register', 'organizations',
    'search', 'notifications', 'go', 'about', 'download', 'blog', 'docs', 'messages', 'recycles', 'notes', 'new']);

  if (action?.type === 'state') {
    const { status, body } = await get('/api/mine');
    return { login: status === 401 || status === 403 || /^\/login/.test(location.pathname) ? false : body?.data?.id ? true : null };
  }
  if (action?.type === 'books') {
    // 个人和团队的知识库都在「知识库分组」接口里；只认带 slug 和所属用户的知识库对象。
    const books = new Map();
    const walk = value => {
      if (Array.isArray(value)) { value.forEach(walk); return; }
      if (!value || typeof value !== 'object') return;
      const login = value.user?.login ?? value.group?.login;
      const namespace = value.namespace || (login && value.slug ? login + '/' + value.slug : '');
      if ((value.type === 'Book' || value.type === 'Design' || value.book_type) && value.id && /^[^/]+\/[^/]+$/.test(namespace))
        books.set(String(value.id), { id: String(value.id), name: clean(value.name), namespace });
      for (const item of Object.values(value)) if (item && typeof item === 'object') walk(item);
    };
    for (const path of ['/api/mine/book_stacks', '/api/mine/user_books?offset=0&limit=500', '/api/mine/books?offset=0&limit=500']) {
      const { body } = await get(path);
      if (body?.data) walk(body.data);
    }
    return { books: [...books.values()] };
  }
  if (action?.type === 'dom-books') {
    const books = new Map();
    for (const link of document.querySelectorAll('main a[href], [class*="content"] a[href]')) {
      if (link.closest('nav, aside, header, [class*="sidebar"], [class*="Sidebar"]')) continue;
      let url;
      try { url = new URL(link.href); } catch { continue; }
      const parts = url.pathname.split('/').filter(Boolean);
      if (!/(^|\.)yuque\.com$/.test(url.hostname) || parts.length !== 2 || reserved.has(parts[0].toLowerCase())) continue;
      const namespace = parts.map(decodeURIComponent).join('/');
      if (!books.has(namespace)) books.set(namespace, { id: '', name: clean(link.textContent).slice(0, 60), namespace });
    }
    return { books: [...books.values()] };
  }
  if (action?.type === 'toc') {
    // 知识库首页的 HTML 里带有 appData，其中 book.toc 是完整目录。
    const page = await get('/' + action.namespace.split('/').map(encodeURIComponent).join('/'), 'text');
    let data = null;
    const encoded = /decodeURIComponent\("(.+?)"\)\)/s.exec(page.body ?? '')?.[1];
    try { data = encoded ? JSON.parse(decodeURIComponent(encoded)) : null; } catch { data = null; }
    const book = data?.book;
    if (book?.id && Array.isArray(book.toc)) {
      // 目录项用 parent_uuid 串起层级；分组（TITLE）和带子文档的文档都作为上级文件夹。
      const byUuid = new Map(book.toc.filter(item => item.uuid).map(item => [item.uuid, item]));
      const ancestors = item => {
        const path = [], seen = new Set();
        for (let parent = byUuid.get(item.parent_uuid); parent && !seen.has(parent.uuid) && path.length < 7; parent = byUuid.get(parent.parent_uuid)) {
          seen.add(parent.uuid);
          path.unshift(clean(parent.title) || '未命名');
        }
        return path;
      };
      return { bookId: String(book.id), name: clean(book.name), docs: book.toc
        .filter(item => String(item.type).toUpperCase() === 'DOC' && item.url)
        .map(item => ({ id: String(item.doc_id ?? item.id ?? ''), slug: String(item.url), title: clean(item.title), path: ancestors(item) })) };
    }
    if (!action.bookId) return { status: page.status };
    const list = await get('/api/docs?book_id=' + encodeURIComponent(action.bookId));
    if (!Array.isArray(list.body?.data)) return { status: list.status };
    return { bookId: action.bookId, name: '', docs: list.body.data.map(item => ({ id: String(item.id), slug: String(item.slug), title: clean(item.title) })) };
  }
  if (action?.type === 'doc') {
    const { status, body } = await get('/api/docs/' + encodeURIComponent(action.slug) + '?book_id=' + encodeURIComponent(action.bookId) +
      '&merge_dynamic_data=false&mode=markdown');
    const doc = body?.data;
    if (!doc) return { status };
    const images = [], slots = new Map();
    const picture = value => {
      let url;
      try { url = new URL(value.replace(/#.*$/, ''), location.href).href; } catch { return ''; }
      if (!/^https?:/.test(url)) return '';
      if (!slots.has(url) && images.length < 30) { slots.set(url, images.length); images.push(url); }
      return slots.has(url) ? '\n\n<<cm-image:' + slots.get(url) + '>>\n\n' : '![](' + url.replace(/[()\s<>]/g, encodeURIComponent) + ')';
    };
    // 语雀导出的 Markdown 里夹有 <br />、<font> 等 HTML，Obsidian 可以直接显示，只把图片换成占位符。
    const markdown = String(doc.sourcecode ?? '')
      .replace(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g, (_, url) => picture(url))
      .replace(/<img\b[^>]*\bsrc="([^"]+)"[^>]*>/gi, (_, url) => picture(url))
      .replace(/\n{3,}/g, '\n\n').trim();
    // 语雀的 Markdown 导出会丢掉部分表格（表格卡片、合并单元格等），另取 lake 原文供扩展页比对和转换。
    let lake = /<!doctype lake|<card\b|<table\b/i.test(String(doc.content ?? '')) ? String(doc.content) : '';
    if (!lake) {
      const full = await get('/api/docs/' + encodeURIComponent(action.slug) + '?book_id=' + encodeURIComponent(action.bookId) +
        '&merge_dynamic_data=false');
      const data = full.body?.data ?? {};
      lake = String(data.content || data.body_lake || data.body_asl || data.body || '');
    }
    return { title: clean(doc.title), type: String(doc.type ?? ''), author: clean(doc.user?.name ?? doc.creator?.name),
      markdown, images, lake };
  }
  return { links: [] };
}
