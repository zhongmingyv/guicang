import { platform } from './platform.js';
const inspectPage = platform.api ? null : (await import('./capture.js')).inspectPage;

const base = 'http://127.0.0.1:17483';
const { name, site, homePath, profilePath, label } = platform;
const pageOrigins = platform.pageOrigins ?? [site];
function websitePage(value) {
  try { return pageOrigins.includes(new URL(value).origin); }
  catch { return false; }
}

function profilePage(value) {
  return websitePage(value) && profilePath.test(new URL(value).pathname);
}

document.title = '归仓 · ' + name;
document.getElementById('heading').textContent = document.title;
for (const [id, value] of Object.entries(platform.text ?? {})) {
  const element = document.getElementById(id);
  if (element) element.textContent = value;
}
const siteLink = document.getElementById('site-link');
siteLink.href = site + homePath;
siteLink.textContent = '打开' + name + ' ↗';
document.getElementById('site-label').textContent = name + '标签页';
const elements = Object.fromEntries(['sync', 'scan', 'all', 'start', 'stop', 'status', 'items', 'source', 'connection', 'schedule', 'schedule-status', 'favorites-link']
  .map(id => [id, document.getElementById(id)]));
const launch = new URL(location.href);
const startupToken = launch.searchParams.get('startup');
const initialTab = launch.searchParams.get('tab');
const syncOnOpen = launch.searchParams.get('sync') === '1';
if (syncOnOpen) {
  launch.searchParams.delete('sync');
  history.replaceState(null, '', launch.href);
}
const rows = new Map();
// 平台可提供保存内容的勾选项，选择记在扩展本地存储中。
const chosenKinds = new Set();
if (platform.options) {
  const { saveKinds } = await chrome.storage.local.get('saveKinds');
  const box = document.getElementById('options');
  for (const { key, label, checked } of platform.options) {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = saveKinds?.[key] ?? checked === true;
    if (input.checked) chosenKinds.add(key);
    input.addEventListener('change', () => {
      if (input.checked) chosenKinds.add(key);
      else chosenKinds.delete(key);
      chrome.storage.local.set({ saveKinds: Object.fromEntries(platform.options.map(option => [option.key, chosenKinds.has(option.key)])) })
        .catch(error => status('未能保存勾选。' + error.message));
    });
    const wrapper = document.createElement('label');
    wrapper.append(input, label);
    box.append(wrapper);
  }
  box.hidden = false;
}
const wanted = entry => !platform.options || chosenKinds.has(entry.kind);
const types = new Map([
  ['image/jpeg', 25], ['image/png', 25], ['image/webp', 25], ['image/gif', 25],
  ['image/avif', 25], ['image/bmp', 25], ['video/mp4', 160], ['video/webm', 160]
]);
const playback = new Map();
if (platform.playbackHosts) {
  chrome.webRequest.onHeadersReceived.addListener(request => {
    const candidates = playback.get(request.tabId);
    if (!candidates || (request.statusCode !== 200 && request.statusCode !== 206)) return;
    if (request.initiator && request.initiator !== site) return;
    const contentType = request.responseHeaders?.find(header => header.name.toLowerCase() === 'content-type')?.value;
    if (contentType?.split(';')[0].trim().toLowerCase() !== 'video/mp4') return;
    const url = new URL(request.url);
    candidates.set(url.origin + url.pathname, url.href);
  }, { urls: platform.playbackHosts }, ['responseHeaders']);
}
let working = false;
let scanning = false;
let pause = false;

function status(message) { elements.status.textContent = message; }
if (platform.api) platform.api.setup(elements, status);
else status('在当前浏览器登录' + name + '后即可同步。');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function controls() {
  const busy = working || scanning;
  platform.api?.busy(busy);
  elements.sync.disabled = busy;
  elements.scan.disabled = busy;
  elements.source.disabled = busy;
  elements.all.disabled = busy || ![...rows.values()].some(row => !row.done);
  elements.start.disabled = busy || ![...rows.values()].some(row => !row.done && row.check.checked);
  elements.stop.hidden = !working;
  elements.stop.disabled = pause;
}

