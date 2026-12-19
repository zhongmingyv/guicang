// inspectPage 注入到今日头条页面（ISOLATED world）运行，必须自包含。只读取网页已经显示的收藏列表，不构造接口请求。
// 动作：{type:'state'}、{type:'open-favorite'}、{type:'list'}、{type:'more'}；无动作时读取当前页。
export function inspectPage(action) {
  const site = 'https://www.toutiao.com';
  const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
  const visible = node => Boolean(node && (node.offsetWidth || node.offsetHeight || node.getClientRects().length));
  const blocked = Boolean(document.querySelector('#captcha_container, .captcha_verify_container'));

  function entry(value, title) {
    let url;
    try { url = new URL(String(value ?? ''), location.href); } catch { return null; }
    if (!/(^|\.)toutiao\.com$/.test(url.hostname)) return null;
    let match, id, source, type, video = false;
    if ((match = /^\/(?:article|group)\/(\d{6,25})/.exec(url.pathname) || /^\/[ai](\d{6,25})\/?$/.exec(url.pathname))) {
      type = '文章'; id = 'article-' + match[1]; source = site + '/article/' + match[1] + '/';
    } else if ((match = /^\/w\/(?:a|i)?(\d{6,25})/.exec(url.pathname))) {
      type = '微头条'; id = 'w-' + match[1]; source = site + '/w/' + match[1] + '/';
    } else if ((match = /^\/video\/(\d{6,25})/.exec(url.pathname))) {
      type = '视频'; id = 'video-' + match[1]; source = site + '/video/' + match[1] + '/'; video = true;
    } else return null;
    return { id, title: clean(title).slice(0, 180) || '今日头条' + type, source, author: '', text: '', video, images: [],
      tags: ['今日头条/' + type] };
  }

  // 自己的主页链接在页头头像上；收藏标签只在自己的主页出现。
  const header = document.querySelector('.toutiao-header, .main-header, header, [class*="header"]');
  const profile = [...(header?.querySelectorAll('a[href*="/c/user/"]') ?? [])].map(link => link.href).find(Boolean) || '';
  const loginButton = [...(header?.querySelectorAll('a, button, div, span') ?? [])]
    .some(node => node.children.length === 0 && clean(node.textContent) === '登录' && visible(node));
  const tabs = [...document.querySelectorAll('[role="tab"], li, a, div, span, button')]
    .filter(node => node.children.length <= 1 && /^收藏(?:\s*\d+)?$/.test(clean(node.textContent)) && visible(node) && !node.closest('header'));
  const active = tabs.some(node => node.closest('[aria-selected="true"], [class*="active"], [class*="selected"], [class*="current"]'));
  const favorite = /^\/c\/user\//.test(location.pathname) && (active || /[?&]tab=favou?rite/.test(location.search));

  if (action?.type === 'state') return { blocked, favorite, profile, login: profile ? true : loginButton ? false : null };
  if (action?.type === 'open-favorite') {
    if (favorite) return { blocked, favorite: true };
    tabs[0]?.click();
    return { blocked, favorite: false };
  }
  if (action?.type === 'more') {
    // 后台标签页不一定派发滚动事件，滚动后补发一次。
    for (const box of [document.scrollingElement, ...document.querySelectorAll('div, main, section')]) {
      if (!box || box.scrollHeight <= box.clientHeight + 4) continue;
      if (box !== document.scrollingElement && !/auto|scroll|overlay/.test(getComputedStyle(box).overflowY)) continue;
      box.scrollTop = box.scrollHeight;
      box.dispatchEvent(new Event('scroll'));
    }
    window.dispatchEvent(new Event('scroll'));
    return true;
  }
  if (action?.type === 'list') {
    const links = new Map();
    for (const link of document.querySelectorAll('a[href]')) {
      if (link.closest('header, nav, aside, [class*="header"], [class*="sidebar"], [class*="recommend"], [class*="right-container"]')) continue;
      const found = entry(link.href, link.getAttribute('title') || link.textContent);
      if (!found) continue;
      const previous = links.get(found.id);
      if (!previous || (previous.title.startsWith('今日头条') && !found.title.startsWith('今日头条')) || found.title.length > previous.title.length)
        links.set(found.id, found);
    }
    const end = /没有更多|已经到底|暂无收藏|还没有收藏/.test(clean(document.body.innerText).slice(-400));
    return { blocked, favorite, end, links: [...links.values()] };
  }
  const detail = entry(location.href, document.querySelector('h1')?.textContent || document.title.replace(/\s*[-_]\s*今日头条$/, ''));
  return detail ? { links: [], detail } : { links: [] };
}
