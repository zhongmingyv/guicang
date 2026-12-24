import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import net from 'node:net';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { extensionId, startArchive } from './archive.mjs';
import { watchLogins } from './login.mjs';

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
  { key: 'toutiao', name: '今日头条', tag: '今日头条', home: 'https://www.toutiao.com/' },
  { key: 'yuque', name: '语雀', tag: '语雀', home: 'https://www.yuque.com/dashboard' },
  { key: 'yinxiang', name: '印象笔记', tag: '印象笔记', home: 'https://web.yinxiang.com/' },
  { key: 'youdao', name: '有道云笔记', tag: '有道云笔记', home: 'https://note.youdao.com/web/' },
  { key: 'notion', name: 'Notion', tag: 'Notion', home: 'https://www.notion.so/my-integrations', assets: ['note-api.js'], api: true },
  { key: 'siyuan', name: '思源笔记', tag: '思源笔记', home: 'http://127.0.0.1:6806/', assets: ['note-api.js'], api: true },
  { key: 'qzone', name: 'QQ空间', tag: 'QQ空间', home: 'https://user.qzone.qq.com/', assets: ['profile.js'] },
  { key: 'weibo', name: '微博', tag: '微博', home: 'https://weibo.com/', assets: ['profile.js'] }
];
const [argument, version, initialPlatform] = process.argv.slice(2);
const names = { edge: 'Microsoft Edge', chrome: 'Chrome for Testing', firefox: 'Firefox', qq: 'QQ浏览器' };
const sessions = new Map();
const pending = new Map();
const preferredBrowsers = new Map();
const firefoxOrigins = new Map();
const commands = readline.createInterface({ input: process.stdin });
let archive, plugins, stopLogins, locked = false, inputClosed = false, finishing = false;

process.stdout.on('error', error => {
  if (error.code !== 'EPIPE') process.exitCode = 1;
});

function report(type, message, browser) {
  if (!process.stdout.destroyed) process.stdout.write(JSON.stringify({ type, message, browser }) + '\n');
}

