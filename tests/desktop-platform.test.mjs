import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createDesktopPlatform } from '../desktop-platform.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '归仓 platform-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('Windows 后台沿用原路径、工具名称和 Firefox 进程管理参数', t => {
  const root = fixture(t), calls = [];
  const host = createDesktopPlatform({ platform: 'win32', resourceRoot: root, env: { APPDATA: root },
    runSync: (...args) => calls.push(args) });
  assert.equal(host.stateDirectory, path.join(root, 'state'));
  assert.equal(host.dataRoot, root);
  assert.equal(host.obsidianIndex, path.join(root, 'obsidian', 'obsidian.json'));
  assert.equal(host.extensionDirectory('xhs'), path.join(root, 'xhs-extension'));
  assert.equal(host.vaultKey('D:/Notes'), 'd:/notes');
  assert.equal(host.ffmpeg, 'ffmpeg.exe');
  assert.equal(host.ocrBinary, 'ocr-windows.exe');
  assert.deepEqual(host.firefoxArgs(root, 5432), [
    '-wait-for-browser', '-no-remote', '-profile', root, '--remote-debugging-port=5432', 'about:blank'
  ]);
  host.stopFirefox({ pid: 123, exitCode: 0 });
  host.stopFirefox({ pid: 0, exitCode: null });
  host.stopFirefox({ pid: 123, exitCode: null });
  assert.deepEqual(calls, [['taskkill.exe', ['/PID', '123', '/T', '/F'], { windowsHide: true, stdio: 'ignore' }]]);
});

test('QQ 浏览器选择版本号最高且文件完整的内核，其他浏览器路径保持原样', t => {
  const root = fixture(t);
  const host = createDesktopPlatform({ platform: 'win32', resourceRoot: root });
  const binary = path.join(root, 'QQBrowser.exe');
  assert.equal(host.chromiumBinary('qq', binary), binary);
  for (const name of ['1.2.9.7', '1.2.10.0', '99.2.0.0']) {
    fs.mkdirSync(path.join(root, name));
    fs.writeFileSync(path.join(root, name, 'QQBrowser.exe'), '');
    if (!name.startsWith('99')) fs.writeFileSync(path.join(root, name, 'chrome.dll'), '');
  }
  assert.equal(host.chromiumBinary('qq', binary), path.join(root, '1.2.10.0', 'QQBrowser.exe'));
  assert.equal(host.chromiumBinary('edge', binary), binary);
});

test('模拟 macOS 应用包，将配置和可变扩展放到用户数据目录，不覆盖签名资源', t => {
  const root = fixture(t);
  const resourceRoot = path.join(root, '归仓.app', 'Contents', 'Resources');
  const original = path.join(resourceRoot, 'xhs-extension');
  fs.mkdirSync(original, { recursive: true });
  fs.writeFileSync(path.join(original, 'queue.js'), 'original');
  const host = createDesktopPlatform({ platform: 'darwin', resourceRoot, home: root, runSync: () => assert.fail() });
  const support = path.join(root, 'Library', 'Application Support');
  assert.equal(host.stateDirectory, path.join(support, 'Guicang', 'state'));
  assert.equal(host.obsidianIndex, path.join(support, 'obsidian', 'obsidian.json'));
  assert.equal(host.vaultKey('/Notes'), '/Notes');
  assert.equal(host.ffmpeg, 'ffmpeg');
  assert.equal(host.ocrBinary, 'ocr-macos');
  const dir = host.extensionDirectory('xhs');
  assert.equal(dir, path.join(host.stateDirectory, 'extensions', 'xhs'));
  assert.equal(fs.readFileSync(path.join(dir, 'queue.js'), 'utf8'), 'original');
  fs.writeFileSync(path.join(dir, 'queue.js'), 'changed');
  assert.equal(fs.readFileSync(path.join(original, 'queue.js'), 'utf8'), 'original');
  assert.equal(fs.existsSync(path.join(resourceRoot, 'state')), false);
  assert.equal(host.firefoxArgs('test', 5432).includes('-wait-for-browser'), false);
  let stopped = 0;
  host.stopFirefox({ pid: 123, exitCode: null, kill: () => stopped++ });
  assert.equal(stopped, 1);
});

test('Windows 桌面接口可独立编译，兼容旧版凭据、收件箱、书签、启动与更新配置', {
  skip: process.platform !== 'win32'
}, t => {
  const root = fixture(t);
  const compiler = ['Framework64', 'Framework'].map(dir =>
    path.join(process.env.WINDIR, 'Microsoft.NET', dir, 'v4.0.30319', 'csc.exe')).find(file => fs.existsSync(file));
  const exe = path.join(root, 'DesktopTests.exe');
  const options = { cwd: fileURLToPath(new URL('../', import.meta.url)), windowsHide: true, timeout: 30000, encoding: 'utf8' };
  execFileSync(compiler, ['-nologo', '-target:exe', '-codepage:65001', '-out:' + exe,
    '-r:System.Web.Extensions.dll', '-r:System.Security.dll', 'DesktopPlatform.cs', 'WindowsPlatform.cs',
    'Updater.cs', 'Bookmarks.cs', path.join('tests', 'WindowsPlatformTests.cs')], options);
  execFileSync(exe, [root], options);
});
