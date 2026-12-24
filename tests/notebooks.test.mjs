import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import { startArchive, extensionId } from '../archive.mjs';
import { notionAPI, notionFile } from '../notion-extension/platform.js';
import { siyuanAPI, localFile } from '../siyuan-extension/platform.js';
import { formatNote } from '../extension-common/note-api.js';
import { createSearch } from '../bot-search.mjs';

const file = relative => new URL('../' + relative, import.meta.url);
const plugins = ['notion', 'siyuan'].map((key, i) => ({
  key, name: ['Notion', '思源笔记'][i], id: extensionId(file(key + '-extension/manifest.json'))
}));
const options = { paused: () => false, status() {} };
const ok = value => Response.json(value);
const wait = async () => {};
const page = (id, title, parent = {}) => ({ object: 'page', id, parent,
  properties: { 名称: { type: 'title', title: [{ plain_text: title }] } } });
const top = 'a'.repeat(32), child = 'b'.repeat(32), database = 'c'.repeat(32), record = 'd'.repeat(32);
const book = '20260112122334-abcdefg', doc = '20260112123456-xyz1234';

test('新插件各自拥有唯一来源，公共资源一致，令牌输入不申请读取标签页或网页内容的权限', () => {
  const ids = fs.readdirSync(file('')).filter(name => name.endsWith('-extension'))
    .map(name => extensionId(file(name + '/manifest.json')));
  assert.equal(new Set(ids).size, ids.length);
  for (const { key } of plugins) {
    const root = key + '-extension/';
    const manifest = JSON.parse(fs.readFileSync(file(root + 'manifest.json')));
    assert.deepEqual(manifest.permissions, ['storage']);
    assert.ok(!manifest.host_permissions.includes('<all_urls>'));
    if (key === 'siyuan') assert.deepEqual(manifest.host_permissions, ['http://127.0.0.1/*']);
    for (const name of ['note-api.js', 'queue.js', 'queue.html', 'queue.css', 'launch.js', 'launch.html']) {
      assert.deepEqual(fs.readFileSync(file(root + name)), fs.readFileSync(file('extension-common/' + name)));
    }
    assert.ok(fs.readFileSync(file('edge.mjs'), 'utf8').includes("key: '" + key + "'"));
    assert.ok(fs.readFileSync(file('installer.iss'), 'utf8').includes(key + '-extension'));
  }
});

test('Notion 分页、限流重试、父子目录、数据库条目去重和 Markdown 附件', async () => {
  const requests = [];
  const api = notionAPI(() => 'mock-only', async (url, opts) => {
    assert.equal(new URL(url).origin, 'https://api.notion.com');
    assert.equal(opts.headers.Authorization, 'Bearer mock-only');
    requests.push(url);
    if (requests.length === 1) return new Response('', { status: 429, headers: { 'retry-after': '1' } });
    if (url.endsWith('/search')) {
      if (!JSON.parse(opts.body).start_cursor) return ok({ results: [
        page(child, '子页', { page_id: top }), page(record, '行', { data_source_id: database }),
        { ...page('e'.repeat(32), '回收站'), in_trash: true }
      ], has_more: true, next_cursor: 'more' });
      return ok({ results: [page(top, '项目'), { object: 'data_source', id: database, title: [{ plain_text: '表格' }] }] });
    }
    if (url.endsWith('/data_sources/' + database + '/query')) return ok({ results: [page(record, '行')] });
    assert.equal(url, 'https://api.notion.com/v1/pages/' + child + '/markdown');
    return ok({ markdown: '## 资料\n![封面](https://prod-files-secure.s3.us-west-2.amazonaws.com/assets/photo.png?sig=demo)\n[参考](https://example.org)' });
  }, wait);
  const { entries } = await api.collect(options);
  assert.equal(entries.size, 3);
  assert.deepEqual(entries.get('page-' + child).folder, ['项目']);
  assert.deepEqual(entries.get('page-' + record).folder, ['表格']);
  const detail = await api.expand(entries.get('page-' + child));
  assert.equal(detail.files[0].name, 'photo.png');
  assert.equal(detail.markdown, '## 资料\n<<cm-file:0>>\n[参考](https://example.org)');
  assert.doesNotMatch(JSON.stringify(detail), /mock-only/);
  assert.equal(notionFile('https://example.org/notion.so/doc.png', 'doc'), undefined);
  assert.equal(notionFile('http://127.0.0.1:6806/assets/a.png', 'doc'), undefined);
});

test('Notion 令牌失效或正文被截断时不把空白或部分内容标为归档成功', async () => {
  await assert.rejects(notionAPI(() => 'invalid', async () => new Response('', { status: 401 }), wait).collect(options), /令牌/);
  const api = notionAPI(() => 'valid', async () => ok({ markdown: '部分', truncated: true }), wait);
  await assert.rejects(api.expand({ id: 'page-' + child }), /不完整/);
});

