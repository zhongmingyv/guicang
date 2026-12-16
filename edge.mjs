import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import net from 'node:net';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { extensionId, startArchive } from './archive.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const state = path.join(root, 'state');
const lockPath = path.join(state, 'edge.lock');
const extension = path.resolve(root, '..', 'resume-capture', 'extension');
const bundled = [
  { key: 'xhs', name: '小红书', tag: '小红书', home: 'https://www.xiaohongshu.com/explore' },
  { key: 'douyin', name: '抖音', tag: '抖音', home: 'https://www.douyin.com/' },
  { key: 'bilibili', name: '哔哩哔哩', tag: '哔哩哔哩', home: 'https://www.bilibili.com/' },
  { key: 'wechat', name: '微信文件传输助手', tag: '微信', home: 'https://filehelper.weixin.qq.com/' },
  { key: 'zhihu', name: '知乎', tag: '知乎', home: 'https://www.zhihu.com/collections/mine' },
  { key: 'csdn', name: 'CSDN', tag: 'CSDN', home: 'https://i.csdn.net/#/user-center/collection-list?type=1' },
  { key: 'tieba', name: '百度贴吧', tag: '百度贴吧', home: 'https://tieba.baidu.com/' },
  { key: 'qzone', name: 'QQ空间', tag: 'QQ空间', home: 'https://user.qzone.qq.com/', assets: ['profile.js'] },
  { key: 'weibo', name: '微博', tag: '微博', home: 'https://weibo.com/', assets: ['profile.js'] }
];
const [argument, version, initialPlatform] = process.argv.slice(2);
const names = { edge: 'Microsoft Edge', chrome: 'Chrome for Testing', firefox: 'Firefox' };
const sessions = new Map();
const pending = new Map();
const preferredBrowsers = new Map();
const firefoxOrigins = new Map();
const commands = readline.createInterface({ input: process.stdin });
let archive, plugins, locked = false, inputClosed = false, finishing = false;

process.stdout.on('error', error => {
  if (error.code !== 'EPIPE') process.exitCode = 1;
});

function report(type, message, browser) {
  if (!process.stdout.destroyed) process.stdout.write(JSON.stringify({ type, message, browser }) + '\n');
}

function browserBuild(binary) {
  if (!fs.existsSync(binary)) return '';
  const result = spawnSync(binary, ['--version'], { windowsHide: true, encoding: 'utf8', timeout: 6000 });
  if (result.status !== 0) return '';
  return result.stdout.match(/\d+\.\d+\.\d+/)?.[0] ?? '';
}

async function matchingDriver(version) {
  if (!/^\d+(?:\.\d+){3}$/.test(version ?? '')) throw new Error('无法识别当前 Edge 版本。');
  const build = version.split('.').slice(0, 3).join('.');
  const previous = path.resolve(root, '..', 'resume-capture', 'edge-runtime', 'driver', 'msedgedriver.exe');
  const directory = path.join(state, 'webdriver', version);
  const cached = path.join(directory, 'msedgedriver.exe');
  if (browserBuild(cached) === build) return cached;
  if (browserBuild(previous) === build) return previous;

  report('status', '正在下载与 Edge ' + version + ' 匹配的微软驱动…', 'edge');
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
  if (!response.ok || value?.error) throw new Error(value?.message ?? ('WebDriver HTTP ' + response.status));
  return value;
}

async function connectBidi(url, timeout = 15000) {
  const target = new URL(url);
  if (target.protocol !== 'ws:' || !['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname))
    throw new Error('浏览器未提供本机扩展安装通道。');
  const socket = new WebSocket(target);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.close(); reject(new Error('等待浏览器连接超时。')); }, timeout);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('无法连接本机浏览器。')); }, { once: true });
  });
  let sequence = 0;
  const responses = new Map();
  socket.addEventListener('close', () => {
    for (const reply of responses.values()) reply(null);
  });
  socket.addEventListener('message', ({ data }) => {
    const response = JSON.parse(data);
    responses.get(response.id)?.(response);
  });
  return {
    close: () => socket.close(),
    command(method, params = {}) {
      if (socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error('浏览器已关闭。'));
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        const timer = setTimeout(() => {
          responses.delete(id);
          reject(new Error('等待浏览器响应超时。'));
        }, 15000);
        responses.set(id, response => {
          clearTimeout(timer);
          responses.delete(id);
          if (response?.type === 'success') resolve(response.result);
          else reject(new Error(response?.message ?? '浏览器连接已关闭。'));
        });
        socket.send(JSON.stringify({ id, method, params }));
      });
    }
  };
}