async function availableTabs() {
  if (platform.api) return;
  const tabs = await chrome.tabs.query({ url: pageOrigins.map(origin => origin + '/*'), currentWindow: true });
  const previous = elements.source.value || initialTab;
  elements.source.replaceChildren();
  if (!tabs.length) {
    elements.source.add(new Option('请先打开' + name + '收藏页', ''));
    return;
  }
  tabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  for (const tab of tabs) elements.source.add(new Option(tab.title || tab.url, String(tab.id)));
  if (tabs.some(tab => String(tab.id) === previous)) elements.source.value = previous;
}

async function page(tabId, action, early = false) {
  const [response] = await chrome.scripting.executeScript({
    ...(early ? { injectImmediately: true } : {}),
    target: { tabId }, world: platform.world ?? 'ISOLATED', func: inspectPage, args: [action ?? null]
  });
  return response?.result;
}

function add(note) {
  if (rows.has(note.id)) {
    const row = rows.get(note.id);
    if (row.done) return row;
    row.note = note;
    row.label.textContent = note.title || name + '笔记 ' + note.id;
    return row;
  }
  const item = document.createElement('li');
  const label = document.createElement('label');
  const check = document.createElement('input');
  check.type = 'checkbox';
  check.checked = true;
  check.disabled = working;
  const title = document.createElement('span');
  title.textContent = note.title || name + '笔记 ' + note.id;
  const result = document.createElement('small');
  result.textContent = '待归档';
  label.append(check, title);
  item.append(label, result);
  elements.items.append(item);
  const row = { note, label: title, check, result, done: false };
  rows.set(note.id, row);
  check.addEventListener('change', controls);
  return row;
}

async function scan() {
  if (working || scanning) return;
  scanning = true;
  controls();
  try {
    if (platform.api) {
      rows.clear();
      elements.items.replaceChildren();
      const { entries } = await platform.collect({ status, paused: () => false, delay });
      for (const note of entries.values()) add(note);
      status(entries.size ? '已读取 ' + entries.size + ' 篇。勾选后点「归档选中」。' : platform.emptyMessage);
      return;
    }
    await availableTabs();
    if (!elements.source.value) throw new Error('请先登录' + name + '并打开「' + label + '」，或打开一篇笔记。');
    const data = await page(Number(elements.source.value));
    const entries = (data?.detail ? [data.detail] : data?.links || []).filter(wanted);
    for (const entry of entries) add(entry);
    status(entries.length ? '本次读取 ' + entries.length + ' 条。滚动收藏页后可继续读取，队列会合并重复条目。'
      : '当前页面未找到笔记。请切到收藏页，等待条目加载后重试。');
  } catch (error) { status(error.message); }
  finally { scanning = false; controls(); }
}

async function bridge(path, method, payload, fileName) {
  const timeout = path.endsWith('/mux') ? 130000 : method === 'PUT' ? 90000
    : path === '/archive/catalog' || path === '/archive/start' || path === '/clip/start' ? 45000 : 12000;
  const options = { method, signal: AbortSignal.timeout(timeout), credentials: 'omit' };
  if (payload instanceof Blob) {
    options.body = payload;
    options.headers = { 'Content-Type': payload.type };
    if (fileName) options.headers['X-File-Name'] = encodeURIComponent(fileName);
  } else if (payload !== undefined) {
    options.body = JSON.stringify(payload);
    options.headers = { 'Content-Type': 'application/json' };
  }
  let response;
  try { response = await fetch(base + path, options); }
  catch { throw new Error('无法连接桌面归档服务。请从归仓打开此平台。'); }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '本地归档失败。');
  return result;
}

async function checkVault() {
  try {
    const { vault } = await bridge('/check', 'POST');
    elements.connection.textContent = '笔记库 · ' + vault;
  } catch (error) {
    elements.connection.textContent = error.message;
    throw error;
  }
}

async function inspectSite(tabId, action) {
  const tab = await chrome.tabs.get(tabId);
  if (tab.status !== 'complete' || !websitePage(tab.url)) return null;
  try { return await page(tabId, action); }
  catch { return null; }
}

