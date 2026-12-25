import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { createSchedule } from '../schedule.mjs';
import { startArchive } from '../archive.mjs';
import { collectOnStartup } from '../startup-favorites.mjs';
import { isQueue } from '../platform-window.mjs';
import { profilePlatform } from '../extension-common/profile.js';

function mocks(t, values) {
  for (const [key, value] of Object.entries(values)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous) : delete globalThis[key]);
  }
}

test('启动任务只领一次，不打开定时同步，也不覆盖已有的定时计划', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-once-'));
  const file = path.join(root, 'schedule.json');
  const schedule = createSchedule(file, async () => false);
  t.after(() => { schedule.close(); fs.rmSync(root, { recursive: true, force: true }); });
  for (const enabled of [false, true]) {
    const before = schedule.set(enabled);
    const task = schedule.startOnce();
    assert.equal(schedule.startOnce(), null);
    assert.equal(schedule.status().token, null);
    assert.equal(schedule.claim(task.token), false);
    assert.equal(schedule.claim(task.token, true), true);
    assert.equal(schedule.claim(task.token, true), false);
    schedule.finish(task.token, 'done', { saved: 3, completed: true });
    assert.equal((await task.done).saved, 3);
    assert.deepEqual(schedule.status(), before);
    assert.equal(fs.existsSync(file), enabled);
  }
  const cancelled = schedule.startOnce();
  schedule.close();
  assert.equal((await cancelled.done).completed, false);
});

test('仅检查九个个人收藏来源，限制并发且不激活、不关掉用户手动打开的页面', async () => {
  const allowed = ['xhs', 'douyin', 'bilibili', 'zhihu', 'csdn', 'tieba', 'toutiao', 'qzone', 'weibo'];
  const keys = [...allowed, 'wechat', 'yuque', 'yinxiang', 'youdao', 'notion', 'siyuan'];
  const plugins = keys.map(key => ({ key, name: key, queue: 'chrome-extension://' + key + '/queue.html' }));
  const tabs = new Map([['blank', 'about:blank'], ['user', 'https://example.org/']]);
  const seen = [], reports = [];
  let count = 0, max = 0, next = 0;
  const archive = { startOnce(key) {
    seen.push(key);
    max = Math.max(max, ++count);
    return { token: key, done: wait(5).then(() => { count--; return { saved: 1, completed: true }; }), cancel() {} };
  } };
  const session = { browser: 'chrome', plugins, async command(method, params) {
    if (method === 'browsingContext.getTree') return { contexts: Array.from(tabs, ([context, url]) => ({ context, url })) };
    if (method === 'browsingContext.create') {
      assert.equal(params.background, true);
      return { context: 'tab' + ++next };
    }
    if (method === 'browsingContext.navigate') {
      const key = new URL(params.url).searchParams.get('startup');
      assert.equal(isQueue(params, plugins.find(p => p.key === key)), false);
      tabs.set(params.context, key === 'xhs' ? 'https://example.org/changed' : params.url);
      return;
    }
    if (method === 'browsingContext.close') return tabs.delete(params.context);
    throw Error(method);
  } };
  await collectOnStartup(session, archive, message => reports.push(message));
  await collectOnStartup(session, archive, message => reports.push(message));
  assert.deepEqual(seen, allowed);
  assert.equal(max, 2);
  assert.match(reports.at(-1), /新增 9 条/);
  assert.deepEqual([...tabs.keys()], ['blank', 'user', 'tab1']);
});