// QQ浏览器是 Chromium 内核：安装目录下的 QQBrowser.exe 只是启动器，真正的程序在版本号子目录里。
function qqBinary(binary) {
  const directory = path.dirname(binary);
  const versions = fs.readdirSync(directory).filter(name => /^\d+(?:\.\d+){3}$/.test(name) &&
    fs.existsSync(path.join(directory, name, 'QQBrowser.exe')) && fs.existsSync(path.join(directory, name, 'chrome.dll')))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  return versions.length ? path.join(directory, versions[0], 'QQBrowser.exe') : binary;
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
    for (const asset of ['queue.html', 'queue.css', 'queue.js', 'launch.html', 'launch.js', 'article.js', 'markdown.js',
      'icon16.png', 'icon32.png', 'icon48.png', 'icon128.png', ...(plugin.assets ?? [])])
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

// Chromium 内核浏览器（Edge、Chrome for Testing、QQ浏览器）不再需要 WebDriver 驱动：
// 直接以 --remote-debugging-pipe 启动浏览器，通过它自带的调试协议（CDP）加载扩展、管理标签页。
// 对外提供与 Firefox BiDi 相同的 command(method, params) 接口，只实现本工具用到的几个命令。
function connectPipe(child) {
  const output = child.stdio[3], input = child.stdio[4];
  let buffer = '', sequence = 0, closed = false;
  const responses = new Map();
  const sessions = new Map();
  const listeners = new Set();
  function finish() {
    if (closed) return;
    closed = true;
    for (const reply of responses.values()) reply(null);
    responses.clear();
  }
  input.on('data', chunk => {
    buffer += chunk.toString('utf8');
    let end;
    while ((end = buffer.indexOf('\0')) >= 0) {
      let message;
      try { message = JSON.parse(buffer.slice(0, end)); } catch { message = null; }
      buffer = buffer.slice(end + 1);
      if (message?.id) responses.get(message.id)?.(message);
      if (message?.method === 'Target.detachedFromTarget')
        for (const [target, session] of sessions) if (session === message.params?.sessionId) sessions.delete(target);
      if (message?.method) for (const listener of listeners) listener(message);
    }
  });
  input.on('close', finish);
  input.on('error', finish);
  output.on('error', finish);
  child.once('exit', finish);

  function send(method, params = {}, sessionId, timeout = 30000) {
    if (closed) return Promise.reject(new Error('浏览器已关闭。'));
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => {
        responses.delete(id);
        reject(new Error('等待浏览器响应超时。'));
      }, timeout);
      responses.set(id, response => {
        clearTimeout(timer);
        responses.delete(id);
        if (!response) reject(new Error('浏览器已关闭。'));
        else if (response.error) reject(new Error(response.error.message ?? '浏览器返回错误。'));
        else resolve(response.result ?? {});
      });
      output.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
    });
  }
  async function attach(targetId) {
    if (sessions.has(targetId)) return sessions.get(targetId);
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    sessions.set(targetId, sessionId);
    return sessionId;
  }
  async function evaluate(targetId, expression, awaitPromise) {
    const sessionId = await attach(targetId);
    const { result, exceptionDetails } = await send('Runtime.evaluate',
      { expression, awaitPromise: Boolean(awaitPromise), returnByValue: true }, sessionId);
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text ?? '脚本执行失败。');
    return result?.value;
  }

  async function command(method, params = {}) {
    switch (method) {
      case 'browsingContext.getTree': {
        const { targetInfos } = await send('Target.getTargets');
        return { contexts: targetInfos.filter(target => target.type === 'page').map(target => ({ context: target.targetId, url: target.url })) };
      }
      case 'browsingContext.create': {
        const { targetId } = await send('Target.createTarget',
          { url: 'about:blank', background: Boolean(params.background), newWindow: params.type === 'window' });
        return { context: targetId };
      }
      case 'browsingContext.navigate': {
        const sessionId = await attach(params.context);
        await send('Page.navigate', { url: params.url }, sessionId);
        return {};
      }
      case 'browsingContext.activate':
        await send('Target.activateTarget', { targetId: params.context });
        return {};
      case 'script.evaluate':
        return { type: 'success', result: { value: await evaluate(params.target.context, params.expression, params.awaitPromise) } };
      case 'webExtension.install': {
        const { id } = await send('Extensions.loadUnpacked', { path: params.extensionData.path }, undefined, 60000);
        return { extension: id };
      }
      case 'browser.close':
        await send('Browser.close').catch(() => {});
        return {};
      default:
        throw new Error('不支持的浏览器命令：' + method);
    }
  }
  // 订阅浏览器事件（如 iframe 自动附加），返回取消订阅的函数。
  function listen(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }
  return { send, command, evaluate, listen, closed: () => closed };
}

