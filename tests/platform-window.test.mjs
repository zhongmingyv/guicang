import assert from 'node:assert/strict';
import test from 'node:test';
import { recoveryBounds, restoreInitialWindow, showPlatform } from '../platform-window.mjs';
import { LoginRun } from '../login.mjs';

const primary = { left: 0, top: 0, width: 1920, height: 1032 };
const secondary = { left: -1600, top: -100, width: 1600, height: 900 };
const areas = [secondary, primary];
const outside = { left: -12000, top: 0, width: 1280, height: 900 };
const centered = { ...outside, left: -1440, top: -100 };
const plugin = { key: 'wechat', home: 'https://filehelper.weixin.qq.com/', queue: 'chrome-extension://test/queue.html' };

test('可见的主屏、负坐标副屏和跨屏窗口保留用户的位置', () => {
  for (const [left, top] of [[214, 64], [-1500, -50], [-500, 24], [0, -8]])
    assert.equal(recoveryBounds({ left, top, width: 1025, height: 900 }, areas), undefined);
});

test('只露边、标题栏够不到、超过工作区大小时移回归仓所在屏', () => {
  for (const [left, top] of [[-12000, 0], [1915, 0], [0, -400], [0, 1030], [-2878, 0]])
    assert.deepEqual(recoveryBounds({ ...outside, left, top }, areas), centered);
  assert.deepEqual(recoveryBounds({ ...outside, width: 2600, height: 1350 }, areas), secondary);
});

function chromium(contexts, bounds = outside) {
  const changes = [], commands = [];
  let sequence = 0;
  return {
    browser: 'chrome', plugins: [plugin], changes, commands,
    async command(method, params) {
      if (method === 'browsingContext.getTree') return { contexts };
      commands.push({ method, ...params });
      if (method === 'browsingContext.create') return { context: 'new' + ++sequence };
    },
    async send(method, params) {
      if (method === 'Browser.getWindowForTarget') return { windowId: params.targetId, bounds };
      if (method === 'Browser.setWindowBounds') changes.push(params);
    }
  };
}

test('启动时先恢复空白窗口，后台启动不移动任何窗口', async () => {
  const session = chromium([{ context: 'other', url: plugin.home }, { context: 'blank', url: 'about:blank' }]);
  await restoreInitialWindow(session, null);
  assert.deepEqual(session.changes, []);
  await restoreInitialWindow(session, areas);
  assert.deepEqual(session.changes, [{ windowId: 'blank', bounds: centered }]);
});

test('手动打开和重复打开都恢复目标窗口，先还原最小化状态，保留最大化和全屏', async () => {
  const fresh = chromium([{ context: 'blank', url: 'about:blank' }]);
  await showPlatform('chrome', fresh, plugin.key, false, areas);
  assert.deepEqual(fresh.changes, [{ windowId: 'new1', bounds: centered }]);
  assert.equal(fresh.commands.at(-1).context, 'new1');
  for (const windowState of ['minimized', 'maximized', 'fullscreen']) {
    const session = chromium([{ context: 'home', url: plugin.home }], { ...outside, windowState });
    await showPlatform('chrome', session, plugin.key, false, areas);
    assert.deepEqual(session.changes, windowState === 'minimized' ? [
      { windowId: 'home', bounds: { windowState: 'normal' } }, { windowId: 'home', bounds: centered }
    ] : []);
    assert.ok(session.commands.some(c => c.method === 'browsingContext.activate' && c.context === 'home'));
  }
});

