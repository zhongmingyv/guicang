export function inspectPage(action) {
  const route = /^\/(?:explore|discovery\/item|user\/profile\/[a-f0-9]{24})\/([a-f0-9]{24})(?:\/|$)/i;
  const noteLink = value => {
    try {
      const url = new URL(value, location.href);
      const match = route.exec(url.pathname);
      if (url.origin === 'https://www.xiaohongshu.com' && match)
        return { id: match[1].toLowerCase(), url: url.href };
    } catch { /* ignore invalid links */ }
    return null;
  };
  const plain = node => (node?.innerText || node?.textContent || '').trim();
  const visible = node => node.getClientRects().length > 0;
  const profileRoute = /^\/user\/profile\/[a-f0-9]{24}\/?$/i;
  if (action === 'profile') {
    const ownProfile = [...document.querySelectorAll('a[href*="/user/profile/"]')].find(element =>
      visible(element) && /^(?:我|我的|Me|Profile)$/i.test(plain(element)) && profileRoute.test(new URL(element.href).pathname));
    const url = ownProfile && new URL(ownProfile.href);
    if (!url || url.origin !== location.origin) return null;
    url.searchParams.set('tab', 'fav');
    return url.href;
  }
  const blocked = /^(?:\/404|\/login|\/captcha|\/website-login)(?:\/|$)/.test(location.pathname);
  if (blocked) return { blocked: true };
  const favoritesTab = [...document.querySelectorAll('.reds-tab-item, [role="tab"]')]
    .find(element => visible(element) && /^(?:收藏|Saved|Favou?rites)$/i.test(plain(element)));
  const favorites = profileRoute.test(location.pathname) && Boolean(favoritesTab &&
    (favoritesTab.classList.contains('active') || favoritesTab.getAttribute('aria-selected') === 'true'));
  if (action === 'favorites' && !favorites) {
    if (profileRoute.test(location.pathname) && favoritesTab) favoritesTab.click();
    return { favorites: false, links: [] };
  }
  const cards = action === 'favorites' || action === 'scroll' || action === 'top'
    ? Array.from(document.querySelectorAll('.tab-content-item .feeds-container .note-item')).filter(visible)
    : [];
  if (action === 'scroll' || action === 'top') {
    if (!favorites) return { bottom: true };
    let scroll = cards.at(-1)?.parentElement ?? document.scrollingElement;
    while (scroll && scroll !== document.scrollingElement &&
        !(/auto|scroll/.test(getComputedStyle(scroll).overflowY) && scroll.scrollHeight > scroll.clientHeight + 2))
      scroll = scroll.parentElement;
    scroll ||= document.scrollingElement;
    if (action === 'top') {
      scroll.scrollTo({ top: 0, behavior: 'instant' });
      return { favorites };
    }
    const bottom = scroll.scrollTop + scroll.clientHeight + 4 >= scroll.scrollHeight;
    if (!bottom) scroll.scrollTo({ top: scroll.scrollTop + Math.max(300, Math.floor(scroll.clientHeight * 0.86)),
      behavior: 'instant' });
    return { bottom };
  }
  const meta = property => document.querySelector('meta[property="' + property + '"]')?.content?.trim() || '';
  const media = value => {
    if (!value) return '';
    try {
      const url = new URL(value, location.href);
      if (url.protocol === 'https:' && !url.username && !url.password &&
          (url.hostname === 'www.xiaohongshu.com' || /(^|\.)xhscdn\.com$/.test(url.hostname)))
        return url.href;
    } catch { /* an unretrievable attachment */ }
    return '';
  };

  const urls = new Map();
  const anchors = action === 'favorites'
    ? cards.flatMap(card => [...card.querySelectorAll('a.cover[href], a.title[href]')])
    : document.querySelectorAll('a[href]');
  for (const element of anchors) {
    if (!visible(element)) continue;
    const note = noteLink(element.href);
    if (!note) continue;
    const card = element.closest('section.note-item, .note-item');
    const heading = card?.querySelector('a.title, .title, [class~="title"]');
    const title = plain(heading) || plain(element) || element.getAttribute('aria-label') || '';
    const previous = urls.get(note.id);
    if (!previous || (!previous.title && title)) {
      note.title = title.slice(0, 150);
      urls.set(note.id, note);
    }
  }
  if (action === 'favorites') {
    const panels = [...document.querySelectorAll('.tab-content-item')].filter(visible);
    const finished = panels.some(panel => [...panel.querySelectorAll('.no-more, .feed-end, .empty, [class*="no-more"]')]
      .some(element => /没有更多|已到底|暂无收藏|还没有收藏/.test(plain(element))));
    return { favorites, finished, links: [...urls.values()] };
  }

  const active = noteLink(location.href) || noteLink(document.querySelector('link[rel="canonical"]')?.href);
  const titleElement = document.querySelector('#detail-title');
  const body = document.querySelector('#detail-desc') || document.querySelector('#noteContainer .note-content .desc');
  const container = document.querySelector('#noteContainer, .note-detail-mask, [class~="note-detail"]');
  if (!active || (!titleElement && !body && !(container && meta('og:title')))) return { links: [...urls.values()] };

  const title = plain(titleElement) || meta('og:title') || '小红书笔记';
  const author = plain((container || document).querySelector('.author-container .username, .author-wrapper .username, .author .username'));
  const players = Array.from((container || document).querySelectorAll('video'));
  const declaredVideos = [meta('og:video:secure_url'), meta('og:video:url'), meta('og:video')].filter(Boolean);
  const video = players.length > 0 || declaredVideos.length > 0;
  const videoUrl = players.flatMap(player => [
    player.currentSrc, player.getAttribute('src'), ...Array.from(player.querySelectorAll('source[src]'), source => source.src)
  ]).concat(declaredVideos).map(media).find(Boolean) || '';
  const gallery = container || document;
  const images = new Map();
  for (const element of gallery.querySelectorAll('.swiper-slide img, .note-slider img, .media-container img')) {
    const src = media(element.currentSrc || element.getAttribute('src') || element.getAttribute('data-src'));
    if (src) images.set(new URL(src).origin + new URL(src).pathname.split('!')[0], src);
  }
  const cover = media(meta('og:image'));
  if (!images.size && cover) images.set(cover, cover);
  return {
    links: [...urls.values()],
    detail: { ...active, title, author, text: plain(body) || meta('og:description'),
      images: [...images.values()].slice(0, 20), video, videoUrl }
  };
}
