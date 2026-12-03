// inspectPage 注入到贴吧页面的 MAIN world 运行，必须自包含。数据来自 hook.js 旁听到的网页自身请求。
// 动作：{type:'state'}、{type:'open-collect'}、{type:'list'}、{type:'more'}；无动作时读取当前页。
export function inspectPage(action) {
  const store = globalThis.__collectionMasterTieba;
  const site = 'https://tieba.baidu.com';
  const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
  const plain = value => Array.isArray(value) ? value.map(part => typeof part === 'string' ? part : part?.text ?? '').join('') : String(value ?? '');
  const blocked = /安全验证/.test(document.title) || /^(?:wappass|passport|seccaptcha)\.baidu\.com$/.test(location.hostname);

  function entry(item) {
    const thread = [item?.thread_info, item?.thread?.thread_info, item?.thread, item]
      .find(value => value && /^\d{6,20}$/.test(String(value.tid ?? value.thread_id ?? value.id ?? '')));
    if (!thread) return null;
    const id = String(thread.tid ?? thread.thread_id ?? thread.id);
    const author = thread.author ?? item.author ?? {};
    const forum = clean(thread.forum_info?.name ?? thread.forum_info?.forum_name ?? thread.forum_name ?? thread.fname ?? item.forum_name);
    const content = clean(plain(thread.first_post_content) || plain(thread.abstract));
    const label = forum.replace(/[^\p{L}\p{N}_-]/gu, '').slice(0, 36);
    return { id, title: (clean(plain(thread.title)) || clean(plain(thread.rich_title)) || content).slice(0, 180) || '百度贴吧帖子',
      source: site + '/p/' + id, author: clean(author.name_show || author.show_nickname || author.user_nickname || author.name).slice(0, 120),
      text: content.slice(0, 5000), video: false, images: [], tags: ['百度贴吧/帖子', ...(label ? ['贴吧/' + label] : [])] };
  }

  if (action?.type === 'state') {
    return { blocked, hooked: Boolean(store), login: store?.user?.login ?? null, portrait: store?.user?.portrait ?? '',
      collect: Boolean(document.getElementById('tab-collect')) };
  }
  if (action?.type === 'open-collect') {
    const tab = document.getElementById('tab-collect');
    if (!tab) return false;
    if (!tab.classList.contains('active')) tab.click();
    return true;
  }
  const lists = store?.lists ?? [];
  const links = new Map();
  for (const list of lists) for (const item of list.items) {
    const found = entry(item);
    if (found) links.set(found.id, found);
  }
  const failed = lists.some(list => list.items.length && !list.items.some(entry));
  if (action?.type === 'list') {
    return { blocked, pages: lists.length, more: Boolean(lists.at(-1)?.more && lists.at(-1).items.length),
      ok: lists.length > 0 && lists.every(list => list.ok), failed, links: [...links.values()] };
  }
  if (action?.type === 'more') {
    // 后台标签页不一定派发滚动事件，滚动后补发一次。
    for (const box of [document.scrollingElement, ...document.querySelectorAll('div, main, section')]) {
      if (!box || box.scrollHeight <= box.clientHeight + 4) continue;
      if (box !== document.scrollingElement && !/auto|scroll|overlay/.test(getComputedStyle(box).overflowY)) continue;
      box.scrollTop = Math.max(0, box.scrollHeight - box.clientHeight - 30);
      box.scrollTop = box.scrollHeight;
      box.dispatchEvent(new Event('scroll'));
    }
    window.dispatchEvent(new Event('scroll'));
    return true;
  }
  const id = /^\/p\/(\d+)/.exec(location.pathname)?.[1];
  if (!id) return { blocked, links: [...links.values()] };
  const post = store?.posts.find(value => String(value.thread?.id ?? value.thread?.tid ?? id) === id);
  return { links: [], detail: entry({ ...(post?.thread ?? {}), tid: id, title: post?.thread?.title || post?.first?.title ||
    document.querySelector('.pb-title')?.textContent || document.title, forum_name: post?.forum?.name }) };
}

// readPost 注入到帖子页的 MAIN world 运行，必须自包含。把主楼转成 Markdown，图片以 <<cm-image:N>> 占位。
export function readPost() {
  const id = /^\/p\/(\d+)/.exec(location.pathname)?.[1];
  if (!id || /安全验证/.test(document.title) || document.querySelector('[class*="passcaptcha"], #captcha')) return { retry: true };
  const post = globalThis.__collectionMasterTieba?.posts.find(value =>
    String(value.thread?.id ?? value.thread?.tid ?? id) === id);
  const content = post?.first?.content;
  if (!Array.isArray(content)) return { article: false, unread: true };
  const images = [], slots = new Map();
  const href = value => {
    try {
      const url = new URL(String(value ?? ''), location.href);
      return ['https:', 'http:'].includes(url.protocol) ? url.href : '';
    } catch { return ''; }
  };
  const target = value => value.replace(/[()\s<>]/g, character => encodeURIComponent(character));
  const escape = value => String(value ?? '').replace(/([\\`*_\[\]<>#|~])/g, '\\$1');
  const picture = value => {
    const url = value ? href(value).replace(/^http:/, 'https:') : '';
    if (!url) return '';
    if (!slots.has(url) && images.length < 30) { slots.set(url, images.length); images.push(url); }
    return '\n\n' + (slots.has(url) ? '<<cm-image:' + slots.get(url) + '>>' : '![](' + target(url) + ')') + '\n\n';
  };
  const source = part => part.origin_src || part.big_cdn_src || part.cdn_src || part.src;
  let markdown = '';
  for (const part of content) {
    const type = Number(part?.type);
    if (type === 1 || type === 18 || type === 35) {
      const url = part.link ? href(part.link) : '';
      markdown += url ? '[' + (escape(part.text).trim() || url) + '](' + target(url) + ')' : escape(part.text);
    } else if (type === 2) markdown += part.c ? '（' + escape(part.c) + '）' : '';
    else if (type === 3 || type === 20) markdown += picture(source(part));
    else if (type === 5) {
      const url = part.link ? href(part.link) : '';
      markdown += picture(part.origin_src || part.src) + (url ? '\n\n[视频](' + target(url) + ')\n\n' : '');
    } else if (type === 10) markdown += '\n\n（语音）\n\n';
    else if (Array.isArray(part?.media)) for (const item of part.media) markdown += picture(source(item));
    else if (part?.text) markdown += escape(part.text);
  }
  markdown = markdown.split(/\r?\n/).map(line => line.trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const author = post.thread?.author ?? post.first?.author ?? {};
  const title = String(post.thread?.title || post.first?.title || document.querySelector('.pb-title')?.textContent || '').trim();
  return { article: Boolean(markdown), unread: !markdown, title: title.slice(0, 200),
    author: String(author.name_show || author.name || '').slice(0, 120), markdown, images };
}
