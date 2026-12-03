import { articleReader } from './article.js';

const site = 'https://www.zhihu.com';
const home = site + '/collections/mine';
const maxPages = 300;

async function collect({ status, paused, delay, page }) {
  const queueTab = await chrome.tabs.getCurrent();
  const { favoritesPage } = await chrome.storage.session.get('favoritesPage');
  let tab = favoritesPage ? await chrome.tabs.get(favoritesPage.id).catch(() => null) : null;
  if (!tab?.url?.startsWith(site + '/'))
    tab = await chrome.tabs.create({ url: home, active: false, windowId: queueTab?.windowId });
  const entries = new Map();
  const open = async (url, action, done) => {
    await chrome.tabs.update(tab.id, { url });
    await delay(800);
    let result;
    for (let attempt = 0; attempt < 24 && !paused(); attempt++) {
      const current = await chrome.tabs.get(tab.id).catch(() => null);
      if (!current) throw new Error('知乎标签页已关闭，请重新同步。');
      if (current.status === 'complete' && current.url.startsWith(site + '/')) {
        result = await page(tab.id, action).catch(() => null);
        if (result?.blocked) throw new Error('知乎要求登录或安全验证，请在知乎标签页完成后再同步。');
        if (result && done(result)) return result;
      }
      await delay(600);
    }
    return result;
  };
  try {
    status('正在查找你的知乎收藏夹…');
    const me = await open(home, { type: 'me' }, result => result.login);
    if (paused()) return { entries, complete: false };
    if (!me?.login) throw new Error('请先在这个 Edge 窗口登录知乎，再点同步。');

    let folders = [], complete = true;
    for (let offset = 0; me.token && !paused() && offset < 2000; offset += 20) {
      const result = await page(tab.id, { type: 'folders', token: me.token, offset });
      if (!result?.folders) { folders = []; break; }
      folders.push(...result.folders);
      if (result.end) break;
      await delay(500);
    }
    if (!folders.length) {
      for (let number = 1; number <= 50 && !paused(); number++) {
        const result = await open(home + '?page=' + number, { type: 'dom-folders' }, value => value.folders.length > 0);
        folders.push(...(result?.folders ?? []));
        if (!result?.next) break;
      }
    }
    folders = [...new Map(folders.map(folder => [folder.id, folder])).values()];
    if (!folders.length && !paused()) throw new Error('没有读到收藏夹，请确认知乎已登录并且收藏夹页面能打开。');

    let pages = 0;
    for (const folder of folders) {
      const label = folder.name.replace(/\s+/g, '_').replace(/[^\p{L}\p{N}_-]/gu, '').slice(0, 36);
      const add = links => {
        for (const link of links) {
          const tags = new Set([...(entries.get(link.id)?.tags ?? []), ...link.tags]);
          if (label) tags.add('知乎收藏/' + label);
          entries.set(link.id, { ...link, tags: [...tags] });
        }
        status('正在读取收藏夹「' + folder.name + '」 · 已找到 ' + entries.size + ' 条');
      };
      let api = true;
      for (let offset = 0; !paused(); offset += 20) {
        if (++pages > maxPages) return { entries, complete: false };
        const result = await page(tab.id, { type: 'items', id: folder.id, offset });
        if (!result?.links) { api = false; break; }
        add(result.links);
        if (result.end) break;
        await delay(700);
      }
      if (api) continue;
      for (let number = 1; !paused(); number++) {
        if (++pages > maxPages) return { entries, complete: false };
        const result = await open(site + '/collection/' + folder.id + '?page=' + number, { type: 'dom-items' }, value => value.links.length > 0);
        // 空收藏夹和读取失败在页面上分不清，没读到时不当作完整同步。
        if (!result?.links.length) { complete = false; break; }
        add(result.links);
        if (!result.next) break;
        await delay(900);
      }
    }
    return { entries, complete: complete && !paused() };
  } finally {
    const current = await chrome.tabs.get(tab.id).catch(() => null);
    if (current) await chrome.storage.session.set({ favoritesPage: { id: tab.id, url: current.url } });
  }
}

const read = articleReader({ site: '知乎', pause: 1500, stopOnVerify: true,
  normalize: ({ title, author }, note) => ({
    title: /^知乎(?:回答|文章|想法)$/.test(note.title) ? title.replace(/ - 知乎$/, '') : note.title, author: note.author || author
  }) });

export const platform = {
  name: '知乎',
  site,
  pageOrigins: [site, 'https://zhuanlan.zhihu.com'],
  homePath: '/collections/mine',
  profilePath: /^\/collections\/mine\/?$/,
  label: '我的收藏夹',
  emptyMessage: '知乎收藏夹里暂时没有可归档的内容。',
  text: { intro: '读取你的知乎收藏夹，把回答、文章和想法的正文排版和图片写入 Obsidian。视频只保存链接。' },
  collect,
  expand: note => note.id.startsWith('zvideo-') ? note : read(note),
  imageReferrerPolicy: 'no-referrer'
};
