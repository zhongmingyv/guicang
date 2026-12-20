import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { startArchive } from '../archive.mjs';
import { clipAfterLogin, clipTarget, shouldCheckLogin } from '../clawbot.mjs';
import { LOGINS } from '../login.mjs';
import { platform } from '../xhs-extension/platform.js';
import { inspectPage } from '../xhs-extension/capture.js';

const id = '123456789012345678901234';
const share = 'https://www.xiaohongshu.com/discovery/item/' + id + '?xsec_token=a%2Bb&xsec_source=share';
const overseas = 'https://www.rednote.com';
const login = { browser: 'qq', origin: overseas };

test('只用可见的个人主页入口确认登录，并记住跳转后的站点', () => {
  const profile = { origin: overseas, pathname: '/user/profile/' + id, innerText: '我', getClientRects: () => [1] };
  const links = [];
  const check = () => vm.runInNewContext(LOGINS.xhs.signedIn, {
    location: { origin: overseas }, getComputedStyle: () => ({ visibility: 'visible' }),
    document: { querySelectorAll: selector => selector.startsWith('a[') ? links : [profile] }
  });
  assert.equal(check(), null);
  links.push(profile);
  assert.equal(check(), overseas);
  profile.getClientRects = () => [];
  assert.equal(check(), null);
});

test('重抓保留分享参数和原笔记编号，重试改用桌面路径，短链接不改写', () => {
  const task = clipAfterLogin({ ...clipTarget(share), retried: true }, login);
  const note = platform.clipNote(task);
  assert.equal(note.id, id);
  assert.equal(note.url, share.replace(platform.site, overseas));
  assert.equal(platform.clipNote({ ...task, retried: true }).url, note.url.replace('discovery/item', 'explore'));
  assert.equal(platform.clipNote({ ...task, loginOrigin: 'https://example.org' }).url, share);
  const short = 'https://xhslink.com/a/abc';
  assert.equal(platform.clipNote({ ...task, url: short }).url, short);
});

test('登录、验证、不可访问、超时与跳错笔记分别报告，不重复扫码', () => {
  const task = clipTarget(share);
  for (const [route, expected, checkLogin] of [['/login', /要求登录/, true], ['/captcha', /验证/, false], ['/404', /无法访问/, false]]) {
    const location = new URL(route, platform.site);
    const snapshot = vm.runInNewContext('(' + inspectPage + ')()', { location });
    const error = platform.detailError({ url: location.href }, snapshot, { id });
    assert.match(error.message, expected);
    assert.equal(shouldCheckLogin({ task, checkLogin: error.checkLogin }), checkLogin);
    assert.equal(shouldCheckLogin({ task: clipAfterLogin(task, login) }), false);
  }
  assert.match(platform.detailError({ url: share, status: 'loading' }, null, { id }).message, /超时/);
  assert.match(platform.detailError({ url: share }, { detail: { id: 'other' } }, { id }).message, /另一篇/);
});

test('只有标题的页面不能当作全文，登录弹窗也不能被标题掩盖', () => {
  const modal = { getClientRects: () => [1], innerText: '' };
  const document = {
    querySelectorAll: selector => selector.includes('.login-modal') ? [modal] : [],
    querySelector: selector => selector === '#detail-title' ? { innerText: '分享标题' } : null
  };
  const inspect = () => vm.runInNewContext('(' + inspectPage + ')()', { document, location: new URL(share), URL });
  assert.equal(inspect().detail, undefined);
  modal.innerText = '扫码登录';
  assert.equal(inspect().reason, 'login');
});

test('真实归档服务与扩展队列：扫码后由同一浏览器领取，页面还在加载时也能补回正文', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guicang-xhs-'));
  const clips = path.join(root, 'clawbot', 'clips');
  const vault = path.join(root, 'test-vault');
  const settingsFile = path.join(root, 'settings.json');
  fs.mkdirSync(clips, { recursive: true });
  fs.mkdirSync(path.join(vault, 'ClawBot'), { recursive: true });
  const plugin = { key: 'xhs', id: 'a'.repeat(32), name: '小红书' };
  const server = await startArchive({ plugins: [plugin], settingsFile, port: 0 });
  t.after(async () => {
    await server.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  fs.writeFileSync(settingsFile, JSON.stringify({ Vault: vault }));
  const notePath = path.join(vault, 'ClawBot', '原文.md');
  fs.writeFileSync(notePath, '# 分享\n原链接');
  const task = { ...clipTarget(share), id: 'one', browser: 'qq', vault, notePath };
  const enqueue = value => fs.writeFileSync(path.join(clips, 'one.json'), JSON.stringify(value));
  const resultFile = path.join(clips, 'one.result.json');
  const result = () => JSON.parse(fs.readFileSync(resultFile, 'utf8'));
  const origin = 'chrome-extension://' + plugin.id;
  const request = globalThis.fetch;
  const bridge = (url, init) => request('http://127.0.0.1:' + server.port + new URL(url, origin).pathname,
    { ...init, headers: { ...init.headers, origin } });
  enqueue(task);
  const wrong = await bridge('/clip/next', { method: 'POST', body: JSON.stringify({ browser: 'edge' }) });
  assert.equal((await wrong.json()).task, null);

  let run, url, early, loggedIn = false;
  const timer = globalThis.setTimeout;
  const mocks = {
    location: { href: origin + '/queue.html?browser=qq' },
    window: { addEventListener() {} },
    document: { getElementById: () => ({ addEventListener() {}, replaceChildren() {}, add() {} }) },
    navigator: { locks: { request: (_, options, work) => work(true) } },
    fetch: bridge, setInterval() {}, setTimeout(fn, ms, ...args) {
      if (ms === 1500 && fn.name === 'runClips') run = fn;
      else return timer(fn, ms, ...args);
    },
    chrome: {
      storage: { session: { get: async () => ({}) }, onChanged: { addListener() {} } },
      tabs: { query: async () => [], create: async () => ({ id: 1 }), remove: async () => {},
        update: async (_, options) => { url = options.url; }, get: async () => ({ url, status: 'loading' }) },
      scripting: { executeScript: async options => {
        early = options.injectImmediately;
        const location = new URL(loggedIn ? url : platform.site + '/website-login');
        const document = { querySelectorAll: () => [], querySelector: selector =>
          ({ '#detail-title': { innerText: '测试笔记' }, '#detail-desc': { innerText: '测试正文' } })[selector] };
        return [{ result: vm.runInNewContext('(' + options.func + ')()', { document, location, URL }) }];
      } }
    }
  };
  for (const [name, value] of Object.entries(mocks)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => { if (old) Object.defineProperty(globalThis, name, old); else delete globalThis[name]; });
  }
  await import('../xhs-extension/queue.js');
  await run();
  assert.equal(shouldCheckLogin(result()), true);
  enqueue(clipAfterLogin(result().task, login));
  fs.unlinkSync(resultFile);
  await run();
  assert.equal(shouldCheckLogin(result()), false);
  assert.match(result().error, /笔记页仍要求登录/);
  assert.equal(fs.readFileSync(notePath, 'utf8'), '# 分享\n原链接');
  enqueue(result().task);
  fs.unlinkSync(resultFile);
  loggedIn = true;
  await run();
  assert.equal(early, true);
  assert.equal(url, share.replace(platform.site, overseas));
  assert.equal(result().ok, true);
  const output = fs.readFileSync(path.join(vault, 'ClawBot', '测试笔记 - one.md'), 'utf8');
  assert.match(output, /测试正文/);
  assert.match(output, /原链接/);
});