test('思源只访问本机和已打开的笔记本，保留多级目录和任务，禁止下载资源目录外的文件', async () => {
  const api = siyuanAPI(() => 'example', async (url, init) => {
    assert.equal(new URL(url).origin, 'http://127.0.0.1:6806');
    assert.equal(init.headers.Authorization, 'Token example');
    const body = JSON.parse(init.body);
    if (url.endsWith('lsNotebooks')) return ok({ code: 0, data: { notebooks: [
      { id: book, name: '示例' }, { id: doc, name: '关闭', closed: true }
    ] } });
    if (url.endsWith('query/sql')) {
      assert.match(body.stmt, /^SELECT .* type = 'd' ORDER BY box, hpath, id LIMIT 200 OFFSET 0$/);
      return ok({ code: 0, data: [{ id: doc, box: book, hpath: '/季度/计划/展览' }, { id: book, box: doc, hpath: '/关闭' }] });
    }
    if (url.endsWith('exportMdContent')) {
      assert.equal(body.id, doc);
      return ok({ code: 0, data: { content: '- [ ] 安排\n![图](assets/photo.png)\n[文档](assets/work%20plan.pdf)' } });
    }
    assert.equal(body.path, '/data/assets/work plan.pdf');
    return new Response('file content');
  });
  const { entries } = await api.collect(options);
  assert.equal(entries.size, 1);
  const detail = await api.expand(entries.get(doc));
  assert.deepEqual(detail.folder, ['示例', '季度', '计划']);
  assert.equal(detail.title, '展览');
  assert.equal(detail.markdown, '- [ ] 安排\n<<cm-file:0>>\n<<cm-file:1>>');
  assert.equal(await (await api.fetchFile(detail.files[1])).text(), 'file content');
  for (const path of ['assets/../private.txt', 'assets/%2e%2e/config', 'http://example.org/assets/f', '/assets/a%5cb'])
    assert.equal(localFile(path), undefined);
  await assert.rejects(api.fetchFile({ path: 'assets/../private.txt' }), /路径/);
});

test('行内与围栏代码不改写，相同附件只取一次', () => {
  const text = '\x60![例](assets/inline.png)\x60\n~~~md\n![例](assets/demo.png)\n~~~\n![图](assets/photo.png)\n![图](assets/photo.png)';
  const { markdown, files } = formatNote({}, text, localFile);
  assert.equal(files.length, 1);
  assert.equal(markdown, text.replaceAll('![图](assets/photo.png)', '<<cm-file:0>>'));
});

test('两个来源经真实本机归档服务保存嵌套 Markdown 和文件，再次同步跳过，Bot 可按保护范围查阅', async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-notebooks-'));
  const vault = path.join(base, 'vault'), settingsFile = path.join(base, 'settings.json');
  fs.mkdirSync(vault);
  fs.writeFileSync(settingsFile, JSON.stringify({ Vault: vault }));
  const server = await startArchive({ plugins, settingsFile, port: 0 });
  t.after(async () => { await server.close(); fs.rmSync(base, { recursive: true, force: true }); });
  for (const plugin of plugins) {
    async function send(route, payload, name) {
      const headers = { origin: 'chrome-extension://' + plugin.id,
        'content-type': name ? 'application/octet-stream' : 'application/json' };
      if (name) headers['x-file-name'] = encodeURIComponent(name);
      const res = await fetch('http://127.0.0.1:' + server.port + route, {
        method: name ? 'PUT' : 'POST', headers, body: name ? payload : JSON.stringify(payload)
      });
      const data = await res.json();
      assert.equal(res.status, 200, data.error);
      return data;
    }
    const id = plugin.key === 'notion' ? 'page-' + child : doc;
    const note = { id, title: '测试展览', folder: ['项目', '春季'], vault, source: 'https://www.notion.so/' + child };
    const job = await send('/archive/start', note);
    const route = '/archive/' + job.token;
    const media = await send(route + '/media', 'example', '议程.pdf');
    await send(route + '/finish', { body: '内容示例\n' + media.link });
    assert.equal((await send('/archive/start', note)).duplicate, true);
    const dir = path.join(vault, plugin.name, '收藏', '项目', '春季');
    const body = fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8');
    assert.match(body, /内容示例/);
    assert.ok(body.includes('../../../附件/'));
    if (plugin.key === 'siyuan') assert.ok(body.includes('siyuan://blocks/' + doc));
  }
  const search = createSearch({ userId: 'me', botId: 'app' }, () => ({
    Vault: vault, ClawBotSearch: { [vault]: { ProtectedFolders: ['Notion'] } }
  }), () => false);
  const ask = text => search({ direct: true, sender: 'me', botId: 'app', items: [{ type: 'text', text }] });
  assert.match((await ask('查 测试展览')).text, /找到 1 篇/);
  assert.ok((await ask('1')).text.includes('siyuan://blocks/' + doc));
});