async function keptFavoritesTab() {
  const { favoritesPage } = await chrome.storage.session.get('favoritesPage');
  if (!favoritesPage) return null;
  const tab = await chrome.tabs.get(favoritesPage.id).catch(() => null);
  return tab?.url === favoritesPage.url || tab?.pendingUrl === favoritesPage.url ? tab : null;
}

async function collectPaged(tabId, profile, entries) {
  const folders = new Map([[profile, { url: profile, name: '' }]]);
  const visited = new Set();
  let pages = 0;
  for (const folder of folders.values()) {
    if (pause) return false;
    if (folder.action) {
      if (!await inspectSite(tabId, folder.action)) return false;
      await delay(600);
    } else if ((await chrome.tabs.get(tabId)).url !== folder.url) {
      await chrome.tabs.update(tabId, { url: folder.url });
      await delay(550);
    }
    let previous;
    for (;;) {
      if (pause || pages >= 240) return false;
      let snapshot;
      for (let attempt = 0; attempt < 18 && !pause; attempt++) {
        snapshot = await inspectSite(tabId, 'favorites');
        if (snapshot?.blocked) throw new Error('当前收藏夹无法打开，请确认 B 站登录状态。');
        if (snapshot?.favorites && snapshot.ready && snapshot.page !== previous &&
            (!folder.action || snapshot.selectedFolder === folder.index)) break;
        await delay(550);
      }
      if (pause || !snapshot?.ready || snapshot.page === previous || (folder.action && snapshot.selectedFolder !== folder.index)) {
        if (!entries.size && !pause) throw new Error('未读取到收藏列表，请确认已登录 B 站。');
        return false;
      }
      for (const child of snapshot.folders || []) {
        const safeAction = /^folder:\d+$/.test(child.action ?? '') && Number.isInteger(child.index);
        const key = child.action ?? child.url;
        if ((safeAction || profilePage(child.url)) && !folders.has(key) && folders.size < 100 &&
            (!safeAction || child.index !== snapshot.selectedFolder))
          folders.set(key, child);
      }
      const visit = snapshot.folder + ':' + snapshot.page;
      if (!visited.has(visit)) {
        visited.add(visit);
        pages++;
        for (const item of snapshot.links) {
          const tags = new Set(entries.get(item.id)?.tags);
          const name = (snapshot.name || folder.name).replace(/\s+/g, '_').replace(/[^\p{L}\p{N}_-]/gu, '').slice(0, 36);
          if (name) tags.add('B站收藏/' + name);
          entries.set(item.id, { ...item, tags: [...tags] });
        }
      }
      status('正在读取收藏夹 · 已找到 ' + entries.size + ' 条');
      if (!snapshot.next) break;
      previous = snapshot.page;
      if (!await inspectSite(tabId, 'next')) return false;
      await delay(600);
    }
  }
  return true;
}

async function collectFavorites(startupTab) {
  const queueTab = await chrome.tabs.getCurrent();
  const homepage = site + homePath;
  const previous = !startupTab && await keptFavoritesTab();
  const tab = startupTab || previous || await chrome.tabs.create({ url: homepage, active: false, windowId: queueTab?.windowId });
  const entries = new Map();
  try {
    if (previous) {
      await chrome.tabs.reload(tab.id);
      await delay(550);
    } else if (!startupTab) {
      await chrome.storage.session.set({ favoritesPage: { id: tab.id, url: homepage } });
    }
    let profile;
    status('正在查找你的' + name + '收藏…');
    for (let attempt = 0; attempt < 35 && !pause; attempt++) {
      profile = await inspectSite(tab.id, 'profile');
      if (typeof profile === 'string' && profilePage(profile)) break;
      profile = null;
      await delay(500);
    }
    if (pause) return { entries, complete: false };
    if (!profile) throw new Error('未找到「' + label + '」入口。请先在当前浏览器登录' + name + '，再点同步。');
    const current = await chrome.tabs.get(tab.id);
    if (current.url !== profile) await chrome.tabs.update(tab.id, { url: profile });
    if (!startupTab) await chrome.storage.session.set({ favoritesPage: { id: tab.id, url: profile } });
    if (platform.paged) {
      const complete = await collectPaged(tab.id, profile, entries);
      if ((await chrome.tabs.get(tab.id)).url !== profile) await chrome.tabs.update(tab.id, { url: profile });
      return { entries, complete };
    }
    let stagnant = 0;
    let collecting = false;
    const limit = 240;
    for (let attempt = 0; attempt < limit && !pause; attempt++) {
      const snapshot = await inspectSite(tab.id, 'favorites');
      if (snapshot?.blocked) throw new Error(name + '暂时无法打开收藏页，请在浏览器中确认账号状态后重试。');
      if (!snapshot?.favorites) {
        if (attempt >= 30) throw new Error('未能打开「' + label + '」，请确认当前浏览器已登录' + name + '。');
        await delay(550);
        continue;
      }
      if (!collecting) {
        await inspectSite(tab.id, 'top');
        collecting = true;
      }
      const count = entries.size;
      for (const entry of snapshot.links) entries.set(entry.id, entry);
      status('正在读取收藏 · 已找到 ' + entries.size + ' 条');
      const position = await inspectSite(tab.id, 'scroll');
      stagnant = entries.size === count && position?.bottom ? stagnant + 1 : 0;
      if (snapshot.finished || stagnant >= (entries.size ? 5 : 12)) return { entries, complete: true };
      await delay(700);
    }
    return { entries, complete: false };
  } finally {
    await inspectSite(tab.id, 'top').catch(() => {});
    await updateFavoritesLink().catch(() => {});
  }
}

