import { imageURL, readHTML, stableId, stop, titleOf } from './profile.js';

// 在微博自己的标签页发起同源只读请求，不把网页的会话信息传给本机服务。
export async function inspectPage(action) {
  if (location.origin !== 'https://weibo.com' || !action) return null;
  const { type, login, uid, number, cursor, mid, album } = action;
  const expired = { error: '请在网页版微博重新登录或完成验证后再同步。', stop: true };
  const user = String(window.$CONFIG?.uid || window.__INITIAL_STATE__?.loginUserInfo?.uid || '');
  if (type === 'session' && /^[1-9]\d+$/.test(user)) return { uid: user };
  if (type !== 'session' && user && user !== login) return { error: '微博登录账号已切换，请重新同步。', stop: true };
  const requests = {
    session: ['config/get_config', {}],
    favorites: ['favorites/all_fav', { uid: login, page: number }],
    posts: ['statuses/mymblog', { uid, page: number, feature: 0, since_id: cursor }],
    articles: ['statuses/mymblog', { uid, page: number, feature: 10, since_id: cursor }],
    full: ['statuses/longtext', { id: mid }],
    status: ['statuses/show', { id: mid, isGetLongText: true }],
    wall: ['profile/getImageWall', { uid, sinceid: cursor || '0', has_album: true }],
    album: ['profile/getAlbumDetail', { uid, containerid: album, since_id: cursor || '0' }]
  };
  if (!Object.hasOwn(requests, type)) return null;
  const [path, params] = requests[type];
  const url = new URL('/ajax/' + path, location.origin);
  url.search = new URLSearchParams(params);
  try {
    const result = await fetch(url, { credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json, text/plain, */*' } });
    if ([401, 403, 418, 432, 429].includes(result.status)) return expired;
    if (!result.ok) return { error: '微博请求失败，HTTP ' + result.status + '。' };
    const data = await result.json().catch(() => null);
    if (!data || Number(data.ok) === -100 || /登录|频繁|验证码|安全验证|访问受限/.test(data.msg || data.message)) return expired;
    if (type === 'session') {
      const id = String(data.data?.uid || data.data?.user?.idstr || data.data?.user?.id || '');
      return Number(data.ok) === 1 && /^[1-9]\d+$/.test(id) ? { uid: id } : { login: false };
    }
    if (Number(data.ok) !== 1) return { error: String(data.msg || data.message || '微博没有返回数据。').slice(0, 90) };
    return { data: type === 'status' ? data.data ?? data : data.data };
  } catch {
    return { error: '未能读取微博的网页数据，请检查网络或登录状态。' };
  }
}

const site = 'https://weibo.com/';
const image = url => imageURL(url, /(^|\.)sinaimg\.cn$/i);
const userId = post => String(post.user?.idstr || post.user?.id || post.uid || '');
const postId = post => String(post.mid || post.idstr || post.id || '');
const number = value => /^[1-9]\d{0,23}$/.test(value);
const visible = item => [0, '0'].includes(item.visible?.type) && !Number(item.deleted) &&
  !Number(item.is_paid) && !Number(item.is_private);

function photoURL(pic, pid) {
  const original = image(pic?.largest?.url) || image(pic?.original?.url) || image(pic?.large?.url) ||
    image(pic?.large_url) || image(pic?.bmiddle?.url) || image(pic?.url) || image(pic?.pic_big);
  if (original) return original;
  return /^[a-zA-Z0-9_-]{8,100}$/.test(pid || '') ?
    'https://wx1.sinaimg.cn/large/' + pid + (pic?.type === 'gif' ? '.gif' : '.jpg') : '';
}

export function photos(post) {
  const all = new Map();
  const put = (pic, pid = pic?.pid || pic?.pic_id) => {
    const url = photoURL(pic, pid);
    if (url && !all.has(pid || url)) all.set(pid || url, url);
  };
  const info = post.pic_infos || {};
  for (const pid of post.pic_ids || []) put(info[pid], pid);
  for (const [pid, pic] of Object.entries(info)) put(pic, pid);
  for (const pic of post.pics || []) put(pic);
  for (const item of post.mix_media_info?.items || []) if (item.type === 'pic') put(item.data, item.data?.pid || item.id);
  if (post.pid) put(post);
  return all;
}

export function articleId(post) {
  const card = post.page_info;
  const links = [card?.page_url, card?.url_ori, ...(post.url_struct || []).map(link => link.long_url)];
  for (const link of links) {
    const id = /(?:ttarticle\/(?:p\/show\?[^#]*?\bid=|x\/m\/show\/id\/)|card\.weibo\.com\/article\/m\/show\/id\/)(\d+)/i.exec(link)?.[1];
    if (id) return id;
  }
  const id = /(?:^|:)(230940\d+)$/.exec(card?.page_id || card?.object_id)?.[1];
  return id || (card?.type === 'article' && number(card.page_id) ? String(card.page_id) : '');
}

// 打开头条文章的阅读页，等正文渲染后取文章区域，不读取相关推荐、评论或未解锁的正文。
function articlePage() {
  if (!['weibo.com', 'card.weibo.com'].includes(location.hostname)) return null;
  const text = document.body?.innerText || '';
  if (/安全验证|访问频次过高|请先登录|登录后查看/.test(text.slice(0, 350))) return { login: true };
  if (/付费后阅读|付费阅读剩余|关注后阅读全文|仅限粉丝阅读|会员专享内容/.test(text)) return { restricted: true };
  const root = document.querySelector('.WB_editor_iframe_new, .WB_editor_iframe, #article_content, .article-content, .article_content, [itemprop="articleBody"], article');
  if (!root || (!root.innerText.trim() && !root.querySelector('img'))) return null;
  const title = document.querySelector('.WB_artical .title, h1, .article-title')?.innerText.trim();
  return { html: root.innerHTML, title };
}

async function readArticle(id, paused) {
  const source = site + 'ttarticle/p/show?id=' + id;
  const tab = await chrome.tabs.create({ url: 'about:blank', active: false });
  try {
    await chrome.tabs.update(tab.id, { url: source });
    for (let n = 0; n < 36 && !paused(); n++) {
      await new Promise(resolve => setTimeout(resolve, 500));
      const state = await chrome.tabs.get(tab.id).catch(() => null);
      if (!state) break;
      if (state.status !== 'complete' || state.url === 'about:blank') continue;
      if (!state.url || !state.url.includes(id)) throw stop('请先登录微博并确认文章可读。');
      const [response] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: articlePage }).catch(() => []);
      const article = response?.result;
      if (article?.login) throw stop('微博要求登录或验证，请在网页完成后再同步。');
      if (article?.restricted) return null;
      if (article?.html) return { ...readHTML(article.html, image), title: article.title, source };
    }
    if (paused()) throw stop('已暂停。');
    throw new Error('头条文章正文未加载。');
  } finally {
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
}

function plain(value) {
  return /<[a-z][^>]*>|&(?:amp|nbsp|lt|gt|quot|#\d+);/i.test(value) ? readHTML(value).text : value;
}

async function postText(ctx, post) {
  let full = post.longText?.longTextContent || post.longTextContent;
  if (!full && (post.isLongText === true || Number(post.isLongText) === 1)) {
    const data = await ctx.read('full', { mid: post.mblogid || postId(post) });
    full = data?.longTextContent;
    if (!full) throw new Error('长微博未能展开。');
  }
  return full ? plain(full) : post.text_raw || plain(post.text || '');
}

async function postNote(ctx, item, seenImages) {
  const mid = postId(item);
  if (!number(mid) || Number(item.deleted)) return ctx.exclude();
  const id = 'post-' + mid;
  if (ctx.has(id)) return;
  // 收藏页和图片墙有时只返回原微博编号。必须核实原文，不能把推荐或仅好友可见的内容当作公开微博。
  let post = item;
  if (!userId(post) || (!post.text && !post.text_raw && !post.pic_ids && !post.page_info) ||
      (ctx.mode === 'public' && post.visible?.type == null)) {
    post = await ctx.read('status', { mid });
    if (!post || postId(post) !== mid || Number(post.deleted)) return ctx.exclude();
  }
  const owner = userId(post);
  if (!number(owner) || (ctx.mode !== 'favorites' && owner !== ctx.uid) ||
      (ctx.mode === 'public' && !visible(post))) return ctx.exclude();
  const author = post.user?.screen_name || owner;
  const source = /^[a-zA-Z0-9]+$/.test(post.mblogid || '') ? site + owner + '/' + post.mblogid : site + 'detail/' + mid;
  const pictures = photos(post);
  let text = await postText(ctx, post);
  const original = post.retweeted_status;
  if (original && !Number(original.deleted) && (ctx.mode !== 'public' || visible(original))) {
    const quote = await postText(ctx, original);
    if (quote) text += '\n\n转发自 @' + (original.user?.screen_name || userId(original)) + '\n' + quote;
    for (const [pid, url] of photos(original)) pictures.set(pid, url);
  }
  const article = articleId(post);
  const body = article ? await readArticle(article, ctx.paused) : null;
  if (article && !body) return ctx.exclude();
  if (body && !body.text && !body.images.length) throw new Error('头条文章正文为空。');
  if (!body && !text && !pictures.size) return ctx.exclude();
  for (const pid of pictures.keys()) seenImages.add(pid);
  const title = body?.title || (article && post.page_info?.content1) || titleOf(text, '微博 ' + mid);
  ctx.add({ id, title, author, source, tags: [article ? '头条文章' : '微博图文'],
    text: body ? [text, body.source, body.text].filter(Boolean).join('\n\n') : text,
    images: [...(body?.images || []), ...pictures.values()] });
}

const labels = { posts: '微博', articles: '头条文章', favorites: '收藏', wall: '图片墙', album: '相册' };

async function pages(ctx, type, visit, album) {
  await ctx.section(labels[type], async progress => {
    const seen = new Set();
    let cursor = '';
    for (let number = 1; !ctx.paused(); number++) {
      progress(number);
      const data = await ctx.read(type, { number, cursor, album });
      const rows = Array.isArray(data) ? data : data?.list ?? data?.photo_wall ?? data?.favorites ?? data?.statuses;
      if (!Array.isArray(rows)) throw new Error('网页没有返回可识别的列表。');
      if (type === 'wall' && number === 1) await visit(null, data.album_list || []);
      if (!rows.length) {
        if (Number(data.has_more) === 1) throw new Error('列表提前结束，请稍后重试。');
        return;
      }
      const key = JSON.stringify(rows.map(item => item.pid || postId(item.status || item.mblog || item) || item.pic_ids));
      if (seen.has(key)) throw new Error('网页重复返回同一页，已停止翻页。');
      seen.add(key);
      for (const entry of rows) {
        if (ctx.paused()) return;
        try { await visit(entry); }
        catch (error) {
          if (error.stop) throw error;
          ctx.warn('部分' + labels[type] + '未保存，下次同步会重试。' + error.message);
        }
      }
      if (Number(data.has_more) === 0 || Number(data.isEnd) === 1) return;
      if (type === 'favorites') continue;
      const next = String(data.since_id ?? data.sinceid ?? '');
      if (next && next !== '0' && next !== '-1') {
        if (next === cursor) throw new Error('网页没有返回下一页。');
        cursor = next;
      } else if (type === 'wall' || type === 'album' || next === '0' || next === '-1') return;
    }
  });
}

export async function crawl(ctx) {
  const seenImages = new Set();
  const visit = item => postNote(ctx, item.status || item.mblog || item, seenImages);
  if (ctx.mode === 'favorites') return pages(ctx, 'favorites', visit);
  await pages(ctx, 'posts', visit);
  await pages(ctx, 'articles', visit);
  const albums = new Map();
  const photo = async (row, album) => {
    if (row.mid && number(row.mid)) return postNote(ctx, { mid: row.mid }, seenImages);
    // 独立相片没有关联微博时，须从相片或所属相册确认公开范围。
    if ((userId(row) && userId(row) !== ctx.uid) ||
        (ctx.mode === 'public' && !visible(row.visible ? row : album || row))) return ctx.exclude();
    const images = photos(row);
    if (!images.size) return ctx.exclude();
    for (const [pid, url] of images) {
      if (seenImages.has(pid)) continue;
      seenImages.add(pid);
      ctx.add({ id: await stableId('photo-' + ctx.uid + '-', String(pid)), title: row.pic_title || album?.pic_title || '微博照片',
        author: ctx.uid, source: site + 'u/' + ctx.uid + '?tabtype=album', images: [url], text: row.desc || '', tags: ['相册'] });
    }
  };
  await pages(ctx, 'wall', (row, list) => {
    if (row) return photo(row);
    for (const album of list) {
      if (!album.containerid || (userId(album) && userId(album) !== ctx.uid) ||
          (ctx.mode === 'public' && album.visible && !visible(album))) { ctx.exclude(); continue; }
      albums.set(album.containerid, album);
    }
  });
  for (const [id, album] of albums) {
    if (ctx.paused()) return;
    await pages(ctx, 'album', row => photo(row, album), decodeURIComponent(id));
  }
}
