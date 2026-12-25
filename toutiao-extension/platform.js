import { articleReader } from './article.js';

const site = 'https://www.toutiao.com';

async function collect({ status, paused, delay, page, startupTab }) {
  const queueTab = await chrome.tabs.getCurrent();
  const { favoritesPage } = await chrome.storage.session.get('favoritesPage');
  let tab = startupTab || (favoritesPage ? await chrome.tabs.get(favoritesPage.id).catch(() => null) : null);
  if (!startupTab && !tab?.url?.startsWith(site + '/')) {
    const open = await chrome.tabs.query({ url: site + '/c/user/*', windowId: queueTab?.windowId });
    tab = open[0] || await chrome.tabs.create({ url: site + '/', active: false, windowId: queueTab?.windowId });
  }
  const entries = new Map();
  const wait = async (action, done, attempts) => {
    let result;
    for (let attempt = 0; attempt < attempts && !paused(); attempt++) {
      const current = await chrome.tabs.get(tab.id).catch(() => null);
      if (!current) throw new Error('今日头条标签页已关闭，请重新同步。');
      if (current.status === 'complete' && current.url.startsWith(site + '/')) {
        result = await page(tab.id, action).catch(() => null);
        if (result?.blocked) {
          if (!startupTab) await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
          throw new Error('今日头条要求安全验证，请在今日头条标签页完成后再同步。');
        }
        if (result && done(result)) return result;
      }
      await delay(600);
    }
    return result;
  };
  try {
    status('正在查找你的今日头条收藏…');
    let state = await wait({ type: 'state' }, value => value.favorite || value.login !== null, 30);
    if (paused()) return { entries, complete: false };
    if (!state?.favorite) {
      if (!state?.login) {
        if (!startupTab) await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
        throw new Error('请先在当前浏览器登录今日头条，再点同步。');
      }
      await chrome.tabs.update(tab.id, { url: state.profile });
      await delay(1500);
      state = await wait({ type: 'open-favorite' }, value => value.favorite, 30);
      if (paused()) return { entries, complete: false };
      if (!state?.favorite) {
        if (!startupTab) await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
        throw new Error('没有找到「收藏」标签。请在今日头条标签页打开自己主页的「收藏」后再同步。');
      }
    }
    await delay(1500);
    // 收藏列表随滚动加载，连续几次没有新条目即认为已读完。
    let quiet = 0, complete = false;
    for (let round = 0; round < 500 && !paused(); round++) {
      const list = await page(tab.id, { type: 'list' }).catch(() => null);
      if (list?.blocked) throw new Error('今日头条要求安全验证，请在今日头条标签页完成后再同步。');
      const before = entries.size;
      for (const link of list?.links ?? []) if (!entries.has(link.id) || entries.get(link.id).title.startsWith('今日头条')) entries.set(link.id, link);
      status('正在读取收藏 · 已找到 ' + entries.size + ' 条');
      if (list?.end) { complete = true; break; }
      quiet = entries.size > before ? 0 : quiet + 1;
      if (quiet >= 6) { complete = true; break; }
      await page(tab.id, { type: 'more' }).catch(() => {});
      await delay(1200);
    }
    return { entries, complete: complete && !paused() };
  } finally {
    const current = await chrome.tabs.get(tab.id).catch(() => null);
    if (current && !startupTab) await chrome.storage.session.set({ favoritesPage: { id: tab.id, url: current.url } });
  }
}

