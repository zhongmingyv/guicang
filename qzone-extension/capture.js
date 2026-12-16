import { imageURL, readHTML, stableId, titleOf } from './profile.js';

// 由公共队列在空间网页内执行。登录态和网页请求参数只在本页使用。
export async function inspectPage(action) {
  if (location.origin !== 'https://user.qzone.qq.com' || !action) return null;
  const fp = window.QZONE?.FP || window.QZONE?.FrontPage;
  const login = String(window.g_iLoginUin || fp?.getQzoneConfig?.().loginUin || '');
  const expired = { error: '请在 QQ 空间网页重新登录或完成验证后再同步。', stop: true };
  if (!/^[1-9]\d{4,11}$/.test(login) || !fp?.getACSRFToken)
    return action.type === 'session' ? { login: false } : expired;
  if (action.type === 'session') return { uid: login };
  if (action.login !== login) return { error: 'QQ 空间账号已切换，请重新同步。', stop: true };

  const { type, uid, start, size, tid, album, blog } = action;
  if (!/^[1-9]\d{4,11}$/.test(uid)) return { error: 'QQ 号无效。' };
  const zone = 'https://user.qzone.qq.com/proxy/domain/';
  const common = { inCharset: 'utf-8', outCharset: 'utf-8', format: 'jsonp' };
  const photos = { ...common, hostUin: uid, uin: login, appid: 4, pageStart: start, pageNum: size,
    source: 'qzone', plat: 'qzone', callback: 'shine0_Callback', callbackFun: 'shine0', notice: 0, idcNum: 102 };
  const requests = {
    moods: ['taotao.qq.com/cgi-bin/emotion_cgi_msglist_v6',
      { uin: uid, pos: start, num: size, ftype: 0, sort: 0, replynum: 0, code_version: 1, callback: '_preloadCallback', format: 'jsonp' }],
    mood: ['taotao.qq.com/cgi-bin/emotion_cgi_msgdetail_v6',
      { uin: uid, hostuin: login, tid, not_trunc_con: 1, t1_source: 1, code_version: 1, format: 'jsonp' }],
    pictures: ['taotao.qq.com/cgi-bin/emotion_cgi_get_pics_v6', { uin: uid, tid, t1_source: 1 }],
    blogs: ['b.qzone.qq.com/cgi-bin/blognew/get_abs',
      { ...common, hostUin: uid, uin: login, blogType: 0, cateName: '', cateHex: '', reqInfo: 7, statYear: new Date().getFullYear(),
        pos: start, num: size, sortType: 0, absType: 1, source: 0, ref: 'qzone', verbose: 1 }],
    blog: ['b.qzone.qq.com/cgi-bin/blognew/blog_output_data',
      { uin: uid, blogid: blog, styledm: 'qzonestyle.gtimg.cn', imgdm: 'qzs.qq.com', bdm: 'b.qzone.qq.com',
        mode: 2, numperpage: 50, page: 1, ref: 'qzone', inCharset: 'gb2312', outCharset: 'gb2312' }],
    albums: ['photo.qzone.qq.com/fcgi-bin/fcg_list_album_v3',
      { ...photos, filter: 1, handset: 4, needUserInfo: 1, mode: 2, sortOrder: 2 }],
    photos: ['photo.qzone.qq.com/fcgi-bin/cgi_list_photo',
      { ...photos, topicId: album, mode: 0, noTopic: 0, singleurl: 1, outstyle: 'json', json_esc: 1 }],
    favorites: ['fav.qzone.qq.com/cgi-bin/get_fav_list',
      { ...common, uin: login, type: 0, start, num: size, need_nick: 1, need_cnt: 0, need_new_user: 0, fupdate: 1 }]
  };
  if (!Object.hasOwn(requests, type)) return null;
  const [path, params] = requests[type];
  const url = new URL(zone + path);
  url.search = new URLSearchParams(params);
  url.searchParams.set('g_tk', fp.getACSRFToken(url.href));
  if (typeof window.g_qzonetoken === 'string') url.searchParams.set('qzonetoken', window.g_qzonetoken);
  try {
    const response = await fetch(url, { credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(30000) });
    if ([401, 403, 429].includes(response.status)) return expired;
    if (!response.ok) return { error: 'QQ 空间请求失败，HTTP ' + response.status + '。' };
    const bytes = await response.arrayBuffer();
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { text = new TextDecoder('gb18030').decode(bytes); }
    if (type === 'blog' && /id\s*=\s*["']?blogDetailDiv\b/i.test(text)) return { data: text };
    if (/^\s*</.test(text) && /登录|验证码|安全验证/.test(text)) return expired;
    // 只解析 JSON/JSONP 的数据部分，不执行服务端返回的脚本。
    const data = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    if (data.code && Number(data.code) !== 0) {
      const message = String(data.message || data.msg || '').slice(0, 90);
      if ([-10000, -3000].includes(Number(data.code)) || /登录|频繁|验证|忙/.test(message)) return expired;
      return { error: message || 'QQ 空间未返回内容（' + data.code + '）。' };
    }
    return { data: data.data ?? data };
  } catch {
    return { error: '未能读取 QQ 空间的网页数据，请检查网络或登录状态。' };
  }
}

const site = 'https://user.qzone.qq.com/';
const media = /(^|\.)(qpic\.cn|photo(?:\.store)?\.qq\.com|qzonestyle\.gtimg\.cn)$/i;
const image = value => imageURL(value, media);
const qq = value => /^[1-9]\d{4,11}$/.test(value);
const validId = value => /^[\w-]{1,64}$/.test(value || '');
const pictures = list => (Array.isArray(list) ? list : []).map(item => typeof item === 'string' ? image(item) :
  image(item?.raw) || image(item?.origin_url) || image(item?.origin) || image(item?.downloadUrl) ||
  image(item?.url2) || image(item?.url3) || image(item?.url) || image(item?.url1) || image(item?.pre)).filter(Boolean);

export function isPublic(item, field) {
  return Number(item[field]) === 1 && !Number(item.secret) && !Number(item.is_private) &&
    (item.allowAccess == null || Number(item.allowAccess) === 1);
}

function moodText(item) {
  const text = item.content || item.conlist?.map(c => c.con || c.name || '').join('') || '';
  return text.replace(/@\{uin:\d+,nick:([^,}]+)[^}]*\}/g, '@$1').trim();
}