async function detailFor(note) {
  let tab, found, foundAt, triedPlayback = false, retain = false;
  let current, snapshot;
  function finish(detail) {
    if (platform.readMedia && (detail.videoUrl || detail.tracks)) {
      retain = true;
      detail.mediaTab = tab.id;
    }
    return detail;
  }
  try {
    tab = await chrome.tabs.create({ url: 'about:blank', active: false });
    if (platform.playbackHosts) playback.set(tab.id, new Map());
    await chrome.tabs.update(tab.id, { url: note.url });
    const attempts = platform.detailAttempts ?? (platform.playbackHosts ? 36 : 24);
    for (let attempt = 0; attempt < attempts; attempt++) {
      current = await chrome.tabs.get(tab.id);
      const early = current.status !== 'complete';
      if ((!early || platform.readWhileLoading) && websitePage(current.url)) {
        try { snapshot = await page(tab.id, null, early); } catch { snapshot = null; }
        if (snapshot?.blocked) {
          if (platform.detailError) throw platform.detailError(current, snapshot, note);
          break;
        }
        const result = snapshot?.detail;
        // ClawBot 转来的短链接（如 v.douyin.com、b23.tv）打开前不知道编号，接受跳转后页面上的那一篇。
        if (result?.id && (note.id === undefined || result.id === note.id)) {
          if (platform.readPlayback && result.video && !result.videoUrl) {
            try {
              const [response] = await chrome.scripting.executeScript({
                target: { tabId: tab.id }, world: 'MAIN', func: platform.readPlayback, args: [result.id]
              });
              Object.assign(result, response?.result);
            } catch { /* the player may still be starting */ }
          }
          if (platform.playbackHosts && result.video && !result.videoUrl) {
            if (!triedPlayback) triedPlayback = Boolean(await page(tab.id, 'playback').catch(() => false));
            const sources = playback.get(tab.id);
            if (triedPlayback && sources?.size === 1) result.videoUrl = sources.values().next().value;
          }
          found = result;
          foundAt ??= attempt;
          if (attempt - foundAt >= (result.video && !result.videoUrl ? (platform.playbackHosts ? 15 : 8) : 2) ||
              (result.videoUrl || result.tracks || (result.text && !result.video && result.images.length > 1)))
            return finish(result);
        }
      }
      await delay(500);
    }
    if (found) return finish(found);
    if (platform.detailError) throw platform.detailError(current, snapshot, note);
    throw new Error('未能读取原文。请确认当前浏览器已登录' + name + '，并且此笔记仍可打开。');
  } finally {
    if (tab) {
      playback.delete(tab.id);
      if (!retain) await chrome.tabs.remove(tab.id).catch(() => {});
    }
  }
}