// 在视频页（MAIN world）里找可直接下载的 MP4 地址：先看播放器的 <video>，再看页面内嵌的播放数据。必须自包含。
function readVideoPage() {
  const decode = value => {
    const textValue = String(value ?? '');
    if (/^https?:\/\//.test(textValue)) return textValue;
    if (/^\/\//.test(textValue)) return 'https:' + textValue;
    try { const plain = atob(textValue); return /^https?:\/\//.test(plain) ? plain : ''; } catch { return ''; }
  };
  const title = (document.querySelector('h1')?.textContent || document.title || '').replace(/\s+/g, ' ').trim()
    .replace(/\s*[-_]\s*今日头条$/, '');
  if (/^\/(?:auth|login)/.test(location.pathname) || document.querySelector('#captcha_container, .captcha_verify_container'))
    return { retry: true };
  const candidates = [];
  const walk = (value, depth = 0) => {
    if (!value || typeof value !== 'object' || depth > 40) return;
    if (Array.isArray(value)) { value.forEach(item => walk(item, depth + 1)); return; }
    const url = decode(value.main_url ?? value.mainUrl ?? value.main_play_url ?? value.play_url);
    if (url && !/\.m3u8(?:\?|$)/.test(url) && !/audio/i.test(String(value.media_type ?? value.mediaType ?? '')))
      candidates.push({ url, size: Number(value.vheight ?? value.vHeight ?? value.height ?? 0) * 10000 + Number(value.bitrate ?? value.real_bitrate ?? 0) / 1000 });
    for (const item of Object.values(value)) if (item && typeof item === 'object') walk(item, depth + 1);
  };
  for (const script of document.querySelectorAll('script#RENDER_DATA, script[type="application/json"]')) {
    let raw = script.textContent ?? '';
    try { raw = decodeURIComponent(raw); } catch { }
    try { walk(JSON.parse(raw)); } catch { }
  }
  for (const key of ['_SSR_HYDRATED_DATA', '__INITIAL_STATE__', 'SSR_RENDER_DATA']) try { walk(window[key]); } catch { }
  candidates.sort((a, b) => b.size - a.size);
  const player = [...document.querySelectorAll('video')].map(video => video.currentSrc || video.src).find(src => /^https?:\/\//.test(src));
  const poster = document.querySelector('video')?.poster || document.querySelector('meta[property="og:image"]')?.content || '';
  return { title, videoUrl: candidates[0]?.url || player || '', poster: /^https?:\/\//.test(poster) ? poster : '' };
}

async function expandVideo(note) {
  const tab = await chrome.tabs.create({ url: note.source, active: false });
  let found = null;
  try {
    for (let attempt = 0; attempt < 40; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 500));
      const current = await chrome.tabs.get(tab.id).catch(() => null);
      if (!current) break;
      if (current.status !== 'complete' && attempt < 30) continue;
      try {
        const [answer] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: readVideoPage });
        found = answer?.result ?? found;
      } catch { /* 页面还在跳转 */ }
      if (found?.retry || found?.videoUrl) break;
    }
  } finally {
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
  await new Promise(resolve => setTimeout(resolve, 1500 + Math.random() * 1500));
  if (found?.retry) {
    const error = new Error('今日头条要求登录或安全验证，已停止本次同步。请在当前浏览器打开今日头条完成后再同步。');
    error.stop = true;
    throw error;
  }
  // 找不到下载地址时仍按原样保存链接。
  if (!found?.videoUrl) return note;
  return { ...note, title: /^今日头条视频$/.test(note.title) && found.title ? found.title.slice(0, 180) : note.title,
    videoUrl: found.videoUrl, images: found.poster && !note.images?.length ? [found.poster] : note.images ?? [] };
}

const read = articleReader({ site: '今日头条', pause: 1500, stopOnVerify: true,
  normalize: ({ title, author }, note) => ({
    title: /^今日头条(?:文章|微头条)$/.test(note.title) ? title.replace(/\s*[-_]\s*今日头条$/, '') : note.title, author: note.author || author
  }) });

export const platform = {
  name: '今日头条',
  site,
  pageOrigins: [site],
  homePath: '/',
  profilePath: /^\/c\/user\//,
  label: '我的收藏',
  emptyMessage: '今日头条收藏里暂时没有可归档的内容。',
  text: { intro: '读取你的今日头条收藏，把文章和微头条的正文排版和图片写入笔记库，视频下载为本地 MP4（下载不到时保留链接）。' },
  collect,
  expand: note => note.video ? expandVideo(note) : read(note),
  imageReferrerPolicy: 'no-referrer',
  followMediaRedirects: true
};
