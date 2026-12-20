import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { channelsReply, clipTarget, saveMessage } from '../clawbot.mjs';
import { channelPage, platform } from '../wechat-extension/platform.js';

const share = 'https://weixin.qq.com/sph/example123';
const media = 'https://finder.video.qq.com/251/20304/stodownload?example';
const title = '测试视频';
const note = () => ({ source: share, kind: 'link', title, video: true, tags: [] });

test('视频号转发卡片优先保留分享地址，并交给微信扩展检查视频', async t => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'guicang-channels-'));
  t.after(() => fs.rmSync(vault, { recursive: true, force: true }));
  const text = '发送者\n2026年12月05日 21:07\n[视频号] 测试视频 https://example.org\n' + share;
  const result = await saveMessage({ item_list: [{ type: 1, text_item: { text } }] }, vault);
  assert.equal(result.clip.plugin, 'wechat');
  assert.equal(result.clip.mode, 'channels');
  assert.equal(result.clip.video, true);
  assert.equal(result.clip.url, share);
  assert.ok(fs.readFileSync(result.file, 'utf8').includes(share));
  assert.match(result.reply, /正在检查视频号/);
  assert.equal(clipTarget('https://weixin.qq.com.example.org/sph/abc'), null);
  assert.equal(clipTarget('https://mp.weixin.qq.com/s/abc').mode, 'article');
});

function browser(t, snapshot) {
  let closed = false;
  globalThis.chrome = {
    tabs: { create: async () => ({ id: 1 }), get: async () => ({ url: 'https://channels.weixin.qq.com/feed' }),
      remove: async () => { closed = true; } },
    scripting: { executeScript: async () => [{ result: snapshot }] }
  };
  t.after(() => { delete globalThis.chrome; assert.ok(closed); });
}

test('扫码观看页仅有 img.video-player，不把封面当作视频，也不反复重试', async t => {
  const snapshot = vm.runInNewContext('(' + channelPage + ')()', {
    location: new URL('https://channels.weixin.qq.com/feed'),
    document: { querySelector: selector => selector.includes('qr-code-image') ? {} :
      selector.includes('img.video-player') ? { src: media } : null }
  });
  assert.equal(snapshot.src, undefined);
  browser(t, snapshot);
  await assert.rejects(platform.expand(note()), error => {
    assert.equal(error.retry, false);
    assert.match(channelsReply({ ok: false, error: error.message }), /未保存视频.*扫码/);
    return true;
  });
});

test('仅在写入视频后报告成功，拒绝封面、部分内容和非腾讯域名', async t => {
  browser(t, { src: media, author: '测试作者' });
  const detail = await platform.expand(note());
  assert.equal(detail.author, '测试作者');
  const bytes = Buffer.from('000000186674797069736f6d0000020069736f6d6d703432', 'hex');
  const request = globalThis.fetch;
  t.after(() => { globalThis.fetch = request; });
  globalThis.fetch = async () => new Response(bytes, { headers: { 'Content-Type': 'video/mp4' } });
  const file = await platform.fetchFile(detail.file);
  assert.equal(file.type, 'video/mp4');
  assert.equal(file.size, bytes.length);
  await assert.rejects(platform.fetchFile({ ...detail.file, url: 'https://video.qq.com.example.org/file' }));
  globalThis.fetch = async () => new Response(bytes, { status: 206, headers: { 'Content-Type': 'video/mp4', 'Content-Range': 'bytes 0-23/300' } });
  await assert.rejects(platform.fetchFile(detail.file));
  globalThis.fetch = async () => new Response('jpeg', { headers: { 'Content-Type': 'image/jpg' } });
  await assert.rejects(platform.fetchFile(detail.file));
  assert.match(channelsReply({ ok: true, video: false }), /未保存视频/);
  assert.match(channelsReply({ ok: true, video: true, title }), /视频已保存/);
});