async function install(command, source) {
  const { extension } = await command('webExtension.install', { extensionData: { type: 'path', path: source } });
  return extension;
}

function prepareArchiveExtensions() {
  const shared = path.join(root, 'extension-common');
  return bundled.map(plugin => {
    const directory = path.join(root, plugin.key + '-extension');
    for (const asset of ['queue.html', 'queue.css', 'queue.js', 'launch.html', 'launch.js', 'article.js', ...(plugin.assets ?? [])])
      fs.copyFileSync(path.join(shared, asset), path.join(directory, asset));
    const id = extensionId(path.join(directory, 'manifest.json'));
    return { ...plugin, directory, id, queue: 'chrome-extension://' + id + '/queue.html' };
  });
}

async function waitForBrowser(process, connect) {
  let startError;
  process.once('error', error => { startError = error; });
  for (let attempt = 0; attempt < 45; attempt++) {
    if (startError) throw startError;
    if (process.exitCode !== null) break;
    const ready = await connect().catch(() => null);
    if (ready) return ready;
    await delay(200);
  }
  throw new Error('浏览器或驱动未能启动。');
}

async function startChromium(browser, binary, version) {
  const edge = browser === 'edge';
  const driverBinary = edge ? await matchingDriver(version) : path.join(
    path.dirname(path.dirname(binary)), path.basename(path.dirname(binary)).replace(/^chrome-/, 'chromedriver-'), 'chromedriver.exe'
  );
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const driver = spawn(driverBinary, [`--port=${port}`], { windowsHide: true, stdio: 'ignore' });
  let sessionPath, bidi;
  async function close() {
    bidi?.close();
    if (sessionPath) await call(base, 'DELETE', sessionPath, undefined, 6000).catch(() => {});
    if (driver.exitCode === null) driver.kill();
  }
  try {
    await waitForBrowser(driver, async () => (await call(base, 'GET', '/status', undefined, 800))?.ready);
    const session = await call(base, 'POST', '/session', { capabilities: { alwaysMatch: {
      browserName: edge ? 'MicrosoftEdge' : 'chrome', webSocketUrl: true,
      [edge ? 'ms:edgeOptions' : 'goog:chromeOptions']: {
        binary,
        args: ['--user-data-dir=' + path.join(state, browser + '-profile'), '--remote-debugging-pipe',
          '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check']
      }
    } } });
    sessionPath = '/session/' + session.sessionId;
    bidi = await connectBidi(session.capabilities?.webSocketUrl);
    const execute = (script, args = []) => call(base, 'POST', sessionPath + '/execute/async', { args, script });
    await call(base, 'POST', sessionPath + '/url', { url: (edge ? 'edge' : 'chrome') + '://extensions/' });
    const developerMode = await execute(
      'const done = arguments[arguments.length - 1];' +
      'chrome.developerPrivate.getProfileConfiguration(config => {' +
      'if (config.inDeveloperMode) return done(true);' +
      'chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:true}, () => done(!chrome.runtime.lastError));});'
    );
    if (!developerMode) throw new Error('无法在独立配置中启用开发人员模式。');
    const extra = edge && fs.existsSync(path.join(extension, 'manifest.json')) ? [await install(bidi.command, extension)] : [];
    for (const plugin of plugins) {
      if (await install(bidi.command, plugin.directory) !== plugin.id) throw new Error(plugin.name + '扩展的标识不匹配。');
    }
    const installed = await execute(
      'const done = arguments[arguments.length - 1], ids = arguments[0];' +
      'chrome.developerPrivate.getExtensionsInfo({includeDisabled:true,includeTerminated:true}, entries => {' +
      'done(ids.every(id => entries.some(entry => entry.id === id && entry.state === "ENABLED")));});',
      [[...extra, ...plugins.map(plugin => plugin.id)]]
    );
    if (!installed) throw new Error('未确认所有扩展均已启用。');
    return { command: bidi.command, plugins, close };
  } catch (error) {
    await close();
    throw error;
  }
}