async function startChromium(browser, binary) {
  if (browser === 'qq') binary = qqBinary(binary);
  const child = spawn(binary, ['--user-data-dir=' + path.join(state, browser + '-profile'), '--remote-debugging-pipe',
    '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check', 'about:blank'],
    { windowsHide: false, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const pipe = connectPipe(child);
  async function close() {
    if (!pipe.closed()) await pipe.command('browser.close').catch(() => {});
    if (child.exitCode === null) child.kill();
  }
  try {
    await waitForBrowser(child, async () => Boolean((await pipe.send('Browser.getVersion', {}, undefined, 1500))?.product));
    // 开启开发人员模式，避免浏览器下次启动时提示或停用开发者扩展；失败不影响本次使用。
    const scheme = browser === 'edge' ? 'edge' : 'chrome';
    const settings = (await pipe.command('browsingContext.create', { type: 'tab', background: true })).context;
    await pipe.command('browsingContext.navigate', { context: settings, url: scheme + '://extensions/' }).catch(() => {});
    await delay(800);
    await pipe.evaluate(settings, 'new Promise(done => chrome.developerPrivate.getProfileConfiguration(config => ' +
      'config.inDeveloperMode ? done(true) : chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:true}, () => done(true))))', true)
      .catch(() => {});
    await pipe.send('Target.closeTarget', { targetId: settings }).catch(() => {});
    const edge = browser === 'edge';
    if (edge && fs.existsSync(path.join(extension, 'manifest.json'))) await install(pipe.command, extension);
    for (const plugin of plugins) {
      if (await install(pipe.command, plugin.directory) !== plugin.id) throw new Error(plugin.name + '扩展的标识不匹配。');
    }
    return { command: pipe.command, send: pipe.send, listen: pipe.listen, plugins, close };
  } catch (error) {
    await close();
    throw error;
  }
}

// 不用 fs.cpSync：Node 22 在 Windows 上遇到中文路径（如安装目录「归仓」）会让整个进程崩溃。
function copyTree(source, target) {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name), to = path.join(target, entry.name);
    if (entry.isDirectory()) copyTree(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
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
    copyTree(plugin.directory, directory);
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

async function showPlatform(browser, session, key, background = false) {
  const { command, plugins } = session;
  const { contexts } = await command('browsingContext.getTree', { maxDepth: 0 });
  let first = !session.opened ? contexts[0]?.context : undefined;
  function navigate(context, url) {
    if (plugins.some(plugin => plugin.queue === url)) url += '?browser=' + browser;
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
  // 机器人转来链接时在后台准备归档页，已打开就通知它领取任务，否则在后台标签页打开。
  if (background) {
    if (queue) {
      await command('script.evaluate', { target: { context: queue.context },
        expression: `window.dispatchEvent(new CustomEvent('archive-clip-due', { detail: ${JSON.stringify(browser)} }))`, awaitPromise: false }).catch(() => {});
    } else {
      const context = first ?? (await command('browsingContext.create', { type: 'tab', background: true })).context;
      await navigate(context, plugin.queue);
    }
    session.opened = true;
    return;
  }
  // API 平台在归档页配置连接，无需另外加载网站或本地编辑器。
  if (plugin.api) {
    const context = queue?.context ?? first ?? (await command('browsingContext.create', { type: 'tab' })).context;
    if (!queue) await navigate(context, plugin.queue);
    await command('browsingContext.activate', { context });
    session.opened = true;
    preferredBrowsers.set(key, browser);
    return;
  }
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
  stopLogins?.();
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

async function launch({ browser, binary, version, platform, background }) {
  if (!fs.existsSync(binary ?? '')) throw new Error('没有找到浏览器程序。');
  if (!locked) {
    if (!takeLock()) throw new Error('上一归仓会话仍在运行，请先关闭它的浏览器窗口。');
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
    session = browser === 'firefox' ? await startFirefox(binary) : await startChromium(browser, binary);
    if (!archive) {
      archive = startArchive({ plugins, settingsFile: path.join(state, 'settings.json'), report,
        resolveOrigin: origin => firefoxOrigins.get(origin), openScheduledTab });
      archive.catch(() => { archive = null; });
    }
    try { await archive; }
    catch (error) { await session.close(); throw error; }
    sessions.set(browser, session);
    session.browser = browser;
    // 各浏览器的登录状态独立。选中的浏览器还在启动时，不能让另一个已打开的浏览器先接手。
    stopLogins ??= watchLogins({ directory: path.join(state, 'clawbot', 'logins'), session: selected => {
      if (selected) {
        const target = sessions.get(selected);
        return target?.closing ? undefined : target;
      }
      const open = [...sessions.entries()].filter(([, item]) => !item.closing);
      if (!open.length) return undefined;
      return open.find(([name]) => name !== 'firefox')?.[1] ?? {};
    } });
    if (browser === 'firefox') for (const plugin of session.plugins) firefoxOrigins.set(plugin.origin, plugin.id);
    watchSession(browser, session).catch(error => report('error', names[browser] + '：' + error.message, browser));
  }
  await showPlatform(browser, session, platform, background === true && Boolean(platform));
  report('ready', background ? names[browser] + ' 正在后台抓取机器人转来的链接。' : names[browser] + ' 的收藏扩展已启用。', browser);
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