async function attachment(url, prefix) {
  try {
    // 视频 CDN 常用跳转分发，平台可声明 followMediaRedirects；视频下载时间放宽到 5 分钟。
    const response = await fetch(url, { credentials: 'omit', redirect: prefix === 'video/' && platform.followMediaRedirects ? 'follow' : 'error',
      signal: AbortSignal.timeout(prefix === 'video/' ? 300000 : 45000),
      ...(platform.imageReferrerPolicy ? { referrerPolicy: platform.imageReferrerPolicy } : {}) });
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    const max = (types.get(type) || 0) * 1024 * 1024;
    const range = /^bytes 0-(\d+)\/(\d+)$/i.exec(response.headers.get('content-range') || '');
    if (!response.ok || !response.body || !type?.startsWith(prefix) || !max ||
        Number(response.headers.get('content-length')) > max ||
        (response.status === 206 && (!range || Number(range[1]) + 1 !== Number(range[2])))) {
      await response.body?.cancel();
      return null;
    }
    const chunks = [];
    const reader = response.body.getReader();
    let size = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) { await reader.cancel(); return null; }
      chunks.push(value);
    }
    if (!size) return null;
    return new Blob(chunks, { type });
  } catch { return null; }
}

async function playbackAttachment(tabId, slot, url, mime) {
  const limit = (mime === 'audio/mp4' ? 40 : 150) * 1024 * 1024;
  const chunks = [];
  let size = 0;
  const transfer = async (action, args = []) => {
    const [answer] = await chrome.scripting.executeScript({
      target: { tabId }, world: 'MAIN', func: platform.readMedia, args: [action, slot, ...args]
    });
    return answer?.result;
  };
  try {
    if (!await transfer('open', [url, limit])) return null;
    for (;;) {
      const chunk = await transfer('next');
      if (!chunk) return null;
      const bytes = Uint8Array.from(atob(chunk.data), code => code.charCodeAt(0));
      size += bytes.length;
      if (size > limit) return null;
      chunks.push(bytes);
      if (chunk.done) break;
    }
    if (!size) return null;
    const file = new Blob(chunks, { type: mime });
    const header = new Uint8Array(await file.slice(4, 8).arrayBuffer());
    return String.fromCharCode(...header) === 'ftyp' ? file : null;
  } catch { return null; }
  finally { await transfer('close').catch(() => {}); }
}