test('QQ 空间和微博启动只采本人收藏，保留原来手动选择的公开主页', async t => {
  const node = () => ({ after() {}, append() {}, addEventListener() {}, setAttribute() {}, querySelector: node, style: {} });
  const site = 'https://weibo.com';
  mocks(t, {
    document: { getElementById: node, createElement: node, querySelector: node },
    MutationObserver: class { observe() {} },
    chrome: { storage: { local: { get: async () => ({ profile: { mode: 'public', id: '45678' } }) },
      session: { set: async () => {} } }, tabs: {
      getCurrent: async () => ({}), query: async () => [{ id: 2 }], get: async () => ({ status: 'complete', url: site + '/' })
    } }
  });
  const reads = [];
  const platform = await profilePlatform({ site, name: '微博', pattern: /^\d+$/, link: /uid=(\d+)/,
    crawl: async ({ mode, uid }) => { reads.push([mode, uid]); } });
  const options = { status() {}, paused: () => false, page: async () => ({ uid: '12345' }) };
  await platform.collect({ ...options, startupTab: { id: 1 } });
  await platform.collect(options);
  assert.deepEqual(reads, [['favorites', '12345'], ['public', '45678']]);
});

test('启动采集通过真实归档服务增量写入，未登录、重复启动和已归档条目都不触发下载', { timeout: 12000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-startup-'));
  const vault = path.join(root, 'vault'), settingsFile = path.join(root, 'settings.json');
  fs.mkdirSync(vault);
  fs.writeFileSync(settingsFile, JSON.stringify({ Vault: vault }));
  const plugin = { key: 'xhs', name: '小红书', id: 'a'.repeat(32), queue: 'queue.html' };
  const server = await startArchive({ plugins: [plugin], settingsFile, port: 0 });
  t.after(async () => { await server.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const origin = 'chrome-extension://' + plugin.id;
  const requests = [], removed = [], opened = [];
  const request = globalThis.fetch, timer = globalThis.setTimeout;
  let loggedIn = false, links = [], url;
  const node = () => ({ textContent: '', addEventListener() {}, replaceChildren() {}, add() {}, append() {} });
  const location = {};
  mocks(t, { location, window: { addEventListener() {} }, document: { getElementById: node, createElement: node },
    navigator: { locks: { request: async (_, options, work) => work(true) } },
    setTimeout: (fn, ms, ...args) => timer(fn, ms === 500 ? 0 : ms, ...args),
    fetch: (target, init) => {
      const route = new URL(target).pathname;
      if (route === '/archive/start') requests.push(JSON.parse(init.body).id);
      return request('http://127.0.0.1:' + server.port + route, { ...init, headers: { ...init.headers, origin } });
    },
    chrome: {
      storage: { session: { get: async () => ({}) }, onChanged: { addListener() {} } },
      tabs: { getCurrent: async () => ({ windowId: 1 }), query: async () => [],
        create: async args => { opened.push(args); url = args.url; return { id: 10, windowId: 1 }; },
        update: async (id, options) => { url = options.url; },
        get: async () => ({ url, status: 'complete', windowId: 1, active: false }),
        remove: async id => removed.push(id) },
      scripting: { executeScript: async ({ args: [action] }) => [{ result: action === 'profile'
        ? (loggedIn ? 'https://www.xiaohongshu.com/user/profile/' + 'f'.repeat(24) : null)
        : { favorites: true, finished: true, links } }] }
    }
  });
  async function launch() {
    const task = server.startOnce('xhs');
    location.href = origin + '/queue.html?browser=chrome&startup=' + task.token;
    await import('../xhs-extension/queue.js?test=' + task.token);
    return task.done;
  }
  assert.equal((await launch()).skipped, true);
  assert.deepEqual(requests, []);
  loggedIn = true;
  const note = n => ({ id: n.repeat(24), title: '测试笔记' + n, text: '正文', images: [] });
  links = [note('1')];
  assert.equal((await launch()).saved, 1);
  links.push(note('2'));
  assert.equal((await launch()).saved, 1);
  assert.equal((await launch()).saved, 0);
  assert.deepEqual(requests, ['1'.repeat(24), '2'.repeat(24)]);
  assert.equal(fs.readdirSync(path.join(vault, '小红书', '收藏')).filter(name => name.endsWith('.md')).length, 2);
  assert.equal(opened.every(tab => !tab.active), true);
  assert.deepEqual(removed, [10, 10, 10, 10]);
});
