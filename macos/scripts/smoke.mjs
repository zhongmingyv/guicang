// 在真正打包的 Mac 程序内运行，使用空的 HOME。不开浏览器，不连接任何机器人。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

assert.equal(process.platform, 'darwin');
const contents = path.resolve(process.argv[2], 'Contents');
const runtime = path.join(contents, 'Resources', 'runtime');
const node = path.join(contents, 'Helpers', 'node');
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'guicang-smoke-')));
const state = path.join(home, 'Library/Application Support/Guicang/state');
const options = { cwd: runtime, input: '', timeout: 60000, encoding: 'utf8',
  env: { HOME: home, PATH: '/usr/bin:/bin', TMPDIR: os.tmpdir(), LANG: 'en_US.UTF-8' } };
const run = (...argv) => execFileSync(node, argv, options);
try {
  const actual = run('--input-type=module', '-e',
    "import {desktop} from './desktop-platform.mjs'; process.stdout.write(desktop.stateDirectory)");
  assert.equal(actual, state);
  assert.equal(fs.existsSync(path.join(runtime, 'state')), false);
  fs.mkdirSync(state, { recursive: true });
  const vault = path.join(home, '测试库');
  fs.mkdirSync(vault);
  fs.writeFileSync(path.join(state, 'settings.json'), JSON.stringify({ Vault: vault, AutoOcr: false }));
  const check = async () => {
    const { desktop } = await import('./desktop-platform.mjs');
    const { createOcrEngine } = await import('./ocr-engine.mjs');
    const fs = await import('node:fs');
    const assert = (await import('node:assert/strict')).default;
    for (const id of ['feishu', 'dingtalk', 'qqbot', 'wecom']) await import('./bot-' + id + '.mjs');
    await import('qrcode');
    await import('silk-wasm');
    for (const folder of fs.readdirSync('.').filter(n => n.endsWith('-extension'))) {
      const path = desktop.extensionDirectory(folder.slice(0, -'-extension'.length));
      assert.ok(path.startsWith(desktop.stateDirectory + '/'));
      assert.ok(fs.existsSync(path + '/manifest.json'));
    }
    const engine = createOcrEngine();
    try {
      assert.ok(await engine.probe());
      const text = await engine.recognize(fs.readFileSync('logos/clawbot.png'));
      assert.equal(typeof text, 'string');
    } finally { engine.close(); }
  };
  run('--input-type=module', '-e', 'await (' + check.toString() + ')()');
  for (const worker of ['edge.mjs', 'clawbot.mjs', 'ocr-worker.mjs', 'mac-bookmarks.mjs']) run(worker, '--desktop');
  for (const channel of ['qqbot', 'feishu', 'wecom', 'dingtalk']) run('bot-worker.mjs', channel);
  assert.equal(fs.existsSync(path.join(runtime, 'state')), false);
  console.log('应用包路径、扩展副本、后台进程、依赖和 Vision OCR 检查通过。');
} finally { fs.rmSync(home, { recursive: true, force: true }); }
