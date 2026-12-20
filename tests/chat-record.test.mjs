import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { crc32, deflateRawSync } from 'node:zlib';
import { saveMessage, splitChatRecord } from '../clawbot.mjs';
import { startArchive } from '../archive.mjs';

function archive(files) {
  const data = [], directory = [];
  let offset = 0;
  for (const [key, value] of Object.entries(files)) {
    const name = Buffer.from(key), raw = Buffer.from(value), content = deflateRawSync(raw);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x800, 6);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(crc32(raw), 14);
    header.writeUInt32LE(content.length, 18);
    header.writeUInt32LE(raw.length, 22);
    header.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    header.copy(entry, 6, 4);
    entry.writeUInt32LE(offset, 42);
    data.push(header, name, content);
    directory.push(entry, name);
    offset += header.length + name.length + content.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...data, ...directory, end]);
}

async function receive(t, text, attachments = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guicang-chat-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const vault = path.join(root, 'test-vault');
  const zip = archive({ ...attachments, '聊天记录.txt': text });
  const file_item = { file_name: '聊天记录_20261220.zip', media: { full_url: 'https://example.org/chat.zip' } };
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response(zip));
  const result = await saveMessage({ item_list: [{ type: 4, file_item, msg_id: '12345678901234567890' }] }, vault);
  mock.mock.restore();
  return { ...result, root, vault };
}

const record = (name, content) => '·' + name + '\n2026年12月05日 21:07\n' + content;
const link = 'https://mp.weixin.qq.com/s/article?id=1&key=test';
const read = file => fs.readFileSync(file, 'utf8');

test('嵌套聊天记录只拆实际消息，不拆正文项目符号，不额外生成合集', async t => {
  const text = '\uFEFF·[聊天记录]\n\n' + record('甲', '一段文字\n·项目符号') + '\n\n' +
    record('乙', '[聊天记录]') + '\n\n    ' + record('丙', '[图片] 测试.jpg').replaceAll('\n', '\n    ') +
    '\n\n' + record('丁', '[文件] 附件.txt') + '\n\n' + record('戊', '[视频] 缺失.mp4');
  const { entries, reply, vault } = await receive(t, text.replaceAll('\n', '\r\n'),
    { '附件/附件.txt': '文件内容', '附件/测试.jpg': '图片内容' });
  assert.equal(entries.length, 4);
  assert.equal(fs.readdirSync(path.join(vault, 'ClawBot', '收藏')).length, 4);
  assert.match(read(entries[0].file), /·项目符号/);
  assert.match(read(entries[1].file), /丙.*21:07/);
  assert.match(read(entries[1].file), /!\[\]\(\.\.\/附件\/12345678901234567890-0002\/测试.jpg\)/);
  assert.equal(read(path.join(vault, 'ClawBot', '附件', '12345678901234567890-0003', '附件.txt')), '文件内容');
  assert.match(read(entries[3].file), /没有附带/);
  assert.match(reply, /缺失.mp4/);
});

test('普通网页卡片、抖音分享文案和视频号分别排队，普通文字不自动打开未知链接', async t => {
  const text = ['[链接] 示例文章\nhttps://example.org/article', '复制打开抖音 https://v.douyin.com/abc/',
    '[视频号] 视频简介 https://weixin.qq.com/sph/example', '备注 https://example.org/memo', '[链接] 本地 https://127.0.0.1/page']
    .map(body => record('甲', body)).join('\n\n');
  const { entries } = await receive(t, text);
  assert.deepEqual(entries.map(item => item.clip?.mode), ['article', 'page', 'channels', undefined, undefined]);
  assert.deepEqual(entries.slice(0, 3).map(item => item.clip.plugin), ['wechat', 'douyin', 'wechat']);
  assert.equal(splitChatRecord(text).length, 5);
});

test('同标题同链接的两条消息可分别领取，逆序补全文也不会串写或丢失发送人', async t => {
  const title = '如何用103美元在6天内注册一个美国公司？';
  const text = ['甲', '乙'].map(name => record(name, '[链接] ' + title + link)).join('\n\n');
  const { root, vault, entries, reply } = await receive(t, text);
  assert.match(reply, /2 篇笔记/);
  assert.deepEqual(entries.map(item => item.title), [title, title]);
  assert.notEqual(entries[0].file, entries[1].file);
  const settingsFile = path.join(root, 'settings.json');
  const plugin = { id: 'b'.repeat(32), key: 'wechat', name: '微信' };
  const server = await startArchive({ plugins: [plugin], settingsFile, port: 0 });
  try {
    fs.writeFileSync(settingsFile, JSON.stringify({ Vault: vault }));
    const jobs = path.join(root, 'clawbot', 'clips');
    fs.mkdirSync(jobs, { recursive: true });
    for (const { clip } of entries) fs.writeFileSync(path.join(jobs, clip.id + '.json'), JSON.stringify(clip));
    async function post(route, data = {}) {
      const response = await fetch('http://127.0.0.1:' + server.port + route, { method: 'POST',
        headers: { origin: 'chrome-extension://' + plugin.id, 'content-type': 'application/json' }, body: JSON.stringify(data) });
      const answer = await response.json();
      assert.equal(response.status, 200, answer.error);
      return answer;
    }
    const tasks = [(await post('/clip/next')).task, (await post('/clip/next')).task];
    assert.notEqual(tasks[0].token, tasks[1].token);
    assert.equal((await post('/clip/next')).task, null);
    for (const task of tasks.reverse()) {
      const { token } = await post('/clip/start', { token: task.token, id: task.noteId, source: task.url, title, author: '文章作者' });
      await post('/archive/' + token + '/finish', { body: '正文 ' + task.token });
    }
    for (const { clip, file } of entries) {
      const body = read(file);
      assert.ok(body.includes('正文 ' + clip.id));
      assert.ok(body.includes('forwarded_by: "' + clip.record.author + '"'));
      assert.ok(body.includes('source_id: "' + clip.id + '"'));
      assert.ok(body.includes(link));
      assert.ok(body.includes('21:07'));
    }
  } finally { await server.close(); }
});
