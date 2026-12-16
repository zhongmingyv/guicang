import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extensionId } from '../archive.mjs';
import { parts } from '../extension-common/profile.js';
import { crawl as qzone } from '../qzone-extension/capture.js';
import { crawl as weibo, articleId } from '../weibo-extension/capture.js';

const uid = '12345678';
const image = 'https://example.qpic.cn/test.jpg';
const post = (mid, type = 0) => ({ user: { idstr: uid }, mid, visible: { type }, text_raw: '微博 ' + mid });

async function collect(crawl, mode, responses) {
  const notes = new Map(), requests = [], warnings = [];
  let skipped = 0;
  await crawl({ uid, mode, paused: () => false, has: id => notes.has(id), exclude: () => skipped++,
    section: (_, work) => work(() => {}), warn: text => warnings.push(text),
    add: note => notes.set(note.id, note),
    read(type, args) {
      requests.push({ type, ...args });
      const data = responses[type];
      if (!data) throw new Error('意外请求 ' + type);
      return typeof data === 'function' ? data(args) : data;
    } });
  assert.deepEqual(warnings, []);
  return { notes: [...notes.values()], requests, skipped };
}

test('两个扩展有独立的来源标识，并使用当前的公共队列文件', () => {
  const ids = new Set();
  const file = name => new URL('../' + name, import.meta.url);
  for (const key of ['qzone', 'weibo']) {
    ids.add(extensionId(file(key + '-extension/manifest.json')));
    for (const asset of ['profile.js', 'queue.js', 'queue.html', 'queue.css', 'launch.js', 'launch.html', 'article.js']) {
      assert.deepEqual(readFileSync(file(key + '-extension/' + asset)), readFileSync(file('extension-common/' + asset)));
    }
  }
  assert.equal(ids.size, 2);
});

test('QQ 空间按实际条数翻页，只展开公开说说和公开相册', async () => {
  const result = await collect(qzone, 'public', {
    moods: ({ start }) => ({ total: 3, msglist: start ? [{ tid: 'c', ugc_right: 1, uin: uid, has_more_con: 1, pictotal: 1 }] :
      [{ tid: 'a', ugc_right: 4 }, { tid: 'b', ugc_right: 1, uin: 888888, content: '非本人' }] }),
    mood: { content: '说说全文', tid: 'c' }, pictures: { imageUrls: [image] },
    blogs: { list: [{ blogId: 11, artype: 2 }, { blogId: 12 }], totalNum: 2 },
    albums: { albumList: [{ id: 'private', priv: 4, allowAccess: 1 }, { id: 'open', priv: 1 }], albumsInUser: 2 },
    photos: { photoList: [{ picKey: 'photo', url: image }], totalInAlbum: 1 }
  });
  assert.equal(result.skipped, 5);
  assert.equal(result.notes.length, 2);
  assert.equal(result.notes[0].text, '说说全文');
  assert.deepEqual(result.notes[0].images, [image]);
  assert.deepEqual(result.requests.filter(r => r.type === 'moods').map(r => r.start), [0, 2]);
  assert.deepEqual(result.requests.filter(r => r.type === 'photos').map(r => r.album), ['open']);
});

test('自己的 QQ 空间可读本人发布内容，收藏独立翻页并优先原图', async () => {
  const mine = await collect(qzone, 'mine', { moods: { total: 1, msglist: [{ tid: 'test', ugc_right: 64, content: '自己的说说' }] },
    blogs: { totalNum: 0 }, albums: { albumsInUser: 0 } });
  assert.equal(mine.notes.length, 1);
  const fav = await collect(qzone, 'favorites', {
    favorites: ({ start }) => ({ total_num: 2, fav_list: [{ fav_id: start + 1, abstract: '内容',
      img_list: ['https://example.qpic.cn/small.jpg'], origin_img_list: [image, 'https://qpic.cn.example.org/invalid.jpg'] }] })
  });
  assert.deepEqual(fav.requests.map(r => r.start), [0, 1]);
  assert.equal(fav.notes.length, 2);
  assert.deepEqual(fav.notes[0].images, [image]);
});

test('微博按游标翻页，去掉置顶重复、非本人及受限内容，保留长文和原图', async () => {
  const img = 'https://wx2.sinaimg.cn/large/id.jpg';
  const long = { ...post('123'), mblogid: 'AbCd', isLongText: true,
    pic_ids: ['pic'], pic_infos: { pic: { largest: { url: img } } } };
  const result = await collect(weibo, 'public', {
    posts: ({ cursor }) => cursor ? { list: [long, post('124'), post('125', 1)], since_id: 0 } :
      { list: [long, { ...post('126'), user: { id: 42 } }], since_id: 'next' },
    full: { longTextContent: '长微博的完整正文' },
    articles: { list: [] }, wall: { photo_wall: [{ mid: '123' }], since_id: 0 }
  });
  assert.equal(result.skipped, 2);
  assert.deepEqual(result.notes.map(n => n.id), ['post-123', 'post-124']);
  assert.equal(result.notes[0].text, '长微博的完整正文');
  assert.deepEqual(result.notes[0].images, [img]);
  assert.deepEqual(result.requests.filter(r => r.type === 'full').map(r => r.mid), ['AbCd']);
  assert.equal(articleId({ page_info: { object_id: '1022:230940123456789' } }), '230940123456789');
});

test('微博收藏不查询他人主页，自己的微博仍核对作者', async () => {
  const fav = await collect(weibo, 'favorites', { favorites: ({ number }) => number === 1 ?
    [{ status: { ...post('10'), user: { id: 124 } } }] : [] });
  assert.deepEqual(fav.requests.map(r => r.type), ['favorites', 'favorites']);
  assert.equal(fav.notes[0].author, '124');
  const mine = await collect(weibo, 'mine', { posts: { list: [post('11', 1), { ...post('12'), user: { id: 456 } }], since_id: 0 },
    articles: { list: [] }, wall: { list: [] } });
  assert.deepEqual(mine.notes.map(n => n.id), ['post-11']);
});

test('两站遇到重复页均停止，不把缺页当成读取完成', async () => {
  await assert.rejects(collect(weibo, 'favorites', { favorites: [post('11')] }), /重复/);
  await assert.rejects(collect(qzone, 'favorites', { favorites: { fav_list: [{ id: 11, abstract: '内容' }] } }), /重复/);
});

test('超长图集按 25 张拆分，续篇使用本地图片序号和稳定编号', () => {
  const images = Array.from({ length: 51 }, (_, i) => image + '?n=' + i);
  const notes = parts({ id: 'a', title: '图集', text: '[正文]' + '\uFFFC'.repeat(51) + '尾注', images });
  assert.deepEqual(notes.map(n => n.id), ['a', 'a-p2', 'a-p3']);
  assert.deepEqual(notes.flatMap(n => n.images), images);
  assert.match(notes[0].markdown, /\\\[正文\\\]/);
  assert.match(notes[2].markdown, /^<<cm-image:0>>\s*尾注$/);
  assert.ok(notes.every(n => !n.markdown.includes('<<cm-image:25>>')));
});
