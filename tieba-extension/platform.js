import { articleReader } from './article.js';
import { readPost } from './capture.js';

const site = 'https://tieba.baidu.com';

async function collect({ status, paused, delay, page, startupTab }) {
  const queueTab = await chrome.tabs.getCurrent();
  const { favoritesPage } = await chrome.storage.session.get('favoritesPage');
  let tab = startupTab || (favoritesPage ? await chrome.tabs.get(favoritesPage.id).catch(() => null) : null);
  if (!startupTab && !tab?.url?.startsWith(site + '/'))
    tab = await chrome.tabs.create({ url: site + '/', active: false, windowId: queueTab?.windowId });
  else if (!startupTab && !tab.url.startsWith(site + '/home/main')) await chrome.tabs.update(tab.id, { url: site + '/' });
  const entries = new Map();
  const verify = async () => {
    if (!startupTab) await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
    throw new Error('百度要求安全验证，请在贴吧标签页完成后再同步。');
  };
  const wait = async (action, done, attempts) => {
    let result;
    for (let attempt = 0; attempt < attempts && !paused(); attempt++) {
      const current = await chrome.tabs.get(tab.id).catch(() => null);
      if (!current) throw new Error('贴吧标签页已关闭，请重新同步。');
      if (current.status === 'complete' && current.url.startsWith(site + '/')) {
        result = await page(tab.id, action).catch(() => null);
        if (result?.blocked) await verify();
        if (result && done(result)) return result;
      }
      await delay(600);
    }
    return result;
  };
  try {
    status('正在查找你的贴吧收藏…');
    const state = await wait({ type: 'state' }, value => value.hooked && value.login !== null && (!value.login || value.portrait || value.collect), 30);
    if (paused()) return { entries, complete: false };
    if (state?.login == null) throw new Error('没能读到贴吧的登录状态，请刷新贴吧页面或稍后再同步。');
    if (!state.login) {
      if (!startupTab) await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
      throw new Error('请先在当前浏览器登录百度贴吧，再点同步。');
    }
    if (!state.portrait && !state.collect) throw new Error('没有找到你的贴吧主页，请在贴吧标签页打开自己的个人主页后再同步。');
    // 重新打开自己的主页，让网页从第一页加载收藏。
    if (state.portrait) await chrome.tabs.update(tab.id, { url: site + '/home/main?id=' + encodeURIComponent(state.portrait) + '&tab=collect' });
    else await chrome.tabs.reload(tab.id);
    await delay(1000);
    if (!await wait({ type: 'open-collect' }, Boolean, 30)) {
      if (paused()) return { entries, complete: false };
      throw new Error('没有找到「收藏」标签，请确认已登录百度贴吧。');
    }
    let list = await wait({ type: 'list' }, value => value.pages > 0, 30);
    let complete = true;
    for (let number = 0; ; number++) {
      if (paused()) return { entries, complete: false };
      if (!list?.pages) throw new Error('没有读到贴吧收藏列表，请稍后重试。');
      for (const link of list.links) entries.set(link.id, link);
      status('正在读取收藏 · 已找到 ' + entries.size + ' 条');
      if (!list.ok || list.failed) complete = false;
      if (!list.more) break;
      if (number >= 200) { complete = false; break; }
      const seen = list.pages;
      for (let attempt = 0; attempt < 10 && !paused(); attempt++) {
        await page(tab.id, { type: 'more' });
        list = await wait({ type: 'list' }, value => value.pages > seen, 3);
        if (list?.pages > seen) break;
      }
      if (!(list?.pages > seen)) { complete = false; break; }
      await delay(700);
    }
    if (!entries.size && !complete) throw new Error('读到了收藏列表，但无法识别其中的帖子，贴吧网页可能已改版。');
    return { entries, complete };
  } finally {
    const current = await chrome.tabs.get(tab.id).catch(() => null);
    if (current && !startupTab) await chrome.storage.session.set({ favoritesPage: { id: tab.id, url: current.url } });
  }
}

export const platform = {
  name: '百度贴吧',
  site,
  pageOrigins: [site],
  homePath: '/',
  profilePath: /^\/home\/main\/?$/,
  label: '我的收藏',
  world: 'MAIN',
  emptyMessage: '贴吧收藏里暂时没有可归档的帖子。',
  text: { intro: '读取你的贴吧收藏，把帖子主楼的正文和图片写入笔记库。回复和视频文件不保存。' },
  collect,
  expand: articleReader({ site: '百度贴吧', pause: 1500, stopOnVerify: true, reader: readPost, world: 'MAIN',
    normalize: ({ title, author }, note) => ({ title: note.title === '百度贴吧帖子' ? title : note.title, author: note.author || author }) }),
  imageReferrerPolicy: 'no-referrer'
};