// clip：ClawBot 转来的单个链接，写回 ClawBot 那篇笔记（/clip/start），不进本平台的收藏目录。
async function save(row, vault, clip) {
  row.result.textContent = '读取原文…';
  let detail = row.note.images && ((!platform.playbackHosts && !platform.readPlayback) || !row.note.video || row.note.videoUrl)
    ? row.note : await detailFor(row.note);
  if (platform.expand) detail = await platform.expand(detail);
  // 文章阅读器可能只返回原链接。保留已保存的消息，不能把它当成抓到了全文。
  if (clip?.mode === 'article' && !detail.markdown?.trim() && !detail.videoUrl && !detail.images?.length)
    throw new Error('网页没有返回可保存的正文或媒体。');
  let jobPath;
  try {
    row.label.textContent = detail.title;
    const fields = {
      id: detail.id, title: detail.title, text: detail.text, author: detail.author, video: detail.video,
      expectedImages: detail.images.length, tags: row.note.tags, folder: detail.folder ?? row.note.folder,
      source: detail.source || (detail.url ? new URL(detail.url).origin + new URL(detail.url).pathname : '')
    };
    const job = clip ? await bridge('/clip/start', 'POST', { ...fields, token: clip.token })
      : await bridge('/archive/start', 'POST', { ...fields, vault });
    if (job.duplicate) return null;
    jobPath = '/archive/' + job.token;
    if (detail.file) {
      row.result.textContent = '下载附件…';
      const blob = await platform.fetchFile(detail.file);
      await bridge(jobPath + '/media', 'PUT', blob, detail.file.name);
    }
    const embeds = [];
    for (const [index, url] of detail.images.entries()) {
      row.result.textContent = '保存图片 ' + (index + 1) + ' / ' + detail.images.length + '…';
      const blob = await attachment(url, 'image/');
      if (blob) embeds[index] = (await bridge(jobPath + '/media', 'PUT', blob)).link;
    }
    // 排好版的正文中，图片以 <<cm-image:N>> 占位：保存成功的换成本地附件，失败的保留原图链接。
    // 笔记里的附件文件以 <<cm-file:N>> 占位：下载成功换成本地链接，失败时写明文件名。
    const fileLinks = [];
    for (const [index, file] of (detail.files ?? []).entries()) {
      row.result.textContent = '保存附件 ' + (index + 1) + ' / ' + detail.files.length + '…';
      try {
        const blob = await platform.fetchFile(file);
        if (blob) fileLinks[index] = (await bridge(jobPath + '/media', 'PUT', blob, file.name)).link;
      } catch { /* 保留文件名提示 */ }
    }
    const withFiles = detail.markdown?.replace(/<<cm-file:(\d+)>>/g, (_, index) => fileLinks[index] ||
      '（附件：' + String(detail.files?.[index]?.name ?? '未命名').replace(/[\[\]\\]/g, ' ') + '，未能下载）');
    const body = withFiles?.replace(/<<cm-image:(\d+)>>/g, (_, index) => embeds[index] ? embeds[index]
      : detail.images[index] ? '![](' + detail.images[index].replace(/[()\s<>]/g, encodeURIComponent) + ')' : '');
    if (detail.videoUrl) {
      row.result.textContent = '保存视频…';
      const blob = detail.mediaTab
        ? await playbackAttachment(detail.mediaTab, 'video', detail.videoUrl, 'video/mp4')
        : await attachment(detail.videoUrl, 'video/');
      if (blob) await bridge(jobPath + '/media', 'PUT', blob);
    }
    if (detail.tracks) {
      row.result.textContent = '下载并合并音视频…';
      try {
        const [video, audio] = await Promise.all([
          playbackAttachment(detail.mediaTab, 'video', detail.tracks.video, 'video/mp4'),
          playbackAttachment(detail.mediaTab, 'audio', detail.tracks.audio, 'audio/mp4')
        ]);
        if (video && audio) {
          await bridge(jobPath + '/video-track', 'PUT', video);
          await bridge(jobPath + '/audio-track', 'PUT', audio);
          await bridge(jobPath + '/mux', 'POST');
        }
      } catch { /* preserve the note and cover when media cannot be saved */ }
    }
    const result = await bridge(jobPath + '/finish', 'POST', body ? { body } : undefined);
    if (result.duplicate) return null;
    let summary = '已写入';
    if (detail.images.length) summary += ' · 图片 ' + result.images + '/' + detail.images.length;
    if (detail.video) summary += result.video ? ' · 视频已保存' : ' · 视频仅保留链接';
    return summary;
  } catch (error) {
    if (jobPath) await bridge(jobPath + '/finish', 'DELETE').catch(() => {});
    throw error;
  } finally {
    if (detail.mediaTab) await chrome.tabs.remove(detail.mediaTab).catch(() => {});
  }
}

