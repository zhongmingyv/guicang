export function inspectPage(action) {
  const www = 'https://www.bilibili.com';
  const space = 'https://space.bilibili.com';
  const visible = element => element.getClientRects().length > 0;
  const text = element => (element?.innerText || element?.textContent || '').trim();
  const current = new URL(location.href);
  const owner = current.origin === space && /^\/(\d+)\/favlist\/?$/.exec(current.pathname)?.[1];
  const canonicalFolder = (value, folderOwner) => {
    try {
      const url = new URL(value, location.href);
      const profile = /^\/(\d+)\/favlist\/?$/.exec(url.pathname);
      if (url.origin !== space || !profile || (folderOwner && folderOwner !== profile[1])) return '';
      const result = new URL(space + '/' + profile[1] + '/favlist');
      const fid = url.searchParams.get('fid');
      if (/^\d+$/.test(fid ?? '')) result.searchParams.set('fid', fid);
      const type = url.searchParams.get('ftype');
      if (type === 'create' || type === 'collect') result.searchParams.set('ftype', type);
      return result.href;
    } catch { return ''; }
  };
  if (action === 'profile') {
    const header = document.querySelector('.right-entry, .bili-header__bar, .bili-header, header');
    if (!header) return null;
    const favorite = [...header.querySelectorAll('a[href]')].find(link => {
      const caption = text(link) || link.getAttribute('title') || '';
      return visible(link) && /^(?:我的)?收藏(?:夹)?$/.test(caption) && canonicalFolder(link.href);
    });
    if (favorite) return canonicalFolder(favorite.href);
    const avatar = [...header.querySelectorAll('.header-avatar-wrap a[href], a.header-avatar-wrap[href], .header-entry-mini a[href]')]
      .find(link => {
        const url = new URL(link.href);
        return visible(link) && url.origin === space && /^\/\d+\/?$/.test(url.pathname);
      });
    return avatar ? new URL(avatar.href).origin + new URL(avatar.href).pathname.replace(/\/$/, '') + '/favlist' : null;
  }
  if (/^\/(?:login|captcha|error)(?:\/|$)/.test(current.pathname)) return { blocked: true };
  const item = value => {
    try {
      const url = new URL(value, location.href);
      if (url.origin !== www) return null;
      // B 站会按浏览器语言跳转到带语言前缀的地址，如 /zh-Hans/video/BV…，匹配前先去掉。
      const pathname = url.pathname.replace(/^\/[a-z]{2}(?:-[A-Za-z]{2,4})?(?=\/)/i, '');
      const direct = /^\/video\/(BV[a-z0-9]{10}|av\d+)(?:\/|$)/i.exec(pathname)?.[1];
      const playlist = /^\/(?:list|medialist\/play)\/ml\d+(?:\/|$)/i.test(pathname) && url.searchParams.get('bvid');
      const video = direct || (/^BV[a-z0-9]{10}$/i.test(playlist ?? '') ? playlist : null);
      if (video) {
        const id = video.slice(0, 2).toUpperCase() === 'BV' ? 'BV' + video.slice(2) : video.toLowerCase();
        return { id, url: www + '/video/' + id, video: true };
      }
      const article = /^\/read\/(cv\d+)(?:\/|$)/i.exec(pathname)?.[1]?.toLowerCase();
      if (article) return { id: article, url: www + '/read/' + article, video: false };
      const opus = /^\/opus\/(\d+)(?:\/|$)/.exec(pathname)?.[1];
      return opus ? { id: 'opus-' + opus, url: www + '/opus/' + opus, video: false } : null;
    } catch { return null; }
  };
  const folderPanels = '.fav-container, .favorite-list, .fav-list-container, .favlist-main, .favlist-content, .playlist-container';
  const folders = new Map();
  const folderChoices = [...document.querySelectorAll('.favlist-aside .fav-sortable-list .fav-sidebar-item')].filter(visible);
  const folderName = text(document.querySelector('.favlist-info-detail__title, .favlist-title, .fav-title, .favorite-title')) || '';
  const label = choice => choice.getAttribute('title') || text(choice.querySelector('.vui_sidebar-item-title, [class*="title"], [class*="name"]')) || text(choice);
  const selectedFolder = folderChoices.findIndex(choice => {
    const control = choice.querySelector('.vui_sidebar-item') || choice;
    return /(?:--|\s|^)(?:active|selected)(?:\s|$)/.test(control.className) ||
      control.getAttribute('aria-selected') === 'true' || (folderName && folderName === label(choice));
  });
  if (typeof action === 'string' && /^folder:\d+$/.test(action)) {
    const choice = folderChoices[Number(action.slice(7))];
    if (!owner || !choice) return false;
    (choice.querySelector('.vui_sidebar-item') || choice).click();
    return true;
  }
  if (owner) {
    for (const link of document.querySelectorAll('a[href*="/favlist"]')) {
      if (!visible(link)) continue;
      const url = canonicalFolder(link.href, owner);
      const name = link.getAttribute('title') || text(link);
      if (url && new URL(url).searchParams.has('fid') && name) folders.set(url, { url, name });
    }
    if (!folders.size) {
      for (const [index, choice] of folderChoices.entries()) {
        const name = label(choice);
        if (name) folders.set('folder:' + index, { action: 'folder:' + index, index, name });
      }
    }
  }
  const pager = [...document.querySelectorAll('.vui_pagenation, .vui-pagination, .be-pager, .bili-pagination, [class*="pagination"]')]
    .filter(visible).find(element => element.querySelector('button, a'));
  const next = pager && [...pager.querySelectorAll('button, a, [role="button"]')].find(button => {
    const label = text(button) || button.getAttribute('aria-label') || button.getAttribute('title') || '';
    return visible(button) && /^(?:下一页|后页|Next)$/i.test(label) &&
      !button.disabled && button.getAttribute('aria-disabled') !== 'true' &&
      !button.matches('.disabled, [class*="--disabled"]') && !button.closest('li.disabled, [aria-disabled="true"]');
  });
  if (action === 'next') {
    if (!owner || !next) return false;
    next.click();
    return true;
  }
  const list = new Map();
  const listRoot = [...document.querySelectorAll(folderPanels)].find(visible) ||
    document.querySelector('main, [role="main"], #app') || document;
  if (owner || /^\/(?:list|medialist\/play)\/ml\d+/.test(current.pathname)) {
    for (const link of listRoot.querySelectorAll('a[href*="/video/"], a[href*="/list/ml"], a[href*="/read/cv"], a[href*="/opus/"]')) {
      if (!visible(link) || link.closest('header, .bili-header, .bpx-player-container')) continue;
      const entry = item(link.href);
      if (!entry) continue;
      entry.title = (link.getAttribute('title') || text(link) || link.querySelector('img')?.alt || '').slice(0, 180);
      if (!list.has(entry.id) || (!list.get(entry.id).title && entry.title)) list.set(entry.id, entry);
    }
  }
  if (action === 'favorites') {
    const empty = /(?:暂无(?:收藏|内容|视频)|收藏夹是空的|还没有收藏|没有收藏内容)/.test(text(listRoot));
    const active = pager?.querySelector('[aria-current="page"], .active, [class*="--active"]');
    const folder = current.searchParams.get('fid') || (selectedFolder >= 0 ? 'folder-' + selectedFolder : 'default');
    return { favorites: Boolean(owner), ready: list.size > 0 || empty, folder, selectedFolder, name: folderName,
      page: [...list.keys()].join('|') || 'empty', pageNumber: text(active),
      links: [...list.values()], folders: [...folders.values()], next: Boolean(next) };
  }

  const entry = item(location.href);
  if (!entry) return { links: [...list.values()] };
  const meta = name => document.querySelector('meta[property="' + name + '"], meta[name="' + name + '"]')?.content?.trim() || '';
  const title = text(document.querySelector('h1.video-title, h1[data-title], .article-title, main h1')) ||
    meta('og:title') || document.title.replace(/(?:[_\s-]+哔哩哔哩.*|[_\s-]+bilibili.*)$/i, '').trim();
  const description = document.querySelector('.desc-info-text, .video-desc, .article-holder, .bili-rich-text, .rich-text');
  if (!title || title === '哔哩哔哩' || (entry.video && !document.querySelector('video, #bilibili-player, .video-title'))) return { links: [] };
  const author = text(document.querySelector('.up-info__right .up-name, .up-name, .up-detail .name, .author-name')) || meta('author');
  const imageUrl = value => {
    try {
      const url = new URL(value, location.href);
      return url.protocol === 'https:' && /(^|\.)(hdslb\.com|biliimg\.com)$/.test(url.hostname) ? url.href : '';
    } catch { return ''; }
  };
  const images = new Set();
  const cover = imageUrl(meta('og:image') || meta('thumbnailUrl'));
  if (cover) images.add(cover);
  if (!entry.video && description) {
    for (const image of description.querySelectorAll('img')) {
      const src = imageUrl(image.currentSrc || image.getAttribute('data-src') || image.getAttribute('src'));
      if (src) images.add(src);
    }
  }
  return { links: [...list.values()], detail: { ...entry, title, author, text: text(description) || meta('description'),
    images: [...images].slice(0, 20), videoUrl: '' } };
}

