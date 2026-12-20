import { articleReader } from './article.js';
import { transferMedia } from './capture.js';

const site = 'https://filehelper.weixin.qq.com';
const pageOrigins = [site, 'https://szfilehelper.weixin.qq.com', 'https://cmfilehelper.weixin.qq.com'];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// 在文件传输助手页面内下载：同源请求自动带上登录 Cookie。
async function pageTransfer(tabId, url, limit) {
  const slot = crypto.randomUUID();
  const call = async (action, value) => {
    const [answer] = await chrome.scripting.executeScript({
      target: { tabId }, world: 'MAIN', func: transferMedia, args: [action, slot, value ?? null, limit]
    });
    return answer?.result;
  };
  try {
    const opened = await call('open', url);
    if (!opened) return null;
    const chunks = [];
    let size = 0;
    for (;;) {
      const chunk = await call('next');
      if (!chunk) return null;
      const bytes = Uint8Array.from(atob(chunk.data), code => code.charCodeAt(0));
      size += bytes.length;
      if (size > limit) return null;
      chunks.push(bytes);
      if (chunk.done) break;
    }
    return size ? { blob: new Blob(chunks), type: opened.type } : null;
  } catch { return null; }
  finally { await call('close').catch(() => {}); }
}

// 页面内请求被跨域策略拦下时，由扩展直接下载（扩展对这些域名有主机权限）。
async function directTransfer(url, limit, publicVideo = false) {
  try {
    const response = await fetch(url, { credentials: publicVideo ? 'omit' : 'include', redirect: publicVideo ? 'error' : 'follow',
      signal: AbortSignal.timeout(300000) });
    const range = /^bytes 0-(\d+)\/(\d+)$/i.exec(response.headers.get('content-range') || '');
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit ||
        (publicVideo && response.status === 206 && (!range || +range[1] + 1 !== +range[2]))) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) { await reader.cancel(); return null; }
      chunks.push(value);
    }
    const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (publicVideo && range && size !== +range[2]) return null;
    return size ? { blob: new Blob(chunks), type } : null;
  } catch { return null; }
}

async function fetchFile({ url, kind, name, size, channels }) {
  const limit = (kind === 'video' ? 160 : 300) * 1024 * 1024;
  if (size > limit) throw new Error('超过 ' + limit / 1048576 + ' MB，未保存。');
  if (channels) {
    const media = channelMedia(url) && await directTransfer(url, limit, true);
    if (!media || !['video/mp4', 'application/octet-stream'].includes(media.type) ||
        await media.blob.slice(4, 8).text() !== 'ftyp')
      throw new Error('未能下载有效的 MP4 文件，视频可能已过期或超过 160 MB。');
    return new Blob([media.blob], { type: 'video/mp4' });
  }
  const tabs = await chrome.tabs.query({ url: pageOrigins.map(origin => origin + '/*') });
  const origin = new URL(url).origin;
  const tab = tabs.find(candidate => new URL(candidate.url).origin === origin) || tabs[0];
  const result = (tab && await pageTransfer(tab.id, url, limit)) || await directTransfer(url, limit);
  // 登录失效或文件过期时微信可能返回错误页，不能当作文件保存。
  const problem = !result || (size && result.blob.size < size) ||
    (!/\.(?:html?|json)$/i.test(name) && /^(?:text\/html|application\/json)$/.test(result.type));
  if (problem) throw new Error('下载失败或文件已过期，下次同步会重试。');
  if (kind !== 'video') return new Blob([result.blob], { type: 'application/octet-stream' });
  const header = new Uint8Array(await result.blob.slice(4, 8).arrayBuffer());
  if (String.fromCharCode(...header) !== 'ftyp') throw new Error('视频下载失败，下次同步会重试。');
  return new Blob([result.blob], { type: 'video/mp4' });
}