async function run(automatic, startup = false) {
  if (working || scanning) return;
  if (automatic && platform.options && !chosenKinds.size) { status('请至少勾选一种要保存的内容。'); return; }
  working = true;
  pause = false;
  for (const row of rows.values()) row.check.disabled = true;
  controls();
  let saved = 0, skipped = 0, failed = 0, complete = true, stopped = '';
  let startupTab, userOpened = false;
  const onActivated = info => { if (info.tabId === startupTab?.id) userOpened = true; };
  try {
    const { vault, ids } = await bridge('/archive/catalog', 'POST');
    elements.connection.textContent = '笔记库 · ' + vault;
    const existing = new Set(ids);
    if (automatic) {
      rows.clear();
      elements.items.replaceChildren();
      if (startup) {
        // 从平台自己的主页确认登录身份，不复用用户停留的其他人主页或手动收藏页。
        const current = await chrome.tabs.getCurrent();
        startupTab = await chrome.tabs.create({ url: site + homePath, active: false, windowId: current?.windowId });
        chrome.tabs.onActivated?.addListener(onActivated);
      }
      const favorites = platform.collect
        ? await platform.collect({ status, paused: () => pause, delay, page, startupTab }).finally(() => updateFavoritesLink().catch(() => {}))
        : await collectFavorites(startupTab);
      complete = favorites.complete;
      for (const entry of favorites.entries.values()) if (wanted(entry)) add(entry);
      if (!rows.size && !pause) {
        status(complete ? platform.emptyMessage ?? '收藏页暂时没有可归档的笔记。' : '本次没有读到收藏，请稍后重试。');
        return { saved, completed: complete };
      }
    }
    const chosen = [...rows.values()].filter(row => !row.done && row.check.checked);
    const queue = chosen.filter(row => {
      if (!existing.has(row.note.id)) return true;
      row.result.textContent = '已归档 · 已跳过';
      row.result.className = 'success';
      row.done = true;
      row.check.checked = false;
      skipped++;
      return false;
    });
    for (const [index, row] of queue.entries()) {
      if (pause) break;
      status('归档 ' + (index + 1) + ' / ' + queue.length);
      try {
        const result = await save(row, vault);
        row.result.textContent = result || '已归档 · 已跳过';
        row.result.className = 'success';
        row.done = true;
        row.check.checked = false;
        if (result) saved++;
        else skipped++;
      } catch (error) {
        row.result.textContent = error.message;
        row.result.className = 'error';
        failed++;
        if (error.stop) { stopped = error.message; break; }
      }
    }
    const result = '新增 ' + saved + ' 条，跳过已归档 ' + skipped + ' 条，失败 ' + failed + ' 条。';
    status((stopped ? stopped : pause ? '已暂停。' : complete ? '同步完成。' : '已处理本次读到的收藏。') + result);
    return { saved, completed: !pause && complete && !failed };
  } catch (error) {
    status(error.message);
    return { saved, skipped: /登录|验证|账号状态/.test(error.message) };
  }
  finally {
    if (startupTab) {
      const tab = await chrome.tabs.get(startupTab.id).catch(() => null);
      chrome.tabs.onActivated?.removeListener(onActivated);
      if (tab && !userOpened && !tab.active && !tab.pinned && tab.windowId === startupTab.windowId)
        await chrome.tabs.remove(startupTab.id).catch(() => {});
    }
    for (const row of rows.values()) row.check.disabled = row.done;
    working = false;
    pause = false;
    controls();
  }
}

elements.scan.addEventListener('click', scan);
function start(automatic) {
  return navigator.locks.request('xhs-archive', { ifAvailable: true }, lock => {
    if (!lock) { status('另一个归档页正在同步，请到该页面查看进度。'); return; }
    return run(automatic);
  });
}
elements.sync.addEventListener('click', () => start(true));
elements.all.addEventListener('click', () => {
  const pending = [...rows.values()].filter(row => !row.done);
  const select = pending.some(row => !row.check.checked);
  for (const row of pending) row.check.checked = select;
  controls();
});
elements.start.addEventListener('click', () => start(false));
elements.stop.addEventListener('click', () => { pause = true; elements.stop.disabled = true; status('正在暂停…'); });
async function refresh() {
  if (working || elements.scan.disabled) return;
  await availableTabs().catch(error => status(error.message));
  await checkVault().catch(() => {});
}
window.addEventListener('focus', refresh);

async function updateFavoritesLink() {
  elements['favorites-link'].disabled = !await keptFavoritesTab();
}

async function showSchedule() {
  const { enabled, waiting, startedAt, nextAt, last, token } = await bridge('/schedule/status', 'POST');
  elements.schedule.checked = enabled;
  const time = value => new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' }).format(value);
  let next = '浏览器和归仓运行时检查。';
  if (enabled && Number.isFinite(nextAt)) {
    next = nextAt > Date.now() ? '下次检查约 ' + time(nextAt) + '。' : '定时检查已到点。';
    if (waiting) next = '等待归档页开始检查。' + next;
    if (startedAt) next = '正在检查 · ' + Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) + ' 秒。' + next;
  }
  elements['schedule-status'].textContent = next +
    (last ? ' 上次 ' + time(last.time) + ' · ' + last.result : '');
  if (enabled && token) scheduledSync(token).catch(console.error);
}

let changingSchedule = false;
async function setSchedule() {
  changingSchedule = true;
  elements.schedule.disabled = true;
  try {
    await bridge('/schedule/change', 'POST', { enabled: elements.schedule.checked });
    await showSchedule();
  } catch (error) {
    elements['schedule-status'].textContent = error.message;
  } finally {
    changingSchedule = false;
    elements.schedule.disabled = false;
  }
}