async function moodNote(ctx, item, owner, fallback = []) {
  const { tid } = item;
  if (!validId(tid) || !qq(owner) || (item.uin && String(item.uin) !== owner)) return ctx.exclude();
  const id = await stableId('mood-' + owner + '-', tid);
  if (ctx.has(id)) return;
  let text = moodText(item);
  let images = pictures(item.pic);
  if (Number(item.has_more_con) || Number(item.rt_has_more_con) || (!text && !images.length && !fallback.length)) {
    const full = await ctx.read('mood', { uid: owner, tid });
    if ((full.tid && full.tid !== tid) || (full.uin && String(full.uin) !== owner) ||
        (ctx.mode === 'public' && !isPublic({ ...item, ...full }, 'ugc_right'))) return ctx.exclude();
    if (!moodText(full) && !full.pic?.length && !full.rt_con) throw new Error('说说全文不可用。');
    item = { ...item, ...full };
    text = moodText(item);
    if (item.pic?.length) images = pictures(item.pic);
  }
  if (Number(item.pictotal) > images.length) {
    const all = await ctx.read('pictures', { uid: owner, tid });
    const urls = pictures(all.imageUrls);
    if (urls.length > images.length) images = urls;
    if (Number(item.pictotal) > images.length) throw new Error('说说配图未返回完整。');
  }
  if (item.rt_con) text += '\n\n转发自 ' + (item.rt_uinname || item.rt_uin || '') + '\n' + item.rt_con;
  if (!images.length) images = fallback;
  if (!text && !images.length) return;
  ctx.add({ id, title: titleOf(text, 'QQ空间说说 ' + (item.created_time || tid)), text, images,
    author: item.name || owner, source: site + owner + '/mood/' + tid, tags: ['说说'] });
}

async function blogNote(ctx, item, owner) {
  const blog = String(item.blogId || item.blogid || item.id || '');
  if (!qq(owner) || !/^\d{1,22}$/.test(blog)) throw new Error('日志编号不完整。');
  const id = 'blog-' + owner + '-' + blog;
  if (ctx.has(id)) return;
  const html = await ctx.read('blog', { uid: owner, blog });
  if (typeof html !== 'string') throw new Error('未读到日志详情。');
  const meta = /var\s+g_oBlogData\s*=\s*(\{.*?\})\s*;/s.exec(html)?.[1];
  const data = meta ? JSON.parse(meta).data : null;
  if ((data?.blogid && String(data.blogid) !== blog) || (data?.uin && String(data.uin) !== owner) ||
      (ctx.mode === 'public' && !isPublic({ ...item, ...data }, 'artype'))) return ctx.exclude();
  let body = readHTML(html, image, '#blogDetailDiv');
  const template = /var\s+g_oBlogContent\s*=\s*'((?:\\.|[^'\\])*)'\s*;/.exec(html)?.[1];
  if (template && (!body?.text || Number(item.blogType) === 2 || Number(data?.exblogtype) === 2)) {
    const literal = template.replace(/\\x([\da-f]{2})/gi, '\\u00$1').replace(/\\'/g, "'").replace(/\\?"/g, '\\"');
    body = readHTML(JSON.parse('"' + literal + '"'), image);
  }
  if (!body?.text && !body?.images.length) throw new Error('未能读取日志正文。');
  ctx.add({ id, title: item.title || data?.title || titleOf(body.text, 'QQ空间日志'), ...body,
    source: site + owner + '/blog/' + blog, author: data?.nickname || item.nickname || owner, tags: ['日志'] });
}

