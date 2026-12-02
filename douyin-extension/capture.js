export function inspectPage(action) {
  const site = 'https://www.douyin.com';
  const itemRoute = /^\/(video|note)\/([0-9]{15,25})(?:\/|$)/;
  const ownProfile = /^\/user\/self\/?$/.test(location.pathname);
  const visible = node => node.getClientRects().length > 0;
  const text = node => (node?.innerText || node?.textContent || '').trim();
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  const favoritesTab = tabs.find(tab => visible(tab) && text(tab) === '收藏');
  if (action === 'profile') {
    return ownProfile && favoritesTab ? site + '/user/self?showTab=favorite_collection' : null;
  }
  if (/^\/(?:verify|captcha|login|error)(?:\/|$)/.test(location.pathname)) return { blocked: true };
  const favorites = ownProfile && favoritesTab?.getAttribute('aria-selected') === 'true';
  if (action === 'favorites' && !favorites) {
    if (ownProfile && favoritesTab) favoritesTab.click();
    return { favorites: false, links: [] };
  }

  const activeFolder = tabs.find(tab => visible(tab) && text(tab) === '收藏夹' && tab.getAttribute('aria-selected') === 'true');
  const folderPanel = activeFolder && document.getElementById(activeFolder.getAttribute('aria-controls'));
  const list = [...document.querySelectorAll('[data-e2e="user-favorite-list"]')].find(visible) ??
    (favorites ? [folderPanel, ...document.querySelectorAll('[role="dialog"]')].find(node => node && visible(node) &&
      node.querySelector('a[href*="/video/"], a[href*="/note/"]')) : null);
  if (action === 'scroll' || action === 'top') {
    if (!favorites) return { bottom: true };
    let scroll = list?.querySelector('[data-e2e="scroll-list"]') || list || document.scrollingElement;
    while (scroll && scroll !== document.scrollingElement &&
      !(/auto|scroll/.test(getComputedStyle(scroll).overflowY) && scroll.scrollHeight > scroll.clientHeight + 2))
      scroll = scroll.parentElement;
    scroll ||= document.scrollingElement;
    const bottom = scroll.scrollTop + scroll.clientHeight + 4 >= scroll.scrollHeight;
    if (action === 'top') scroll.scrollTo({ top: 0, behavior: 'instant' });
    else if (!bottom) scroll.scrollTo({
      top: scroll.scrollTop + Math.max(300, Math.floor(scroll.clientHeight * 0.86)), behavior: 'instant'
    });
    return { bottom };
  }

  function item(url) {
    try {
      const target = new URL(url, location.href);
      const match = itemRoute.exec(target.pathname);
      if (target.origin !== site || !match) return null;
      return { id: match[2], kind: match[1], url: site + '/' + match[1] + '/' + match[2] };
    } catch { return null; }
  }
  const entries = new Map();
  if (favorites && list) {
    for (const link of list.querySelectorAll('a[href*="/video/"], a[href*="/note/"]')) {
      if (!visible(link)) continue;
      const entry = item(link.href);
      if (!entry) continue;
      entry.title = (link.getAttribute('title') || text(link) || link.querySelector('img')?.alt || '').slice(0, 180);
      const existing = entries.get(entry.id);
      if (!existing || (!existing.title && entry.title)) entries.set(entry.id, entry);
    }
  }
  if (action === 'favorites') {
    const panel = list || document.querySelector('[role="tabpanel"]:not([hidden])');
    const end = panel && /(?:暂无收藏|暂时没有收藏|没有更多了|已经到底了)\s*$/.test(text(panel));
    return { favorites, finished: Boolean(end), links: [...entries.values()] };
  }
  const current = item(location.href);
  if (!current) return { links: [...entries.values()] };
  if (action === 'playback') {
    const player = [...document.querySelectorAll('video')].find(node => node.currentSrc);
    if (!player || current.kind !== 'video') return false;
    player.muted = true;
    player.play().catch(() => {});
    return true;
  }

  const meta = property => document.querySelector('meta[property="' + property + '"]')?.content?.trim() || '';
  const info = document.querySelector('[data-e2e="detail-video-info"]');
  const description = document.querySelector('[data-e2e="video-desc"], [data-e2e="video-description"], [data-e2e="note-description"]') ||
    info?.querySelector('h1, h2') || info?.lastElementChild;
  const root = [...document.querySelectorAll('[data-e2e="feed-active-video"], [data-e2e="video-detail"], [data-e2e="video-player"]')]
    .find(visible) || document;
  const players = [...root.querySelectorAll('video')].filter(player => player.currentSrc || visible(player));
  const title = meta('og:title') || text(description?.querySelector('h1')) ||
    text(description) || document.title.replace(/\s*[-–]\s*抖音\s*$/, '').trim();
  if ((!players.length && !meta('og:image') && !description) || !title || title === '抖音') return { links: [] };
  const author = text(document.querySelector('[data-e2e="video-author"], [data-e2e="video-author-name"], [data-e2e="author-name"]'));
  const media = value => {
    if (!value) return '';
    try {
      const url = new URL(value, location.href);
      const domains = /(^|\.)(douyin\.com|douyinvod\.com|douyinpic\.com|douyinstatic\.com|byteimg\.com|snssdk\.com|amemv\.com)$/;
      return url.protocol === 'https:' && !url.username && !url.password && domains.test(url.hostname) ? url.href : '';
    } catch { return ''; }
  };
  const video = current.kind === 'video';
  const videoUrl = video ? players.flatMap(player => [
    player.currentSrc, player.getAttribute('src'), ...[...player.querySelectorAll('source[src]')].map(source => source.src)
  ]).concat(meta('og:video:secure_url'), meta('og:video:url'), meta('og:video')).map(media).find(Boolean) || '' : '';
  const images = new Set();
  if (!video) {
    for (const image of root.querySelectorAll('.swiper-slide img, [data-e2e="note-image"] img, [data-e2e="image-list"] img')) {
      const src = media(image.currentSrc || image.getAttribute('src'));
      if (src) images.add(src);
    }
  }
  const cover = media(meta('og:image')) || media(players[0]?.poster);
  if (!images.size && cover) images.add(cover);
  return { links: [], detail: { ...current, title: title.slice(0, 300), text: text(description) || meta('og:description'),
    author, video, videoUrl, images: [...images].slice(0, 20) } };
}