export function readPlayback(id) {
  const player = document.querySelector('#bilibili-player video, .bpx-player-video-wrap video, video');
  if (!player || player.mediaKeys || !location.pathname.includes('/video/' + id)) return null;
  const data = window.__playinfo__?.data ?? window.__playinfo__?.result;
  if (!data || data.is_preview || data.drm_tech_type) return null;
  const mediaUrl = value => {
    try {
      const url = new URL(value, location.href);
      return url.protocol === 'https:' && !url.username && !url.password &&
        (/(^|\.)(bilivideo\.com|bilivideo\.cn)$/.test(url.hostname) || url.hostname === 'upos-hz-mirrorakam.akamaized.net') ? url.href : '';
    } catch { return ''; }
  };
  const urlFor = stream => mediaUrl(stream?.baseUrl || stream?.base_url || stream?.url);
  if (Array.isArray(data.durl) && data.durl.length === 1) {
    const videoUrl = urlFor(data.durl[0]);
    return videoUrl ? { videoUrl } : null;
  }
  const videos = (data.dash?.video || []).filter(stream =>
    String(stream.codecs || '').startsWith('avc1') && Number(stream.id) <= 64 && urlFor(stream));
  videos.sort((a, b) => Number(b.id) - Number(a.id) || Number(a.bandwidth) - Number(b.bandwidth));
  const audios = (data.dash?.audio || []).filter(stream =>
    String(stream.mimeType || stream.mime_type || '').startsWith('audio/mp4') && urlFor(stream));
  audios.sort((a, b) => Number(b.bandwidth) - Number(a.bandwidth));
  const video = urlFor(videos[0]), audio = urlFor(audios[0]);
  return video && audio ? { tracks: { video, audio } } : null;
}