async function favoriteNote(ctx, item) {
  const blog = item.blog_info;
  if (qq(blog?.owner_uin) && (blog.id || blog.blogid)) {
    return blogNote(ctx, { ...blog, title: blog.title || item.title }, String(blog.owner_uin));
  }
  const originals = pictures(item.origin_img_list);
  const thumbs = pictures(item.img_list);
  const images = originals.length ? originals : thumbs;
  images.push(...pictures(item.photo_list));
  const info = item.shuoshuo_info;
  const mood = info?.detail_shuoshuo_info;
  const owner = String(mood?.uin || info?.owner_uin || info?.uin || '');
  if (qq(owner) && (mood?.tid || info?.tid)) {
    return moodNote(ctx, { ...info, ...mood }, owner, images);
  }
  const text = mood?.content || item.abstract || item.desp || item.share_info?.reason || item.content || '';
  const title = item.title || blog?.title || titleOf(text, 'QQ空间收藏');
  const url = item.url || item.url_info?.url || item.share_info?.url;
  const source = /^https?:\/\//i.test(url) ? url : site + ctx.uid + '/favorite';
  if (!text && !images.length && !url && !item.title) throw new Error('收藏内容为空或已失效。');
  const key = item.fav_id || item.id || item.fid || JSON.stringify([item.type, item.create_time, source, title, text]);
  ctx.add({ id: await stableId('fav-' + ctx.uid + '-', String(key)), source, title, text, images,
    author: item.owner_nick || item.nickname || mood?.name || '' });
}

const lists = {
  moods: ['说说', 'msglist', 'total', 20],
  blogs: ['日志', 'list', 'totalNum', 15],
  albums: ['相册', 'albumList', 'albumsInUser', 100],
  photos: ['照片', 'photoList', 'totalInAlbum', 100],
  favorites: ['收藏', 'fav_list', 'total_num', 20]
};

async function pages(ctx, type, visit, album) {
  const [label, field, count, size] = lists[type];
  await ctx.section(album ? '相册「' + album.name + '」' : label, async progress => {
    const seen = new Set();
    let start = 0;
    for (let number = 1; !ctx.paused(); number++) {
      progress(number);
      const data = await ctx.read(type, { start, size, album: album?.id });
      const rows = data[field];
      const total = data[count] != null ? Number(data[count]) : NaN;
      if (rows == null && total === 0) return;
      if (!Array.isArray(rows)) throw new Error('网页没有返回可识别的' + label + '列表。');
      if (!rows.length) {
        if (start < total) throw new Error('列表提前结束，请稍后重试。');
        return;
      }
      const key = JSON.stringify(rows.map(row => row.tid || row.blogId || row.blogid || row.id || row.fav_id ||
        row.picKey || row.lloc || row.sloc || row.create_time || row.url || row.name));
      if (seen.has(key)) throw new Error('网页重复返回同一页，已停止翻页。');
      seen.add(key);
      for (const row of rows) {
        if (ctx.paused()) return;
        try { await visit(row, data); }
        catch (error) {
          if (error.stop) throw error;
          ctx.warn('部分' + label + '未保存，下次同步会重试。' + error.message);
        }
      }
      start += rows.length;
      if (start >= total) return;
    }
  });
}

export async function crawl(ctx) {
  const { mode, uid, exclude } = ctx;
  if (mode === 'favorites') return pages(ctx, 'favorites', item => favoriteNote(ctx, item));
  const restricted = (item, field) => mode === 'public' && !isPublic(item, field);
  await pages(ctx, 'moods', item => restricted(item, 'ugc_right') ? exclude() : moodNote(ctx, item, uid));
  await pages(ctx, 'blogs', item => {
    if ((item.owner_uin && String(item.owner_uin) !== uid) || (item.uin && String(item.uin) !== uid) ||
        restricted(item, 'artype')) return exclude();
    return blogNote(ctx, item, uid);
  });
  await pages(ctx, 'albums', async album => {
    if (!album.id || (album.ownerUin && String(album.ownerUin) !== uid) ||
        restricted(album, 'priv') || Number(album.allowAccess) === 0) return exclude();
    await pages(ctx, 'photos', async (photo, data) => {
      if ((data.topic?.id && data.topic.id !== album.id) || (photo.albumId && photo.albumId !== album.id) ||
          restricted({ ...album, ...data.topic, ...photo }, 'priv')) return exclude();
      const [url] = pictures([photo]);
      if (!url) throw new Error('照片地址不可用。');
      const key = photo.picKey || photo.lloc || photo.sloc || new URL(url).pathname;
      const id = await stableId('photo-' + uid + '-', album.id + '/' + key);
      const title = (album.name || 'QQ空间相册') + ' · ' + (photo.name || photo.uploadTime || photo.uploadtime || key);
      ctx.add({ id, title: titleOf(title, 'QQ空间照片'), author: album.ownerName || uid,
        source: site + uid + '/photo/' + encodeURIComponent(album.id) + '/' + encodeURIComponent(key),
        text: photo.desc || photo.description || '', images: [url], tags: ['相册'] });
    }, album);
  });
}
