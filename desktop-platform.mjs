// 后台进程统一从这里取得资源、可写目录和系统工具。与桌面宿主的 IDesktopPlatform 约定一致。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const resources = path.dirname(fileURLToPath(import.meta.url));

// Windows QQ 浏览器的顶层 exe 是启动器。按版本号选取实际的 Chromium 程序。
function qqBinary(binary) {
  const directory = path.dirname(binary);
  const versions = fs.readdirSync(directory).filter(name => /^\d+(?:\.\d+){3}$/.test(name) &&
    fs.existsSync(path.join(directory, name, 'QQBrowser.exe')) && fs.existsSync(path.join(directory, name, 'chrome.dll')))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  return versions.length ? path.join(directory, versions[0], 'QQBrowser.exe') : binary;
}

// Node 22 在 Windows 中文目录下使用 cpSync 可能异常退出。只复制普通目录和文件。
export function copyTree(source, target) {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name), to = path.join(target, entry.name);
    if (entry.isDirectory()) copyTree(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
  }
}

export function createDesktopPlatform({ platform = process.platform, resourceRoot = resources,
  home = os.homedir(), env = process.env, runSync = spawnSync } = {}) {
  const windows = platform === 'win32', mac = platform === 'darwin';
  // macOS 签名包不能改写。源码运行和隔离测试沿用所在目录，避免碰到安装版的实际配置。
  const bundle = mac && /\.app\/Contents\//i.test(resourceRoot.replaceAll('\\', '/') + '/');
  const support = path.join(home, 'Library', 'Application Support');
  const dataRoot = bundle ? path.join(support, 'Guicang') : resourceRoot;
  const stateDirectory = path.join(dataRoot, 'state');
  return Object.freeze({
    resourceRoot, dataRoot, stateDirectory,
    obsidianIndex: path.join(mac ? support : env.APPDATA ?? '', 'obsidian', 'obsidian.json'),
    // Windows 侧原有归档 ID 使用小写路径。Mac 卷可能区分大小写，对 realpath 保留原样。
    vaultKey: value => windows ? value.toLowerCase() : value,
    ffmpeg: windows ? 'ffmpeg.exe' : 'ffmpeg',
    ocrBinary: windows ? 'ocr-windows.exe' : mac ? 'ocr-macos' : null,
    ocrUnavailable: windows ? '本机 OCR 不可用，请检查归仓识别组件和 Windows 的语言识别包。' : '本机 OCR 组件不可用。',
    extensionDirectory(key) {
      const source = path.join(resourceRoot, key + '-extension');
      if (!bundle) return source;
      const target = path.join(stateDirectory, 'extensions', key);
      copyTree(source, target);
      return target;
    },
    chromiumBinary(browser, binary) {
      return windows && browser === 'qq' ? qqBinary(binary) : binary;
    },
    firefoxArgs(profile, port) {
      // Windows 启动器必须等待实际浏览器退出。其他平台直接启动浏览器程序。
      return [...(windows ? ['-wait-for-browser'] : []), '-no-remote', '-profile', profile,
        '--remote-debugging-port=' + port, 'about:blank'];
    },
    stopFirefox(child) {
      if (child.exitCode !== null || child.signalCode || !Number.isSafeInteger(child.pid) || child.pid <= 0) return;
      if (windows) runSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      else child.kill();
    }
  });
}

export const desktop = createDesktopPlatform();