function firefoxExtensions(profile) {
  const idsFile = path.join(profile, 'archive-extension-uuids.json');
  let previous = {};
  if (fs.existsSync(idsFile)) previous = JSON.parse(fs.readFileSync(idsFile, 'utf8'));
  // Firefox 的扩展地址使用配置文件中的 UUID，归档服务只接受这些已知地址。
  const uuids = {};
  const copies = plugins.map(plugin => {
    const addon = plugin.key + '@edge-obsidian.local';
    const uuid = previous[addon] || randomUUID();
    uuids[addon] = uuid;
    const directory = path.join(state, 'firefox-extensions', plugin.key);
    fs.cpSync(plugin.directory, directory, { recursive: true });
    const manifestFile = path.join(directory, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    delete manifest.key;
    manifest.browser_specific_settings = { gecko: { id: addon } };
    fs.writeFileSync(manifestFile, JSON.stringify(manifest));
    const origin = 'moz-extension://' + uuid;
    return { ...plugin, addon, directory, origin, queue: origin + '/queue.html' };
  });
  fs.writeFileSync(idsFile + '.tmp', JSON.stringify(uuids));
  fs.renameSync(idsFile + '.tmp', idsFile);
  fs.writeFileSync(path.join(profile, 'user.js'),
    'user_pref("extensions.webextensions.uuids", ' + JSON.stringify(JSON.stringify(uuids)) + ');\n' +
    'user_pref("browser.aboutwelcome.enabled", false);\n' +
    'user_pref("browser.shell.checkDefaultBrowser", false);\n');
  return copies;
}

async function startFirefox(binary) {
  const profile = path.join(state, 'firefox-profile');
  fs.mkdirSync(profile, { recursive: true });
  const copies = firefoxExtensions(profile);
  const port = await freePort();
  // 新版 Firefox 需要此开关才能通过 BiDi 打开扩展自己的归档页，只传给工具的独立实例。
  // Windows 的 firefox.exe 是启动器，默认拉起浏览器后立即退出；-wait-for-browser 让它与浏览器同生命周期。
  const firefox = spawn(binary, ['-wait-for-browser', '-no-remote', '-profile', profile, `--remote-debugging-port=${port}`, 'about:blank'],
    { windowsHide: true, stdio: 'ignore', env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } });
  let bidi;
  async function close() {
    if (bidi) {
      await bidi.command('browser.close').catch(() => {});
      bidi.close();
    }
    if (firefox.exitCode === null) {
      for (let attempt = 0; attempt < 10 && firefox.exitCode === null; attempt++) await delay(100);
      // 只结束启动器会留下浏览器并占用配置，因此结束整个进程树。
      if (firefox.exitCode === null) spawnSync('taskkill.exe', ['/PID', String(firefox.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    }
  }
  try {
    bidi = await waitForBrowser(firefox, () => connectBidi(`ws://127.0.0.1:${port}/session`, 650));
    await bidi.command('session.new', { capabilities: {} });
    for (const plugin of copies) {
      if (await install(bidi.command, plugin.directory) !== plugin.addon) throw new Error(plugin.name + '扩展的标识不匹配。');
    }
    return { command: bidi.command, plugins: copies, close };
  } catch (error) {
    await close();
    throw error;
  }
}

function isQueue(tab, plugin) {
  return tab.url === plugin.queue || tab.url.startsWith(plugin.queue + '?');
}

async function openScheduledTab(plugin) {
  const preferred = preferredBrowsers.get(plugin.key);
  const order = new Set([preferred, ...sessions.keys()]);
  for (const browser of order) {
    const session = sessions.get(browser);
    if (!session) continue;
    const queue = session.plugins.find(candidate => candidate.key === plugin.key);
    const { contexts } = await session.command('browsingContext.getTree', { maxDepth: 0 }).catch(() => ({ contexts: [] }));
    const dashboard = contexts.find(tab => isQueue(tab, queue));
    if (!dashboard) continue;
    try {
      await session.command('script.evaluate', { target: { context: dashboard.context },
        expression: "window.dispatchEvent(new Event('archive-schedule-due'))", awaitPromise: false });
      return true;
    } catch { /* the tab may have closed while dispatching */ }
  }
  return false;
}

async function showPlatform(browser, session, key) {
  const { command, plugins } = session;
  const { contexts } = await command('browsingContext.getTree', { maxDepth: 0 });
  let first = !session.opened ? contexts[0]?.context : undefined;
  function navigate(context, url) {
    return command('browsingContext.navigate', { context, url, wait: 'none' });
  }
  if (!key) {
    for (const plugin of plugins) {
      if (contexts.some(tab => isQueue(tab, plugin))) continue;
      const context = first ?? (await command('browsingContext.create', { type: 'tab', background: true })).context;
      first = undefined;
      await navigate(context, plugin.queue);
    }
    session.opened = true;
    return;
  }

  const plugin = plugins.find(candidate => candidate.key === key);
  const queue = contexts.find(tab => isQueue(tab, plugin));
  const page = contexts.find(tab => {
    try { return new URL(tab.url).hostname === new URL(plugin.home).hostname; } catch { return false; }
  });
  if (queue || page) {
    if (!queue) {
      const tab = await command('browsingContext.create', { type: 'tab', referenceContext: page.context, background: true });
      await navigate(tab.context, plugin.queue);
    }
    await command('browsingContext.activate', { context: (page ?? queue).context });
  } else {
    const window = first ?? (await command('browsingContext.create', { type: 'window' })).context;
    await navigate(window, plugin.queue);
    const tab = await command('browsingContext.create', { type: 'tab', referenceContext: window });
    await navigate(tab.context, plugin.home);
    await command('browsingContext.activate', { context: tab.context });
  }
  session.opened = true;
  preferredBrowsers.set(key, browser);
}

async function finishIfIdle() {
  if (!inputClosed || pending.size || sessions.size || finishing) return;
  finishing = true;
  if (archive) await (await archive.catch(() => null))?.close();
  if (locked && readLock()?.pid === process.pid) fs.rmSync(lockPath, { force: true });
  process.stdin.destroy();
}

async function watchSession(browser, session) {
  for (;;) {
    await delay(2500);
    const { contexts } = await session.command('browsingContext.getTree', { maxDepth: 0 }).catch(() => ({ contexts: [] }));
    if (!contexts.length) break;
  }
  session.closing = session.close();
  await session.closing;
  if (sessions.get(browser) === session) sessions.delete(browser);
  if (browser === 'firefox') for (const plugin of session.plugins) firefoxOrigins.delete(plugin.origin);
  report('closed', names[browser] + ' 窗口已关闭，可再次打开。', browser);
  await finishIfIdle();
}

async function launch({ browser, binary, version, platform }) {
  if (!fs.existsSync(binary ?? '')) throw new Error('没有找到浏览器程序。');
  if (!locked) {
    if (!takeLock()) throw new Error('上一收藏大师会话仍在运行，请先关闭它的浏览器窗口。');
    locked = true;
  }
  plugins ??= prepareArchiveExtensions();
  let session = sessions.get(browser);
  if (session?.closing) {
    await session.closing;
    session = null;
  }
  if (!session) {
    report('status', '正在准备 ' + names[browser] + ' 的扩展…', browser);
    session = browser === 'firefox' ? await startFirefox(binary) : await startChromium(browser, binary, version);
    if (!archive) {
      archive = startArchive({ plugins, settingsFile: path.join(state, 'settings.json'), report,
        resolveOrigin: origin => firefoxOrigins.get(origin), openScheduledTab });
      archive.catch(() => { archive = null; });
    }
    try { await archive; }
    catch (error) { await session.close(); throw error; }
    sessions.set(browser, session);
    if (browser === 'firefox') for (const plugin of session.plugins) firefoxOrigins.set(plugin.origin, plugin.id);
    watchSession(browser, session).catch(error => report('error', names[browser] + '：' + error.message, browser));
  }
  await showPlatform(browser, session, platform);
  report('ready', names[browser] + ' 的收藏扩展已启用。', browser);
}

function enqueue(request) {
  const { browser, platform } = request;
  if (!Object.hasOwn(names, browser) || (platform && !bundled.some(plugin => plugin.key === platform))) return;
  const task = (pending.get(browser) ?? Promise.resolve()).then(() => launch(request)).catch(error => {
    report('error', names[browser] + ' 启动未完成。' + error.message.split('\n')[0], browser);
    if (argument !== '--desktop') process.exitCode = 1;
  }).finally(() => {
    if (pending.get(browser) === task) pending.delete(browser);
    return finishIfIdle();
  });
  pending.set(browser, task);
}

commands.on('line', line => {
  if (argument === '--desktop') {
    try { enqueue(JSON.parse(Buffer.from(line.trim(), 'base64').toString('utf8'))); }
    catch { report('error', '未能读取浏览器启动请求。'); }
    return;
  }
  const platform = /^open ([a-z]+)$/.exec(line.trim())?.[1];
  if (platform) enqueue({ browser: 'edge', binary: argument, version, platform });
});
commands.on('close', () => {
  inputClosed = true;
  finishIfIdle().catch(console.error);
});
if (argument !== '--desktop') enqueue({ browser: 'edge', binary: argument, version, platform: initialPlatform });
