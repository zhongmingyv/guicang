const pageOrigins = ['https://www.xiaohongshu.com', 'https://www.rednote.com'];

// 分享卡片常用 /discovery/item/，桌面端用 /explore/。只改受信站点和路径，保留分享参数。
function clipNote(task) {
  const url = new URL(task.url);
  const match = /^\/(?:explore|discovery\/item)\/([a-f0-9]{24})\/?$/i.exec(url.pathname);
  if (!match || !/^(?:www\.)?(?:xiaohongshu|rednote)\.com$/.test(url.hostname))
    return { url: task.url, tags: [] }; // 短链接交给浏览器解析
  const id = match[1].toLowerCase();
  const origin = pageOrigins.includes(task.loginOrigin) ? task.loginOrigin : 'https://www.' + url.hostname.replace(/^www\./, '');
  url.host = new URL(origin).host;
  if (task.retried) url.pathname = '/explore/' + id;
  return { id, url: url.href, tags: [] };
}

function detailError(tab, snapshot, note) {
  const fail = (text, checkLogin = false, retry = true) => Object.assign(new Error(text), { checkLogin, retry });
  switch (snapshot?.reason) {
    case 'login': return fail('小红书笔记页仍要求登录。请在归仓所选的浏览器里打开原链接确认。', true, false);
    case 'verify': return fail('小红书要求安全验证。请在归仓所选的浏览器里打开原链接完成验证后再转发。', false, false);
    case 'missing': return fail('小红书提示笔记无法访问，请检查原文是否还可见，或从 App 重新分享。');
  }
  if (snapshot?.detail && note.id && snapshot.detail.id !== note.id)
    return fail('小红书跳转到了另一篇笔记，未保存该页面。请从 App 重新分享原文。');
  if (!tab?.url || !pageOrigins.some(origin => tab.url.startsWith(origin + '/')))
    return fail('分享链接未能打开小红书笔记页，请从 App 重新分享。');
  if (!snapshot && tab.status !== 'complete') return fail('小红书笔记页加载超时，请稍后再试。');
  if (!snapshot) return fail('浏览器未能读取小红书页面，请重启归仓和它打开的浏览器后再试。');
  if (snapshot.reason === 'redirect') return fail('小红书没有打开指定笔记，请从 App 重新分享原文。', true);
  return fail('已打开小红书笔记页，但没有读到正文。请检查网页能否显示全文。', true);
}

export const platform = {
  name: '小红书',
  site: 'https://www.xiaohongshu.com',
  // 网络出口在海外时，xiaohongshu.com 会跳转到海外版 rednote.com，内容和页面结构相同。
  pageOrigins, clipNote, detailError,
  readWhileLoading: true, detailAttempts: 50,
  homePath: '/explore',
  profilePath: /^\/user\/profile\/[a-f0-9]{24}\/?$/i,
  label: '我 → 收藏'
};
