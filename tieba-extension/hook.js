// 在贴吧页面的 MAIN world 于 document_start 运行。
// 只旁听贴吧网页自己发出的请求，保留登录状态、收藏列表和帖子内容，不构造任何请求。
(() => {
  const key = '__collectionMasterTieba';
  if (globalThis[key]) return;
  const store = { user: null, lists: [], posts: [] };
  Object.defineProperty(globalThis, key, { value: store });

  function keep(path, response) {
    const data = response?.data && typeof response.data === 'object' ? response.data : response;
    if (!data || typeof data !== 'object') return;
    if (path === '/c/u/feed/threadStoreList') {
      store.lists.push({ items: data.list || data.thread_list || [], more: Number(data.has_more) === 1,
        ok: !Number(response.error_code ?? response.no ?? response.errno ?? 0) });
      if (store.lists.length > 300) store.lists.shift();
    } else if (path === '/c/f/pb/page_pc') {
      if (data.first_floor) store.posts.push({ thread: data.thread, first: data.first_floor, forum: data.forum });
      if (store.posts.length > 5) store.posts.shift();
    } else if (path === '/mo/q/work/user' || path === '/c/s/pc/sync') {
      for (const value of [data, data.user, data.user_info]) {
        if (value && typeof value === 'object' && 'is_login' in value)
          store.user = { login: Number(value.is_login) === 1, portrait: String(value.portrait ?? store.user?.portrait ?? '') };
      }
    }
  }
  const wanted = new Set(['/c/u/feed/threadStoreList', '/c/f/pb/page_pc', '/mo/q/work/user', '/c/s/pc/sync']);
  const pathOf = value => {
    try { return new URL(String(value), location.href).pathname; } catch { return ''; }
  };

  const open = XMLHttpRequest.prototype.open;
  const send = XMLHttpRequest.prototype.send;
  const marked = new WeakMap();
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    const path = pathOf(url);
    if (wanted.has(path)) marked.set(this, path);
    else marked.delete(this);
    return open.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    const path = marked.get(this);
    if (path) {
      this.addEventListener('load', () => {
        try { keep(path, this.responseType === 'json' ? this.response : JSON.parse(this.responseText)); }
        catch { /* the page handles malformed responses itself */ }
      }, { once: true });
    }
    return send.apply(this, args);
  };
})();