async function collect({ status, paused, page }) {
  const queueTab = await chrome.tabs.getCurrent();
  const { favoritesPage } = await chrome.storage.session.get('favoritesPage');
  const open = await chrome.tabs.query({ url: pageOrigins.map(origin => origin + '/*'), windowId: queueTab?.windowId });
  let tab = open.find(candidate => candidate.id === favoritesPage?.id) || open[0];
  const created = !tab;
  // 不刷新已打开的页面：网页版的消息只保存在页面内存里。
  if (created) tab = await chrome.tabs.create({ url: site + '/', active: false, windowId: queueTab?.windowId });
  status('正在读取文件传输助手…');
  let snapshot;
  for (let attempt = 0; attempt < 40 && !paused(); attempt++) {
    const current = await chrome.tabs.get(tab.id).catch(() => null);
    if (!current) throw new Error('文件传输助手标签页已关闭，请重新同步。');
    if (current.status === 'complete' && pageOrigins.includes(new URL(current.url).origin)) {
      snapshot = await page(tab.id).catch(() => null);
      if (snapshot?.ready && (snapshot.login || attempt >= 6)) break;
    }
    await delay(500);
  }
  const current = await chrome.tabs.get(tab.id);
  await chrome.storage.session.set({ favoritesPage: { id: tab.id, url: current.url } });
  if (paused()) return { entries: new Map(), complete: false };
  if (!snapshot?.ready) throw new Error('文件传输助手页面未能加载，请稍后重试。');
  if (!snapshot.login) {
    if (created) await chrome.tabs.update(tab.id, { active: true });
    throw new Error('请在「文件传输助手」标签页用手机微信扫码登录。登录后收到的消息才能同步，请保持该页面打开。');
  }
  return { entries: new Map(snapshot.links.map(entry => [entry.id, entry])), complete: true };
}

// 分享页的 img.video-player 是封面，即使地址包含 video 或 stodownload 也不能当成视频。
export function channelPage() {
  if (location.origin !== 'https://channels.weixin.qq.com' && location.origin !== 'https://weixin.qq.com') return null;
  const video = document.querySelector('.video-container video, video.video-player, video');
  return {
    src: video?.currentSrc || video?.src || video?.querySelector('source[src]')?.src ||
      document.querySelector('meta[property="og:video:secure_url"], meta[property="og:video:url"], meta[property="og:video"]')?.content,
    qr: Boolean(document.querySelector('.qr-modal-overlay .qr-code-image')),
    author: document.querySelector('.author-name')?.innerText?.trim(),
    description: document.querySelector('.feed-desc-wrap')?.innerText?.trim()
  };
}

function channelMedia(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      /(^|\.)video\.qq\.com$/.test(url.hostname);
  } catch { return false; }
}

async function expandChannel(note) {
  const tab = await chrome.tabs.create({ url: note.source, active: false });
  try {
    for (let attempt = 0; attempt < 30; attempt++) {
      const current = await chrome.tabs.get(tab.id);
      if (/^https:\/\/(?:channels\.)?weixin\.qq\.com\//.test(current.url)) {
        const [answer] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: channelPage })
          .catch(() => []);
        const page = answer?.result;
        if (channelMedia(page?.src)) {
          note.tags.push('视频号');
          return { ...note, author: page.author || '', text: page.description || '', video: true,
            file: { url: page.src, kind: 'video', channels: true, name: '视频号.mp4' } };
        }
        if (page?.qr) throw Object.assign(new Error('这个分享页要求扫码去微信观看，网页没有提供可下载的视频。'), { retry: false });
      }
      await delay(500);
    }
    throw new Error('未能从视频号分享页读取可保存的 MP4。');
  } finally {
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
}

const readLink = articleReader({ site: '微信' });
function expand(note) {
  if (note.kind !== 'link') return note;
  if (note.video && /^https:\/\/weixin\.qq\.com\/sph\//.test(note.source)) return expandChannel(note);
  return readLink(note);
}

export const platform = {
  name: '微信文件传输助手',
  site,
  pageOrigins,
  homePath: '/',
  profilePath: /^\/$/,
  label: '文件传输助手',
  world: 'MAIN',
  emptyMessage: '文件传输助手暂时没有所勾选类型的新消息。网页版只能读取登录后收到的消息。',
  text: {
    intro: '保存文件传输助手收到的内容，默认只保存链接。同步时会打开每篇文章，保存正文排版和图片。请保持该页面登录并打开。',
    sync: '同步消息',
    'favorites-link': '查看文件传输助手'
  },
  options: [
    { key: 'link', label: '链接', checked: true },
    { key: 'file', label: '文件' },
    { key: 'video', label: '视频' },
    { key: 'text', label: '文字' }
  ],
  collect,
  expand,
  fetchFile,
  imageReferrerPolicy: 'no-referrer'
};