let scheduledToken;
async function scheduledSync(token, startup = false) {
  if (working || scanning || scheduledToken === token) return;
  scheduledToken = token;
  try {
    await navigator.locks.request('xhs-archive', { ifAvailable: true }, async lock => {
      if (!lock && !startup) return;
      const { accepted } = await bridge('/schedule/claim', 'POST', { token, startup });
      if (!accepted) return;
      if (!lock) status('已有归档任务，跳过本次启动采集。');
      const stats = lock ? await run(true, startup) : { skipped: true };
      await bridge('/schedule/result', 'POST', { token, result: elements.status.textContent, stats });
    });
  } finally { scheduledToken = undefined; }
}

controls();
refresh();
elements.schedule.addEventListener('change', setSchedule);
elements['favorites-link'].addEventListener('click', async () => {
  const tab = await keptFavoritesTab();
  if (tab) await chrome.tabs.update(tab.id, { active: true });
  else await updateFavoritesLink();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.favoritesPage) updateFavoritesLink().catch(console.error);
});
updateFavoritesLink().catch(console.error);
async function refreshSchedule() {
  if (changingSchedule) return;
  try { await showSchedule(); elements.schedule.disabled = false; }
  catch (error) {
    elements.schedule.disabled = true;
    elements['schedule-status'].textContent = error.message;
  }
}
if (!startupToken) {
  window.addEventListener('archive-schedule-due', refreshSchedule);
  refreshSchedule();
  setInterval(refreshSchedule, 5000);
}

// ClawBot 转来的链接：归档页空闲时向桌面服务领取，按本平台的方式读原文、图片和视频，写回 ClawBot 那篇笔记。
// page 模式打开详情页读取（小红书、抖音、B 站）；article 模式按文章读取正文排版（公众号、知乎、CSDN、头条）。
let clipping = false;
let clipBrowser = launch.searchParams.get('browser');
function clipNote(task) {
  if (platform.clipNote) return platform.clipNote(task);
  if (task.mode === 'page') return { id: undefined, url: task.url, tags: [] };
  return { id: task.noteId, url: task.url, source: task.url, title: task.title, author: '', text: '',
    kind: 'link', video: task.video, images: [], tags: [] };
}
async function runClips() {
  if (working || scanning || clipping) return;
  clipping = true;
  try {
    await navigator.locks.request('xhs-archive', { ifAvailable: true }, async lock => {
      if (!lock) return;
      for (;;) {
        const { task } = await bridge('/clip/next', 'POST', { browser: clipBrowser });
        if (!task) return;
        working = true;
        controls();
        const show = text => status('ClawBot 转来的链接：' + text);
        show('正在打开 ' + task.url);
        const row = { note: clipNote(task), label: {}, result: { set textContent(value) { show(value); } } };
        try {
          const result = await save(row, undefined, task);
          show((row.label.textContent || task.title) + ' · ' + (result || '已处理') + '，已补进 ClawBot 笔记。');
        } catch (error) {
          // ClawBot 的链接不参加下次收藏同步，去掉这句。
          const message = error.message.replace(/[，。]?\s*下次同步会重试。?/g, '。').replace(/。+/g, '。');
          show(message);
          await bridge('/clip/fail', 'POST', { token: task.token, error: message,
            checkLogin: error.checkLogin ?? !platform.detailError, retry: error.retry }).catch(() => {});
        } finally {
          working = false;
          controls();
        }
      }
    });
  } catch { /* 桌面服务未连接时下次再领取 */ }
  finally { clipping = false; }
}
if (startupToken) {
  elements.schedule.disabled = true;
  elements['schedule-status'].textContent = '启动时只检查一次个人收藏，结束后自动关闭此页。';
  scheduledSync(startupToken, true).catch(error => status(error.message));
} else {
  window.addEventListener('archive-clip-due', event => {
    clipBrowser = event.detail || clipBrowser;
    runClips();
  });
  setInterval(runClips, 5000);
  setTimeout(runClips, 1500);
  if (syncOnOpen) start(true);
}