test('扫码期间手动打开同一网站不复用隐藏页和弹窗，机器人归档不激活窗口', async () => {
  const session = chromium([{ context: 'login', url: plugin.home },
    { context: 'popup', openerId: 'login', url: plugin.home }]);
  session.loginTargets = new Set(['login']);
  await showPlatform('chrome', session, plugin.key, false, areas);
  assert.equal(session.commands[0].type, 'window');
  assert.ok(session.commands.every(c => !['login', 'popup'].includes(c.context)));
  assert.deepEqual(session.changes, [{ windowId: 'new2', bounds: centered }]);
  for (const contexts of [[], [{ context: 'queue', url: plugin.queue }]]) {
    const background = chromium(contexts);
    await showPlatform('chrome', background, plugin.key, true, areas);
    assert.equal(background.changes.length, 0);
    assert.ok(!background.commands.some(c => c.method === 'browsingContext.activate'));
  }
});

const notion = { key: 'notion', home: 'https://www.notion.so/', queue: 'chrome-extension://notion/queue.html' };
const siyuan = { key: 'siyuan', home: 'http://127.0.0.1:6806/', website: 'https://b3log.org/siyuan/',
  queue: 'chrome-extension://siyuan/queue.html' };
function destinations(session) {
  return session.commands.filter(c => c.method === 'browsingContext.navigate').map(c => c.url);
}

test('Notion 和思源首次点击打开归档页和平台，默认显示平台；再次点击只激活已有页面', async t => {
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(String(url), siyuan.home + 'api/system/version');
    return Response.json({ code: 0, data: '3.0.0' });
  });
  for (const notebook of [notion, siyuan]) {
    const contexts = [{ context: 'blank', url: 'about:blank' }];
    const session = chromium(contexts);
    session.plugins = [notebook];
    const queue = notebook.queue + '?browser=chrome';
    await showPlatform('chrome', session, notebook.key);
    assert.deepEqual(destinations(session), [queue, notebook.home]);
    assert.deepEqual(session.commands.at(-1), { method: 'browsingContext.activate', context: 'new1' });
    contexts.splice(0, 1, { context: 'blank', url: queue }, { context: 'new1', url: notebook.home + 'workspace' });
    session.commands.length = 0;
    await showPlatform('chrome', session, notebook.key);
    assert.deepEqual(session.commands, [{ method: 'browsingContext.activate', context: 'new1' }]);
  }
});

test('Notion 已有归档页和连接管理页时补开工作区，不刷新已有页面，登录跳转后复用标签', async () => {
  const contexts = [{ context: 'queue', url: notion.queue + '?browser=edge' },
    { context: 'management', url: notion.home + 'my-integrations' }];
  const session = chromium(contexts);
  session.plugins = [notion];
  await showPlatform('edge', session, 'notion');
  assert.deepEqual(destinations(session), [notion.home]);
  assert.equal(session.commands.find(c => c.method === 'browsingContext.create').referenceContext, 'queue');
  assert.equal(session.commands.at(-1).context, 'new1');
  contexts.push({ context: 'login', url: 'https://www.notion.com/login' });
  session.commands.length = 0;
  await showPlatform('edge', session, 'notion');
  assert.deepEqual(session.commands, [{ method: 'browsingContext.activate', context: 'login' }]);
});

test('本机思源未启动时打开官网，启动后再点补开本机页面，其他端口不算思源', async t => {
  let online = false;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(String(url), siyuan.home + 'api/system/version');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.body, '{}');
    assert.equal(options.headers.Authorization, undefined);
    if (!online) throw Error('connection refused');
    return new Response(null, { status: 401 });
  });
  const contexts = [{ context: 'other', url: 'http://127.0.0.1:17483/' }];
  const session = chromium(contexts);
  session.plugins = [siyuan];
  assert.match(await showPlatform('chrome', session, 'siyuan'), /官网/);
  assert.deepEqual(destinations(session), [siyuan.queue + '?browser=chrome', siyuan.website]);
  contexts.push({ context: 'queue', url: siyuan.queue }, { context: 'site', url: siyuan.website });
  session.commands.length = 0;
  await showPlatform('chrome', session, 'siyuan');
  assert.deepEqual(session.commands, [{ method: 'browsingContext.activate', context: 'site' }]);
  online = true;
  session.commands.length = 0;
  assert.equal(await showPlatform('chrome', session, 'siyuan'), undefined);
  assert.deepEqual(destinations(session), [siyuan.home]);
});

