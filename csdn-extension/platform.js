import { articleReader } from './article.js';

const site = 'https://i.csdn.net';
const homePath = '/#/user-center/collection-list?type=1';

async function collect({ status, paused, delay, page, startupTab }) {
  const queueTab = await chrome.tabs.getCurrent();
  const { favoritesPage } = await chrome.storage.session.get('favoritesPage');
  const open = await chrome.tabs.query({ url: site + '/*', windowId: queueTab?.windowId });
  const tab = startupTab || open.find(candidate => candidate.id === favoritesPage?.id) || open[0] ||
    await chrome.tabs.create({ url: site + homePath, active: false, windowId: queueTab?.windowId });
  const entries = new Map();
  status('正在查找你的 CSDN 收藏夹…');
  let account, failures = 0;
  for (let attempt = 0; attempt < 24 && !paused(); attempt++) {
    const current = await chrome.tabs.get(tab.id).catch(() => null);
    if (!current) throw new Error('CSDN 标签页已关闭，请重新同步。');
    if (current.status === 'complete' && current.url.startsWith('https://passport.csdn.net/')) { account = { login: false }; break; }
    if (current.status === 'complete' && current.url.startsWith(site + '/')) {
      account = await page(tab.id, { type: 'folders' }).catch(() => null);
      if (account?.folders || (account?.login === false && attempt >= 6) || ++failures >= 10) break;
    }
    await delay(600);
  }
  const current = await chrome.tabs.get(tab.id).catch(() => null);
  if (current && !startupTab) await chrome.storage.session.set({ favoritesPage: { id: tab.id, url: current.url } });
  if (paused()) return { entries, complete: false };
  if (account?.login === false) throw new Error('请先在当前浏览器登录 CSDN，再点同步。');
  if (!account?.folders) throw new Error('没有读到 CSDN 收藏夹，请稍后重试。');

  let complete = true;
  for (const folder of account.folders) {
    const label = folder.name.replace(/\s+/g, '_').replace(/[^\p{L}\p{N}_-]/gu, '').slice(0, 36);
    for (let number = 1, seen = 0; number <= 100; number++) {
      if (paused()) return { entries, complete: false };
      const result = await page(tab.id, { type: 'items', id: folder.id, page: number });
      if (!result) { complete = false; break; }
      for (const link of result.links) {
        const tags = new Set([...(entries.get(link.id)?.tags ?? []), ...link.tags]);
        if (label) tags.add('CSDN收藏/' + label);
        entries.set(link.id, { ...link, tags: [...tags] });
      }
      seen += result.count;
      status('正在读取收藏夹「' + folder.name + '」 · 已找到 ' + entries.size + ' 条');
      if (!result.count || seen >= result.total) break;
      await delay(500);
    }
  }
  return { entries, complete };
}

export const platform = {
  name: 'CSDN',
  site,
  pageOrigins: [site, 'https://blog.csdn.net'],
  homePath,
  profilePath: /^\/$/,
  label: '我的收藏',
  emptyMessage: 'CSDN 收藏夹里暂时没有可归档的内容。',
  text: { intro: '读取你的 CSDN 收藏夹，把文章的正文排版、代码和图片写入笔记库。' },
  collect,
  expand: articleReader({ site: 'CSDN', pause: 800, stopOnVerify: true,
    normalize: ({ author }, note) => ({ title: note.title, author: note.author || author }) }),
  imageReferrerPolicy: 'no-referrer'
};
