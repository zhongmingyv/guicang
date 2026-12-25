import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { archivedNotes, recognizeNote, normalizeOcr } from '../ocr.mjs';
import { createOcrEngine } from '../ocr-engine.mjs';
import { createSearch, searchScope } from '../bot-search.mjs';
import { saveNote, BOT_FOLDERS } from '../bot-notes.mjs';
import { createHistory } from '../archive-history.mjs';

function setup(t, protectedFolders = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guicang-ocr-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const vault = path.join(dir, '测试笔记库');
  const settings = { Vault: vault, ClawBotSearch: { [vault]: { ProtectedFolders: protectedFolders } } };
  fs.mkdirSync(vault);
  function write(relative, data) {
    const file = path.join(vault, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
    return file;
  }
  function note(body, folder = '知乎/收藏', props = 'source_plugin: 知乎\nsource_id: id') {
    return write(folder + '/归档.md', ('\uFEFF---\ntitle: 归档\n' + props + '\n---\n\n# 归档\n\n' + body).replace(/\n/g, '\r\n'));
  }
  return { vault, dir, settings, write, note };
}
const read = file => fs.readFileSync(file, 'utf8');

test('归档图片按内容去重，识别文字追加一次，保留换行和手工修改', async t => {
  const { settings, write, note } = setup(t);
  const scope = await searchScope(settings);
  write('知乎/附件/id-123/图 1.png', 'abc');
  write('知乎/附件/id-123/图2.jpg', 'abc');
  const file = note('正文\n![](../../附件/id-123/图%201.png)\n![[知乎/附件/id-123/图2.jpg|200]]', '知乎/收藏/分类');
  let calls = 0;
  const engine = { recognize() { calls++; return '归 仓 图 片 搜 索 OCR 2026\n![链接](https://example.org)\n<script>'; } };
  const original = read(file);
  assert.equal((await recognizeNote({ scope, file, engine })).added, 1);
  const result = read(file);
  assert.ok(result.startsWith(original));
  assert.match(result, /> 归仓图片搜索 OCR 2026\r\n> \\!\\\[链接/);
  assert.doesNotMatch(result, /<script>|(?<!\r)\n/);
  fs.appendFileSync(file, '\r\n补充原文');
  assert.equal((await recognizeNote({ scope, file, engine })).added, 0);
  assert.equal(calls, 1);
  assert.equal(read(file), result + '\r\n补充原文');
});

test('真实机器人保存模板和账号目录均能识别，旧小红书可补识别，跨笔记复用同图结果', async t => {
  const { vault, settings, write, note } = setup(t);
  const scope = await searchScope(settings);
  const files = [];
  const load = () => Buffer.from('89504e470d0a1a0a', 'hex');
  for (const channel of Object.keys(BOT_FOLDERS)) {
    const saved = await saveNote({ id: 'id1', items: [{ type: 'image', load }] }, vault, channel);
    files.push(saved.file);
  }
  files.push((await saveNote({ id: 'id2', items: [{ type: 'image', load }] }, vault, 'qqbot', 'a'.repeat(24))).file);
  write('小红书/附件/test-123/1.png', load());
  files.push(note('![[小红书/附件/test-123/1.png]]', '小红书/收藏', 'xiaohongshu_id: test'));
  let calls = 0;
  const cache = new Map(), engine = { recognize() { calls++; return '识别结果'; } };
  for await (const file of archivedNotes(scope)) await recognizeNote({ scope, file, engine, cache });
  for (const file of files) assert.match(read(file), /> 识别结果/);
  assert.equal(calls, 1);
});

test('历史补识别跳过保护范围、手写笔记、链接别名、远程图片、越界路径和非图片', async t => {
  const { settings, vault, write, note } = setup(t, ['知乎/收藏/私人', '知乎/附件/保密']);
  const scope = await searchScope(settings);
  const original = write('知乎/附件/保密/1.png', '私密');
  const img = write('知乎/附件/id/1.png', '公开');
  fs.linkSync(original, path.join(path.dirname(img), '别名.jpg'));
  fs.symlinkSync(path.dirname(original), path.join(path.dirname(img), '跳转'), 'junction');
  write('私人/附件/img/1.png', '其他来源');
  const hidden = note('![](../../附件/id/1.png)', '知乎/收藏/私人');
  const hand = write('知乎/收藏/手写.md', '![](../附件/id/1.png)');
  write('私人/日记.md', '# 普通笔记');
  const file = note(['![](../附件/保密/1.png)', '![](../附件/id/别名.jpg)', '![](../附件/id/跳转/1.png)',
    '![](https://example.org/1.png)', '![](../../私人/附件/img/1.png)', '![[私人/附件/img/1.png]]',
    '![](../附件/id/1.mp4)', '![](../附件/id/1.svg)', '![](../附件/id/%ZZ.jpg)'].join('\n'));
  const seen = [], engine = { recognize(bytes) { seen.push(bytes); return '误识别'; } };
  const scanned = [];
  for await (const item of archivedNotes(scope)) {
    scanned.push(item);
    await recognizeNote({ scope, file: item, engine });
  }
  assert.deepEqual(scanned.sort(), [hand, file].sort());
  await recognizeNote({ scope, file: hidden, engine });
  assert.deepEqual(seen, []);
  for (const item of [file, hidden, hand]) assert.doesNotMatch(read(item), /guicang-ocr/);
  assert.ok(fs.existsSync(vault));
});

test('搜索能查到补全文笔记末尾的识别文字，原文链接保留，隐藏标记和转发卡片不参与匹配', async t => {
  const { settings, write, note } = setup(t);
  const scope = await searchScope(settings);
  write('飞书/附件/id-全文/1.png', '截图');
  const file = note('这是正文\n![](../附件/id-全文/1.png)\n\n---\n\n## 飞书 收到的消息\n\n转发卡片',
    '飞书/收藏', 'source_plugin: 飞书\nsource_id: id\nsource: https://example.org\nclip_plugin: 知乎');
  await recognizeNote({ scope, file, engine: { recognize: () => '关 键 词 A_B' } });
  const search = createSearch({ botId: 'b', userId: 'u' }, () => settings, () => false);
  const ask = async text => (await search({ sender: 'u', direct: true, botId: 'b', items: [{ type: 'text', text }] })).text;
  assert.match(await ask('查关键词'), /找到 1 篇/);
  const reply = await ask('1');
  assert.match(reply, /https:\/\/example.org[\s\S]*这是正文[\s\S]*关键词 A_B/);
  assert.doesNotMatch(reply, /guicang-ocr|!note|转发卡片/);
  assert.match(await ask('查 guicang-ocr'), /没有找到/);
  settings.ClawBotSearch[settings.Vault].ProtectedFolders.push('飞书');
  assert.match(await ask('查 关键词'), /没有找到/);
});

test('无文字和坏图不写入空块，单张失败不影响下一张，识别期间编辑或取消不写入', async t => {
  const { settings, write, note } = setup(t);
  const scope = await searchScope(settings);
  for (const name of ['bad', 'empty', 'ok']) write('知乎/附件/id/' + name + '.png', name);
  const file = note('![](../附件/id/bad.png)\n![](../附件/id/empty.png)\n![](../附件/id/ok.png)');
  const engine = { recognize(bytes) {
    if (String(bytes) === 'bad') throw new Error('image');
    return String(bytes) === 'ok' ? '结果' : '\n ';
  } };
  assert.deepEqual(await recognizeNote({ file, scope, engine }), { added: 1, failed: 1, skipped: 1 });
  assert.match(read(file), /图片 3 识别文字/);
  const saved = note('![](../附件/id/ok.png)');
  const raw = read(saved);
  await assert.rejects(recognizeNote({ file: saved, scope, engine, check: () => { throw new Error('取消'); } }), /取消/);
  assert.equal(read(saved), raw);
  await recognizeNote({ file: saved, scope, engine: { recognize() { fs.appendFileSync(saved, '用户编辑'); return '识别完毕'; } } });
  assert.equal(read(saved), raw + '用户编辑');
});

test('大段 OCR 结果不影响重新建立归档索引时统计原附件', async t => {
  const { settings, note, write, vault } = setup(t);
  const file = note('![](../附件/id-123/1.png)');
  write('知乎/附件/id-123/1.png', '截图');
  await recognizeNote({ scope: await searchScope(settings), file, engine: { recognize: () => '测试'.repeat(30000) } });
  const history = createHistory(':memory:', (root, plugin) => path.join(root, plugin.name));
  t.after(() => history.close());
  const plugin = { key: 'zhihu', name: '知乎' }, library = { id: 'test', root: vault };
  await history.ensure(library, [plugin]);
  assert.deepEqual(history.list(library, plugin, 1)[0].attachments, ['知乎/附件/id-123/1.png']);
});

test('未支持的系统明确报告不可用，无需任何在线服务', async () => {
  const engine = createOcrEngine('unsupported');
  await assert.rejects(engine.probe(), { code: 'OCR_UNAVAILABLE' });
  engine.close();
});

test('Windows 实机 OCR 组件和桌面工作进程在隔离笔记库处理新图、补识别及重启恢复', {
  skip: process.platform !== 'win32' || !fs.existsSync(new URL('../ocr-windows.exe', import.meta.url)), timeout: 45000
}, async t => {
  const children = new Set();
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const exit = once(child, 'exit');
      child.kill();
      await exit;
    }
  });
  const { dir, settings, vault, write, note } = setup(t);
  const engine = createOcrEngine();
  let language;
  try { language = await engine.probe(); }
  catch { return t.skip('此系统未提供 Windows OCR'); }
  finally { engine.close(); }
  const state = path.join(dir, 'state');
  fs.mkdirSync(state);
  for (const name of ['ocr-worker.mjs', 'ocr-engine.mjs', 'ocr.mjs', 'ocr-windows.exe', 'desktop-platform.mjs', 'bot-search.mjs', 'archive-history.mjs'])
    fs.copyFileSync(new URL('../' + name, import.meta.url), path.join(dir, name));
  const persist = () => fs.writeFileSync(path.join(state, 'settings.json'), JSON.stringify(settings));
  persist();
  const image = write('知乎/附件/id/1.png', '');
  execFileSync('powershell.exe', ['-NoProfile', '-Command', [
    'Add-Type -AssemblyName System.Drawing',
    '$bmp = [Drawing.Bitmap]::new(900,10500)',
    '$g = [Drawing.Graphics]::FromImage($bmp)',
    '$g.Clear([Drawing.Color]::White)',
    "$f = [Drawing.Font]::new('Microsoft YaHei', 32)",
    "$g.DrawString('归仓图片搜索 OCR 2026',$f,[Drawing.Brushes]::Black,40,30)",
    "$g.DrawString('中间文字不能重复 123456',$f,[Drawing.Brushes]::Black,40,3870)",
    "$g.DrawString('最后一行 本地笔记 Windows',$f,[Drawing.Brushes]::Black,40,10240)",
    '$bmp.Save($env:TEST_IMAGE,[Drawing.Imaging.ImageFormat]::Png)',
    '$g.Dispose();$bmp.Dispose();$f.Dispose()'
  ].join(';')], { env: { ...process.env, TEST_IMAGE: image }, windowsHide: true });
  const file = note('![](../附件/id/1.png)');
  const saved = note('![](../../附件/id/1.png)', '知乎/收藏/新归档');
  const worker = spawn(process.execPath, ['ocr-worker.mjs', '--desktop'], { cwd: dir, windowsHide: true });
  children.add(worker);
  const exited = once(worker, 'exit');
  const replies = [];
  createInterface({ input: worker.stdout }).on('line', data => replies.push(JSON.parse(data)));
  const send = (type, args = {}) => worker.stdin.write(Buffer.from(JSON.stringify({ type, vault, ...args })).toString('base64') + '\n');
  async function waitFor(predicate) {
    for (let i = 0; i < 200 && worker.exitCode === null; i++) {
      if (predicate()) return;
      await delay(50);
    }
    assert.fail('工作进程超时 ' + JSON.stringify(replies));
  }
  send('saved', { file: saved });
  send('history', { vault: vault + '已切换' });
  await waitFor(() => replies.some(r => r.message.includes('已切换')));
  assert.doesNotMatch(read(saved), /guicang-ocr/);
  settings.AutoOcr = true;
  persist();
  const interrupted = spawn(process.execPath, ['ocr-worker.mjs', '--desktop'], { cwd: dir, windowsHide: true });
  children.add(interrupted);
  const interruptedExit = once(interrupted, 'exit');
  const pending = note('![](../../附件/id/1.png)', '知乎/收藏/待处理');
  interrupted.stdin.end(Buffer.from(JSON.stringify({ type: 'saved', file: pending, vault })).toString('base64') + '\n');
  assert.equal((await interruptedExit)[0], 0);
  assert.doesNotMatch(read(pending), /guicang-ocr/);
  send('resume');
  await waitFor(() => read(pending).includes('guicang-ocr'));
  send('saved', { file: saved });
  await waitFor(() => read(saved).includes('guicang-ocr'));
  assert.doesNotMatch(read(file), /guicang-ocr/);
  settings.AutoOcr = false;
  persist();
  send('disable');
  send('history');
  send('cancel');
  await waitFor(() => replies.some(r => r.message.startsWith('补识别已停止')));
  assert.doesNotMatch(read(file), /guicang-ocr/);
  send('history');
  await waitFor(() => replies.some(r => r.type === 'done' && r.message.includes('补识别完成')));
  if (/^zh-Hans/.test(language)) {
    const actual = normalizeOcr(read(file));
    assert.match(actual, /归仓图片搜索[\s\S]*中间文字不能重复[\s\S]*最后一行/);
    assert.equal(actual.match(/中间文字不能重复/g).length, 1);
  }
  assert.equal(read(saved).match(/guicang-ocr:v1/g).length, 1);
  assert.doesNotMatch(JSON.stringify(replies), /归仓图片搜索|本地笔记|\.png|\.md/);
  worker.stdin.end();
  assert.equal((await exited)[0], 0);
});