test('后台归档和首次批量准备插件不探测本机思源，也不打开平台', async t => {
  const probe = t.mock.method(globalThis, 'fetch', async () => { throw Error('unexpected request'); });
  for (const key of ['siyuan', 'notion', null]) {
    const session = chromium([]);
    session.plugins = [notion, siyuan];
    await showPlatform('chrome', session, key, Boolean(key));
    assert.ok(destinations(session).every(url => url.startsWith('chrome-extension://')));
    if (key) assert.ok(!session.commands.some(c => c.method === 'browsingContext.activate'));
  }
  assert.equal(probe.mock.callCount(), 0);
});

test('Firefox 只恢复目标平台所属的窗口，浏览器不支持定位时仍会激活页面', async () => {
  const contexts = [{ context: 'queue', url: plugin.queue, clientWindow: 'other' },
    { context: 'home', url: plugin.home, clientWindow: 'target' }];
  const session = chromium(contexts);
  delete session.send;
  const command = session.command;
  session.command = async (method, params) => method === 'browser.getClientWindows' ?
    { clientWindows: ['other', 'target'].map(clientWindow =>
      ({ clientWindow, x: 1919, y: 0, width: 1280, height: 900, state: 'normal' })) } : command(method, params);
  await showPlatform('firefox', session, plugin.key, false, areas);
  assert.deepEqual(session.commands[0], { method: 'browser.setClientWindowState', clientWindow: 'target',
    state: 'normal', x: -1440, y: -100, width: 1280, height: 900 });
  const old = chromium(contexts);
  old.send = async () => { throw Error('unsupported'); };
  await showPlatform('edge', old, plugin.key, false, areas);
  assert.deepEqual(old.commands, [{ method: 'browsingContext.activate', context: 'home' }]);
});

test('扫码只隐藏专用窗口，不移动共享窗口，不关闭文件传输助手、公众号文章或已有授权页', async () => {
  const auth = 'https://open.weixin.qq.com/connect/qrconnect?appid=test';
  const pages = [{ targetId: 'existing', url: auth }, { targetId: 'notes', url: plugin.queue }];
  const moved = [], closed = [];
  const session = {
    listen: () => () => {},
    async send(method, params) {
      if (method === 'Target.getTargets') return { targetInfos: pages.map(page => ({ type: 'page', ...page })) };
      if (method === 'Target.createTarget') {
        pages.push({ targetId: 'login', url: plugin.home });
        return { targetId: 'login' };
      }
      if (method === 'Target.attachToTarget') return { sessionId: 'test' };
      if (method === 'Browser.getWindowForTarget') return { windowId: params.targetId === 'login' ? 1 : 2 };
      if (method === 'Browser.setWindowBounds') moved.push(params.windowId);
      if (method === 'Target.closeTarget') closed.push(params.targetId);
    }
  };
  const run = new LoginRun(session, '', { plugin: 'wechat' });
  run.log = () => {};
  await run.open();
  assert.ok(session.loginTargets.has('login'));
  pages.push({ targetId: 'manual', url: plugin.home }, { targetId: 'article', url: 'https://mp.weixin.qq.com/s/test' },
    { targetId: 'popup', url: auth }, { targetId: 'child', openerId: 'login', url: 'about:blank' },
    { targetId: 'unrelated', openerId: 'manual', url: auth });
  for (const target of await run.related()) await run.hide(target.targetId);
  assert.deepEqual(moved, [1]);
  await run.close();
  assert.deepEqual(closed, ['popup', 'child', 'login']);
  assert.equal(session.loginTargets, undefined);
  closed.length = 0;
  await new LoginRun(session, '', { plugin: 'wechat' }).close();
  assert.deepEqual(closed, []);
});
