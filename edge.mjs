import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { extensionId, startArchive } from './archive.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const state = path.join(root, 'state');
const profile = path.join(state, 'edge-profile');
const lockPath = path.join(state, 'edge.lock');
const extension = path.resolve(root, '..', 'resume-capture', 'extension');
const bundled = [
  { key: 'xhs', name: '小红书', tag: '小红书' },
  { key: 'douyin', name: '抖音', tag: '抖音' },
  { key: 'bilibili', name: '哔哩哔哩', tag: '哔哩哔哩' }
];
const [edge, version] = process.argv.slice(2);

process.stdout.on('error', error => {
  if (error.code !== 'EPIPE') process.exitCode = 1;
});

function report(type, message) {
  if (!process.stdout.destroyed) process.stdout.write(JSON.stringify({ type, message }) + '\n');
}

function browserBuild(binary) {
  if (!fs.existsSync(binary)) return '';
  const result = spawnSync(binary, ['--version'], { windowsHide: true, encoding: 'utf8', timeout: 6000 });
  if (result.status !== 0) return '';
  return result.stdout.match(/\d+\.\d+\.\d+/)?.[0] ?? '';
}

async function matchingDriver() {
  if (!/^\d+(?:\.\d+){3}$/.test(version ?? '')) throw new Error('无法识别当前 Edge 版本。');
  const build = version.split('.').slice(0, 3).join('.');
  const previous = path.resolve(root, '..', 'resume-capture', 'edge-runtime', 'driver', 'msedgedriver.exe');
  const directory = path.join(state, 'webdriver', version);
  const cached = path.join(directory, 'msedgedriver.exe');
  if (browserBuild(cached) === build) return cached;
  if (browserBuild(previous) === build) return previous;

  report('status', '正在下载与 Edge ' + version + ' 匹配的微软驱动…');
  fs.mkdirSync(directory, { recursive: true });
  const platforms = { x64: 'win64', arm64: 'arm64', ia32: 'win32' };
  const platform = platforms[process.arch];
  if (!platform) throw new Error('当前 Windows 架构没有匹配的 Edge 驱动。');
  const archive = path.join(directory, 'driver.zip');
  try {
    const response = await fetch(`https://msedgedriver.microsoft.com/${version}/edgedriver_${platform}.zip`, {
      signal: AbortSignal.timeout(45000)
    });
    if (!response.ok || !response.body) throw new Error('下载微软 Edge 驱动失败，HTTP ' + response.status + '。');
    await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(archive));
    const extract = spawnSync('tar.exe', ['-xf', archive, '-C', directory], { windowsHide: true, encoding: 'utf8', timeout: 20000 });
    if (extract.status !== 0 || browserBuild(cached) !== build) throw new Error('驱动解压失败或版本不匹配。');
    return cached;
  } finally {
    fs.rmSync(archive, { force: true });
  }
}

function readLock() {
  try { return JSON.parse(fs.readFileSync(lockPath, 'utf8')); }
  catch { return null; }
}

function running(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
}

function takeLock() {
  fs.mkdirSync(state, { recursive: true });
  const previous = readLock();
  if (running(previous?.pid)) return false;
  if (previous || (fs.existsSync(lockPath) && Date.now() - fs.statSync(lockPath).mtimeMs > 10000)) {
    fs.rmSync(lockPath, { force: true });
  }
  try {
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid }), { flag: 'wx' });
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  }
}

async function freePort() {
  const socket = net.createServer();
  await new Promise((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = socket.address();
  await new Promise((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
  return port;
}

async function call(base, method, endpoint, parameters, timeout = 25000) {
  const response = await fetch(base + endpoint, {
    method, signal: AbortSignal.timeout(timeout), headers: { 'Content-Type': 'application/json' },
    body: parameters === undefined ? undefined : JSON.stringify(parameters)
  });
  const { value } = await response.json();
  if (!response.ok || value?.error) throw new Error(value?.message ?? ('Edge WebDriver HTTP ' + response.status));
  return value;
}

function browserCommand(url, method, params) {
  const socket = new WebSocket(url);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('等待 Edge 响应超时。')), 15000);
    function finish(error, result) {
      clearTimeout(timer);
      socket.close();
      if (error) reject(error);
      else resolve(result);
    }
    socket.addEventListener('error', () => finish(new Error('无法连接本机 Edge。')), { once: true });
    socket.addEventListener('open', () => socket.send(JSON.stringify({
      id: 1, method, params
    })), { once: true });
    socket.addEventListener('message', ({ data }) => {
      const response = JSON.parse(data);
      if (response.id !== 1) return;
      if (response.type === 'success') finish(null, response.result);
      else finish(new Error(response.message ?? 'Edge 未完成操作。'));
    });
  });
}

async function install(url, source) {
  const result = await browserCommand(url, 'webExtension.install', { extensionData: { type: 'path', path: source } });
  if (!/^[a-p]{32}$/.test(result?.extension ?? '')) throw new Error('Edge 未返回扩展 ID。');
  return result.extension;
}

function prepareArchiveExtensions() {
  const shared = path.join(root, 'extension-common');
  return bundled.map(plugin => {
    const directory = path.join(root, plugin.key + '-extension');
    for (const asset of ['queue.html', 'queue.css', 'queue.js', 'launch.html', 'launch.js'])
      fs.copyFileSync(path.join(shared, asset), path.join(directory, asset));
    const id = extensionId(path.join(directory, 'manifest.json'));
    return { ...plugin, directory, id, queue: 'chrome-extension://' + id + '/queue.html' };
  });
}