export async function readMedia(action, slot, value, limit) {
  if (location.origin !== 'https://www.bilibili.com' || !/^(?:\/[a-z]{2}(?:-[A-Za-z]{2,4})?)?\/video\//i.test(location.pathname)) return null;
  const transfers = globalThis.__collectionMasterMedia ??= new Map();
  if (action === 'open') {
    const allowed = candidate => {
      try {
        const url = new URL(candidate);
        return url.protocol === 'https:' && !url.username && !url.password &&
          (/(^|\.)(bilivideo\.com|bilivideo\.cn)$/.test(url.hostname) || url.hostname === 'upos-hz-mirrorakam.akamaized.net') ? url : null;
      } catch { return null; }
    };
    if (!allowed(value)) return false;
    // 主地址偶尔被 CDN 拒绝（Akamai 镜像会对部分轨道返回 403），依次改用页面播放信息里的备用地址。
    const data = window.__playinfo__?.data ?? window.__playinfo__?.result;
    const stream = [...(data?.dash?.video || []), ...(data?.dash?.audio || [])]
      .find(item => (item.baseUrl || item.base_url) === value);
    const candidates = [value, ...(stream?.backupUrl || stream?.backup_url || [])].map(allowed).filter(Boolean);
    let response = null;
    for (const url of candidates) {
      // B 站 CDN 拒绝不带 Range 的请求（403 或 567），Akamai 镜像还要求写明结束位置。按大小上限请求：
      // 文件不超过上限时返回 206 和完整的 Content-Range；超过时只返回一部分，下面的检查会拒绝。
      const attempt = await fetch(url, { credentials: 'omit', redirect: 'error', headers: { Range: 'bytes=0-' + (limit - 1) },
        signal: AbortSignal.timeout(100000) }).catch(() => null);
      if (attempt?.ok && attempt.body) { response = attempt; break; }
      await attempt?.body?.cancel();
    }
    if (!response) return false;
    const range = /^bytes 0-(\d+)\/(\d+)$/i.exec(response.headers.get('content-range') || '');
    if (Number(response.headers.get('content-length')) > limit ||
        (response.status === 206 && (!range || Number(range[1]) + 1 !== Number(range[2])))) {
      await response.body.cancel();
      return false;
    }
    transfers.set(slot, { reader: response.body.getReader(), size: 0, limit });
    return true;
  }
  const transfer = transfers.get(slot);
  if (!transfer) return null;
  if (action === 'close') {
    transfers.delete(slot);
    await transfer.reader.cancel().catch(() => {});
    return null;
  }
  let text = '', chunkSize = 0, done = false;
  while (chunkSize < 1024 * 1024) {
    const chunk = await transfer.reader.read();
    if (chunk.done) { done = true; transfers.delete(slot); break; }
    transfer.size += chunk.value.length;
    chunkSize += chunk.value.length;
    if (transfer.size > transfer.limit) {
      transfers.delete(slot);
      await transfer.reader.cancel();
      return null;
    }
    for (let i = 0; i < chunk.value.length; i += 16384)
      text += String.fromCharCode(...chunk.value.subarray(i, i + 16384));
  }
  return { data: btoa(text), done };
}
