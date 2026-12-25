import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { stage, sources } from '../scripts/stage.mjs';
import { syncBookmarks } from '../runtime/mac-bookmarks.mjs';
import { createDesktopPlatform } from '../../desktop-platform.mjs';

const project = fileURLToPath(new URL('../../', import.meta.url));
const read = file => fs.readFileSync(file, 'utf8');
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'guicang-mac-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function prepare(t) {
  const root = fixture(t);
  const runtime = path.join(root, '归仓.app', 'Contents', 'Resources', 'runtime');
  fs.mkdirSync(path.dirname(runtime), { recursive: true });
  stage(runtime);
  return { root, runtime };
}

test('Mac 资源清单涵盖所有扩展、图标和本地导入，不包含本机笔记、账号、状态或 Windows 程序', t => {
  const { root, runtime } = prepare(t);
  const host = createDesktopPlatform({ platform: 'darwin', home: root, resourceRoot: runtime });
  const catalog = read(path.join(project, 'macos/Sources/Guicang/Catalog.swift'));
  const all = fs.readdirSync(runtime, { recursive: true });
  assert.ok(!all.some(f => /(^|[\\/])(state|node_modules|.*\.exe|.*\.dat|.*\.sqlite|.*\.log|settings\.json|account\.json|.*\.md)$/i.test(f)));
  const defined = Array.from(read(path.join(runtime, 'edge.mjs')).matchAll(/\{ key: '(\w+)', name: /g), m => m[1]);
  assert.deepEqual(defined.sort(), [...sources].sort());
  for (const key of [...sources, 'clawbot', 'dingtalk', 'wecom', 'qqbot', 'feishu', 'bookmarks']) {
    assert.ok(catalog.includes('Entry("' + key + '"'));
    assert.ok(fs.existsSync(path.join(runtime, 'logos', key + '.png')));
  }
  for (const name of all.filter(f => f.endsWith('.mjs'))) {
    for (const [, file] of read(path.join(runtime, name)).matchAll(/(?:from |import\()['"]\.\/([^'"]+\.mjs)['"]/g))
      assert.ok(fs.existsSync(path.join(runtime, file)), file);
  }
  for (const key of sources) {
    const copy = host.extensionDirectory(key);
    assert.ok(copy.startsWith(host.stateDirectory + path.sep));
    const manifest = JSON.parse(read(path.join(copy, 'manifest.json')));
    assert.ok(manifest.key);
    for (const item of manifest.content_scripts ?? []) {
      for (const script of item.js) assert.ok(fs.existsSync(path.join(copy, script)), key + '/' + script);
    }
  }
  assert.throws(() => stage(runtime));
  assert.equal(fs.existsSync(path.join(runtime, 'state')), false);
});

test('在临时应用包中启动浏览器、OCR、五个机器人及书签入口，关闭输入后全部退出', t => {
  const { runtime, root } = prepare(t);
  const commands = [['clawbot.mjs', '--desktop'], ['edge.mjs', '--desktop'], ['ocr-worker.mjs', '--desktop'],
    ['mac-bookmarks.mjs'], ...['feishu', 'dingtalk', 'qqbot', 'wecom'].map(id => ['bot-worker.mjs', id])];
  for (const args of commands) {
    const result = spawnSync(process.execPath, args, { cwd: runtime, input: '', windowsHide: true,
      timeout: 8000, encoding: 'utf8', env: { ...process.env, HOME: root, USERPROFILE: root } });
    assert.equal(result.status, 0, args[0] + ': ' + result.stderr);
  }
  const state = process.platform === 'darwin' ? path.join(root, 'Library/Application Support/Guicang/state') : path.join(runtime, 'state');
  assert.ok(fs.existsSync(path.join(state, 'clawbot')));
});

test('Mac 书签读取两个临时配置，过滤非网页链接，重复同步保留无关笔记', async t => {
  const home = fixture(t), vault = path.join(home, '笔记库');
  fs.mkdirSync(vault);
  for (const dir of ['Google/Chrome/Default', 'Microsoft Edge/Profile 2']) {
    const profile = path.join(home, 'Library/Application Support', dir);
    fs.mkdirSync(profile, { recursive: true });
    fs.writeFileSync(path.join(profile, 'Bookmarks'), JSON.stringify({ roots: { bookmark_bar: { children: [
      { type: 'url', name: '浏览器[测试]', url: 'https://example.org' },
      { type: 'url', name: '忽略', url: 'file:///private' }
    ] } } }));
  }
  assert.deepEqual(await syncBookmarks(vault, home), { notes: 2, links: 2 });
  const chrome = path.join(vault, '浏览器书签/Chrome 书签.md');
  const before = fs.statSync(chrome).mtimeMs;
  assert.match(read(chrome), /https:\/\/example.org/);
  assert.doesNotMatch(read(chrome), /file:|忽略/);
  await syncBookmarks(vault, home);
  assert.equal(fs.statSync(chrome).mtimeMs, before);
  fs.writeFileSync(chrome, '手写内容');
  await assert.rejects(syncBookmarks(vault, home), /conflict/);
  assert.equal(read(chrome), '手写内容');
});