async function main() {
  if (!fs.existsSync(edge ?? '')) throw new Error('没有找到 Microsoft Edge。');
  const manifestPath = path.join(extension, 'manifest.json');
  if (!fs.existsSync(manifestPath)) throw new Error('没有找到简历扩展目录。');
  if (!takeLock()) {
    report('existing', '应用的 Edge 会话正在运行或启动中。');
    return;
  }

  let driver, base, sessionPath, archive;
  try {
    const plugins = prepareArchiveExtensions();
    const driverBinary = await matchingDriver();
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    driver = spawn(driverBinary, [`--port=${port}`], { windowsHide: true, stdio: 'ignore' });
    let startError;
    driver.once('error', error => { startError = error; });
    let ready = false;
    for (let attempt = 0; attempt < 30; attempt++) {
      if (startError) throw startError;
      if (driver.exitCode !== null) break;
      try { if ((await call(base, 'GET', '/status', undefined, 800))?.ready) { ready = true; break; } }
      catch { /* the driver is starting */ }
      await delay(200);
    }
    if (!ready) throw new Error('微软 Edge 驱动未能启动。');

    report('status', '正在打开独立的 Edge 配置…');
    const session = await call(base, 'POST', '/session', { capabilities: { alwaysMatch: {
      browserName: 'MicrosoftEdge', webSocketUrl: true, 'ms:edgeOptions': {
        binary: edge,
        args: ['--user-data-dir=' + profile, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check']
      }
    } } });
    sessionPath = '/session/' + session.sessionId;
    const socketUrl = session.capabilities?.webSocketUrl;
    const socket = socketUrl ? new URL(socketUrl) : null;
    if (!socket || socket.protocol !== 'ws:' || !['127.0.0.1', 'localhost', '[::1]'].includes(socket.hostname))
      throw new Error('Edge 未提供本机扩展安装通道。');
    await call(base, 'POST', sessionPath + '/url', { url: 'edge://extensions/' });
    const developerMode = await call(base, 'POST', sessionPath + '/execute/async', { args: [], script:
      'const done = arguments[arguments.length - 1];' +
      'chrome.developerPrivate.getProfileConfiguration(config => {' +
      'if (config.inDeveloperMode) return done(true);' +
      'chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:true}, () => done(!chrome.runtime.lastError));});'
    });
    if (!developerMode) throw new Error('无法在应用的独立 Edge 配置中启用开发人员模式。');
    const resumeId = await install(socketUrl, extension);
    for (const plugin of plugins) {
      if (await install(socketUrl, plugin.directory) !== plugin.id) throw new Error(plugin.name + '扩展的标识与桌面工具不匹配。');
    }
    const installed = await call(base, 'POST', sessionPath + '/execute/async', { args: [[resumeId, ...plugins.map(plugin => plugin.id)]], script:
      'const done = arguments[arguments.length - 1], ids = arguments[0];' +
      'chrome.developerPrivate.getExtensionsInfo({includeDisabled:true,includeTerminated:true}, entries => {' +
      'done(ids.every(id => entries.some(entry => entry.id === id && entry.state === "ENABLED")));});'
    });
    if (!installed) throw new Error('Edge 未确认所有扩展均已启用。');
    archive = await startArchive({ plugins, settingsFile: path.join(state, 'settings.json'), report,
      async openScheduledTab(plugin) {
        const queueUrl = plugin.queue;
        const { contexts } = await browserCommand(socketUrl, 'browsingContext.getTree', { maxDepth: 0 });
        const dashboard = contexts.find(tab => tab.url === queueUrl || tab.url.startsWith(queueUrl + '?'));
        if (dashboard) {
          await browserCommand(socketUrl, 'script.evaluate', { target: { context: dashboard.context },
            expression: "window.dispatchEvent(new Event('archive-schedule-due'))", awaitPromise: false }).catch(() => {});
          return;
        }
        const { context } = await browserCommand(socketUrl, 'browsingContext.create', { type: 'tab', background: true });
        try {
          await browserCommand(socketUrl, 'browsingContext.navigate', { context,
            url: queueUrl, wait: 'none' });
        } catch (error) {
          await browserCommand(socketUrl, 'browsingContext.close', { context }).catch(() => {});
          throw error;
        }
      }
    });
    await call(base, 'POST', sessionPath + '/url', { url: plugins[0].queue });
    for (const plugin of plugins.slice(1)) {
      const tab = await call(base, 'POST', sessionPath + '/window/new', { type: 'tab' });
      await call(base, 'POST', sessionPath + '/window', { handle: tab.handle });
      await call(base, 'POST', sessionPath + '/url', { url: plugin.queue });
    }
    report('ready', plugins.map(plugin => plugin.name).join('、') + '和简历扩展已启用。');

    for (;;) {
      await delay(4000);
      try { if (!(await call(base, 'GET', sessionPath + '/window/handles', undefined, 5000)).length) break; }
      catch { break; }
    }
    report('closed', 'Edge 窗口已关闭，可再次打开。');
  } finally {
    if (archive) await archive.close();
    if (sessionPath) {
      try { await call(base, 'DELETE', sessionPath, undefined, 6000); } catch { /* already closed */ }
    }
    if (driver && driver.exitCode === null) driver.kill();
    if (readLock()?.pid === process.pid) fs.rmSync(lockPath, { force: true });
  }
}

main().catch(error => {
  report('error', error.name === 'TimeoutError'
    ? '等待 Edge 响应超时。如果已有独立 Edge 窗口，请关闭后重试。'
    : 'Edge 启动失败。' + error.message.split('\n')[0]);
  process.exitCode = 1;
});
