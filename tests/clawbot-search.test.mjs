import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createSearch as searchNotes } from '../bot-search.mjs';
import { saveMessage, fromWeChat } from '../clawbot.mjs';

const account = { userId: 'owner', botId: 'bot' };
const url = 'https://example.org/article?topic=a&v=2#origin';
function message(text, extra = {}) {
  return { message_type: 1, from_user_id: account.userId, to_user_id: account.botId,
    item_list: [{ type: 1, text_item: { text }, msg_id: '1234567890123456' }], ...extra };
}

function createSearch(owner, readSettings, loginPending) {
  const search = searchNotes(owner, readSettings, loginPending);
  return message => search(fromWeChat(message, owner.botId));
}

function setup(t) {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'guicang-search-'));
  t.after(() => fs.rmSync(vault, { recursive: true, force: true }));
  const settings = { Vault: vault };
  const search = createSearch(account, () => settings, () => false);
  async function ask(text, extra) {
    const reply = await search(message(text, extra));
    reply?.delivered?.();
    return reply?.text ?? null;
  }
  function add(title, body, { source = '知乎', folder = '', link = '', clip = '', date = '2026-01-01' } = {}) {
    const dir = path.join(vault, source, '收藏', folder);
    fs.mkdirSync(dir, { recursive: true });
    const id = 'id' + fs.readdirSync(dir).length;
    const file = path.join(dir, id + '.md');
    const lines = ['\uFEFF---', 'title: ' + JSON.stringify(title), 'source_plugin: ' + JSON.stringify(source),
      'source_id: ' + id, "archived: '" + date + "'", 'source: ' + JSON.stringify(link)];
    if (clip) lines.push('clip_plugin: ' + JSON.stringify(clip));
    lines.push('---', '', '# ' + title, '');
    if (link) lines.push('[打开原文](<' + link + '>)', '');
    fs.writeFileSync(file, [...lines, body].join('\r\n'));
    return file;
  }
  return { vault, settings, search, ask, add };
}

test('查标题和正文，兼容全角、多个词、子目录、转发补全文和原文链接', async t => {
  const { ask, add } = setup(t);
  add('咖啡和 AI', '视频 · 已保存到本地\n\n试验正文\n\n## 附件\n\n![](../附件/123/1.jpg)', { link: url });
  add('实验', '咖啡里面的 ai\n\n---\n\n## ClawBot 收到的消息\n\n原始卡片', { source: 'ClawBot', clip: '公众号' });
  add('咖啡', '谈谈 AI。', { source: '语雀', folder: '笔记本/读书', date: '2026-09-02' });
  add('咖啡果', '仅有一个词');
  const menu = await ask('查+咖啡 ＡＩ');
  assert.match(menu, /找到 3 篇.*\n1\. 咖啡和 AI · 知乎\n2\. 咖啡 · 语雀\n3\. 实验 · ClawBot/);
  const article = await ask('1');
  assert.ok(article.includes('试验正文'));
  assert.ok(article.includes('原文 ' + url));
  assert.equal(article.split(url).length, 2);
  assert.doesNotMatch(article, /---|source|附件|打开原文|视频 ·/);
  assert.match(await ask('2'), /谈谈 AI/);
  assert.doesNotMatch(await ask('3'), /原始卡片|收到的消息|原文/);
  assert.match(await ask('查 原始卡片'), /没有找到/);
});

test('真实的 ClawBot 文字笔记保留原文字符，不重复短正文，不返回收到时间', async t => {
  const { vault, ask } = setup(t);
  const original = '手冲 #1 配方_测试 *星号* [方括号]';
  await saveMessage(message(original), vault);
  assert.match(await ask('查手冲'), /1\. 手冲/);
  const answer = await ask('1');
  assert.equal(answer.split(original).length, 2);
  assert.doesNotMatch(answer, /收到时间|原文|source|archived/);
  await saveMessage(message(url), vault);
  assert.match(await ask('查＋example.org'), /1\. example/);
  assert.equal((await ask('1')).split(url).length, 2);
  await saveMessage(message('[链接] 示例卡片\n' + url), vault);
  await ask('查 示例卡片');
  const card = await ask('1');
  assert.equal(card.split('示例卡片').length, 2);
  assert.equal(card.split(url).length, 2);
  const lines = '长文字'.repeat(30) + '\n第二行';
  await saveMessage(message(lines), vault);
  await ask('查 第二行');
  assert.ok((await ask('1')).startsWith(lines));
});

test('分页按当前页编号，支持重选、退出、查无结果和普通消息归档', async t => {
  const { ask, add, search } = setup(t);
  for (let i = 1; i <= 7; i++) add('周记' + i, '第' + i + '篇', { date: '2026-11-0' + i });
  assert.equal(await ask('1'), null);
  assert.equal(await ask('继续'), null);
  assert.match(await ask('查'), /关键词/);
  assert.match(await ask('查 周记'), /1\. 周记7[\s\S]*5\. 周记3[\s\S]*9 下一页/);
  assert.equal(await ask('普通的文字'), null);
  assert.equal(await ask('查收\n这是转发的正文'), null);
  const withPhoto = message('查 照片');
  withPhoto.item_list.push({ type: 2 });
  assert.equal(await search(withPhoto), null);
  assert.match(await ask('9'), /1\. 周记2[\s\S]*8 上一页/);
  assert.match(await ask('5'), /编号无效/);
  assert.equal(await ask('123456'), null);
  assert.match(await ask('2'), /第1篇/);
  assert.match(await ask('列表'), /2\/2 页/);
  assert.match(await ask('8'), /1\/2 页/);
  assert.match(await ask('1'), /第7篇/);
  assert.match(await ask('0'), /退出/);
  assert.equal(await ask('2'), null);
  await ask('查 周记');
  assert.match(await ask('查 无结果'), /没有找到/);
  assert.equal(await ask('1'), null);
});

test('长正文按微信消息分段，失败重试不跳段，完整拼回中英文和 emoji', async t => {
  const { ask, add, search } = setup(t);
  const body = '开头☕️\n' + '一段文字。'.repeat(170) + '\n' + '🚲abc中'.repeat(931) + '结尾';
  add('长文章', body, { link: url });
  await ask('查 长文章');
  let part = await ask('1');
  assert.match(part, /原文 https:[\s\S]*开头[\s\S]*回复「继续」/);
  const parts = [];
  for (let i = 0; i < 10; i++) {
    assert.ok(Buffer.byteLength(part) < 3200);
    assert.ok(part.isWellFormed());
    parts.push(part.slice(0, part.lastIndexOf('\n\n回复「')));
    if (!part.includes('回复「继续」')) break;
    const failed = await search(message('继续'));
    part = await ask('继续');
    assert.equal(part, failed.text);
  }
  assert.ok(parts.length >= 4);
  assert.equal(parts.join(''), '长文章\n原文 ' + url + '\n\n' + body);
  assert.match(await ask('继续'), /没有待续/);
});

test('只在已绑定用户的私聊内查询，其他会话既读不到内容也不改变阅读位置', async t => {
  const { ask, add } = setup(t);
  add('笔记', '仅本人可见');
  const noOwner = createSearch({ botId: 'bot' }, () => { throw new Error('不应读取'); }, () => false);
  assert.equal((await noOwner(message('查 笔记'))).text, '');
  await ask('查 笔记');
  for (const other of [{ from_user_id: 'other' }, { to_user_id: 'other' }, { room_id: 'room' },
    { chatroom_id: 'room' }, { group_id: 'group' }]) {
    assert.equal(await ask('查 别的', other), '');
    assert.equal(await ask('1', other), '');
    assert.equal(await ask('0', other), '');
  }
  assert.match(await ask('1'), /仅本人可见/);
});

test('默认搜索普通笔记，跳过附件和链接目录，结果对应的文件被替换后不能读取', async t => {
  const { vault, ask, add } = setup(t);
  const file = add('公开收藏', '独特的关键词');
  const contents = fs.readFileSync(file, 'utf8');
  const dir = path.dirname(file);
  fs.writeFileSync(path.join(dir, '自写笔记.md'), '# 日常\n独特的关键词');
  fs.writeFileSync(path.join(vault, '根目录笔记.md'), '独特的关键词');
  const attachment = path.join(vault, '知乎', '附件');
  fs.mkdirSync(attachment);
  fs.writeFileSync(path.join(attachment, '附件.md'), contents);
  fs.symlinkSync(attachment, path.join(dir, '跳转'), 'junction');
  assert.match(await ask('查 独特'), /找到 3 篇笔记/);
  await ask('查 公开收藏');
  fs.writeFileSync(file, contents.replace('source_id: id0', 'source_id: changed').replace('独特的关键词', '不应返回'));
  assert.match(await ask('1'), /重新查询/);
  await ask('查 公开');
  fs.unlinkSync(file);
  assert.match(await ask('1'), /重新查询/);
});

test('切换笔记库、查询超时、平台登录和未设置笔记库都有明确提示', async t => {
  const { vault, add } = setup(t);
  add('测试', '正文');
  let busy = true, selected = vault;
  const query = createSearch(account, () => ({ Vault: selected }), () => busy);
  const ask = async text => (await query(message(text)))?.text;
  assert.match(await ask('查 测试'), /完成登录/);
  busy = false;
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await ask('查 测试');
  t.mock.timers.tick(11 * 60 * 1000);
  assert.match(await ask('1'), /过期/);
  await ask('查 测试');
  selected = path.join(vault, '知乎');
  assert.match(await ask('1'), /笔记库已切换/);
  selected = path.join(vault, 'missing');
  assert.match(await ask('查 测试'), /选择笔记库/);
});

function writeMarkdown(vault, relative, body) {
  const file = path.join(vault, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

test('旧设置即使只查收藏也可按 Obsidian 文件名搜到个人笔记，原有保护仍生效', async t => {
  const { ask, vault, settings } = setup(t);
  writeMarkdown(vault, 'test2/我爱看的网页.md', '# 网址整理\n\n公开示例');
  writeMarkdown(vault, 'test/我爱看的网页.md', '受保护的内容');
  writeMarkdown(vault, 'test2/阅读清单.md', '---\ntitle: "书籍"\n---\n每周更新');
  const options = { AllNotes: false, ProtectedFolders: ['test'] };
  settings.ClawBotSearch = { [vault]: options };
  for (const input of ['查我爱看的网页', '查+我爱看的网页']) {
    assert.match(await ask(input), /找到 1 篇笔记[\s\S]*我爱看的网页 · test2/);
    assert.match(await ask('1'), /网址整理[\s\S]*公开示例/);
  }
  assert.match(await ask('查 阅读清单 更新'), /阅读清单 · test2/);
  assert.match(await ask('1'), /书籍[\s\S]*每周更新/);
  assert.match(await ask('查 书籍'), /书籍 · test2/);
  assert.match(await ask('查 受保护的内容'), /没有找到/);
});

test('全库可搜标题、文件名、正文和根目录，排除受保护的路径、链接和归档附件', async t => {
  const { ask, vault, settings } = setup(t);
  writeMarkdown(vault, '习惯.md', '# 阅读计划\n\n每月读书');
  writeMarkdown(vault, '工作/项目.md', '---\ntitle: 项目安排\nurl: ' + url + '\nextra: 不要搜索元数据\n---\n每月总结');
  writeMarkdown(vault, '工作/日记/2026/随笔.md', '每月私密记录');
  writeMarkdown(vault, '工作/日记素材/提纲.md', '每月提纲');
  writeMarkdown(vault, 'Hidden/日记.md', '每月私密记录');
  writeMarkdown(vault, '知乎/附件/a.md', '每月附件');
  writeMarkdown(vault, '.obsidian/配置.md', '每月配置');
  fs.symlinkSync(path.join(vault, 'Hidden'), path.join(vault, '跳转'), 'junction');
  settings.ClawBotSearch = { [vault.toUpperCase() + '\\']: { ProtectedFolders: ['工作\\日记', 'hidden'] } };
  const menu = await ask('查 每月');
  assert.match(menu, /找到 3 篇笔记/);
  assert.match(menu, /阅读计划/);
  assert.match(menu, /项目安排/);
  assert.match(menu, /提纲/);
  assert.doesNotMatch(menu, /随笔|附件|配置|跳转|Hidden/);
  assert.match(await ask('查 阅读计划'), /根目录/);
  assert.match(await ask('1'), /每月读书/);
  await ask('查 项目安排');
  const text = await ask('1');
  assert.ok(text.includes(url));
  assert.match(text, /每月总结/);
  assert.doesNotMatch(text, /extra|元数据/);
  assert.match(await ask('查 元数据'), /没有找到/);
  assert.match(await ask('查 私密'), /没有找到/);
});

test('保护来源、收藏根目录和嵌套子目录，解除后可重新搜索', async t => {
  const { ask, vault, add, settings } = setup(t);
  add('公开资料', '内容', { source: '语雀', folder: '阅读/公开' });
  add('家庭资料', '内容', { source: '语雀', folder: '阅读/家庭/文档' });
  add('同步资料', '内容');
  add('转发资料', '内容', { source: 'ClawBot' });
  const options = { ProtectedFolders: ['知乎', 'ClawBot\\收藏', '语雀/收藏/阅读/家庭'] };
  settings.ClawBotSearch = { [vault]: options };
  assert.match(await ask('查 资料'), /找到 1 篇笔记[\s\S]*公开资料/);
  options.ProtectedFolders = [];
  assert.match(await ask('查 资料'), /找到 4 篇笔记/);
  options.ProtectedFolders = ['..\\错误目录'];
  assert.match(await ask('查 资料'), /检查并保存/);
});

test('保护列表变化后旧列表、选文、翻页与长文续读失效，按库使用各自的保护列表', async t => {
  const { ask, settings, vault } = setup(t);
  writeMarkdown(vault, '私人/试读.md', '长文'.repeat(700) + '不可回传的尾段');
  const options = { ProtectedFolders: [] };
  settings.ClawBotSearch = { [vault]: options };
  for (const input of ['1', '列表', '9', '继续']) {
    options.ProtectedFolders = [];
    assert.match(await ask('查 试读'), /找到 1/);
    if (input === '继续') assert.match(await ask('1'), /继续/);
    options.ProtectedFolders = ['私人'];
    const response = await ask(input);
    assert.match(response, /搜索范围已更新/);
    assert.doesNotMatch(response, /试读|尾段/);
    assert.match(await ask('查 试读'), /没有找到/);
  }
  settings.Vault = path.join(vault, '另一个库');
  writeMarkdown(settings.Vault, '私人/其他试读.md', '新库未保护');
  assert.match(await ask('查 试读'), /其他试读/);
  settings.Vault = vault;
  assert.match(await ask('1'), /笔记库已切换/);
  assert.match(await ask('查 不可回传'), /没有找到/);
});

test('查找或读取过程中修改保护列表，发送前再次检查范围', async t => {
  const { add, vault } = setup(t);
  add('测试读物', '原始正文');
  let reads = 0, protectAt = 2;
  const query = createSearch(account, () => ({
    Vault: vault, ClawBotSearch: { [vault]: { ProtectedFolders: ++reads >= protectAt ? ['知乎'] : [] } }
  }), () => false);
  assert.match((await query(message('查 测试'))).text, /搜索范围已更新/);
  protectAt = reads + 4;
  assert.match((await query(message('查 测试'))).text, /测试读物/);
  assert.match((await query(message('1'))).text, /搜索范围已更新/);
});

test('微信后台处理首条时中断，第二次启动按新游标继续，恢复整批未完成的消息', { timeout: 15000 }, async t => {
  const { vault } = setup(t);
  const root = path.join(vault, '.worker');
  const state = path.join(root, 'state', 'clawbot');
  fs.mkdirSync(state, { recursive: true });
  for (const name of ['clawbot.mjs', 'login.mjs', 'desktop-platform.mjs', 'bot-search.mjs', 'bot-inbox.mjs', 'bot-core.mjs', 'bot-notes.mjs', 'archive-history.mjs'])
    fs.copyFileSync(new URL('../' + name, import.meta.url), path.join(root, name));
  fs.writeFileSync(path.join(root, 'state', 'settings.json'), JSON.stringify({ Vault: vault }));
  const batch = ['首条', '第二条', '第三条'].map((text, i) => {
    const msg = message('存 ' + text, { context_token: 'ctx' + i });
    msg.item_list[0].msg_id = String(800000 + i);
    return msg;
  });
  let worker;
  const replies = [], cursors = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (req.url.endsWith('/getupdates')) {
      cursors.push(JSON.parse(raw).get_updates_buf);
      if (cursors.length === 1) return res.end(JSON.stringify({ msgs: batch, get_updates_buf: 'next' }));
      if (replies.length === 3) worker.stdin.end();
      return setTimeout(() => res.end('{}'), 20);
    }
    if (req.url.endsWith('/sendmessage')) {
      replies.push(JSON.parse(raw).msg.context_token);
      if (replies.length === 1) { worker.kill(); return; }
    }
    res.end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const baseUrl = 'http://127.0.0.1:' + server.address().port;
    fs.writeFileSync(path.join(state, 'account.json'), JSON.stringify({ ...account, token: 'mock', baseUrl }));
    for (let round = 0; round < 2; round++) {
      worker = spawn(process.execPath, ['clawbot.mjs', '--desktop'], { cwd: root, windowsHide: true, signal: t.signal });
      worker.stdin.write(JSON.stringify({ cmd: 'init', value: 'test-key' }) + '\n');
      const [code] = await once(worker, 'exit');
      if (round) assert.equal(code, 0);
      assert.equal(fs.readFileSync(path.join(state, 'cursor.txt'), 'utf8'), 'next');
    }
    assert.deepEqual(replies, ['ctx0', 'ctx1', 'ctx2']);
    assert.deepEqual(cursors.slice(0, 2), ['', 'next']);
    assert.equal(fs.readdirSync(path.join(vault, 'ClawBot'), { recursive: true }).filter(n => n.endsWith('.md')).length, 3);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test('后台程序用当前消息的上下文回复，查询不生成笔记，登录和普通转发照常处理', { timeout: 15000 }, async t => {
  const { vault, add } = setup(t);
  add('模拟密语', '正文开头' + '文'.repeat(1100) + '尾段', { link: url });
  writeMarkdown(vault, '个人/模拟密语.md', '保护内容');
  // 从临时目录启动后台程序，使用独立的设置和虚拟账号，全程只访问本机模拟接口。
  const root = path.join(vault, '.worker');
  const state = path.join(root, 'state', 'clawbot');
  fs.mkdirSync(state, { recursive: true });
  for (const name of ['clawbot.mjs', 'login.mjs', 'desktop-platform.mjs', 'bot-search.mjs', 'bot-inbox.mjs', 'bot-core.mjs', 'bot-notes.mjs', 'archive-history.mjs'])
    fs.copyFileSync(new URL('../' + name, import.meta.url), path.join(root, name));
  fs.writeFileSync(path.join(root, 'state', 'settings.json'), JSON.stringify({
    Vault: vault, ClawBotSearch: { [vault]: { ProtectedFolders: ['个人'] } }
  }));
  const texts = ['查+模拟密语', '1', '继续', '0', '普通备忘', '登录B站', '查 模拟密语', '0', '存 查收快递'];
  const msgs = texts.map((text, i) => {
    const msg = message(text, { context_token: 'context-' + i });
    msg.item_list[0].msg_id = String(900000 + i);
    return msg;
  });
  const replies = [];
  let worker;
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (req.url.endsWith('/sendmessage')) replies.push(JSON.parse(raw).msg);
    if (req.url.endsWith('/getupdates')) {
      if (msgs.length) return res.end(JSON.stringify({ msgs: msgs.splice(0) }));
      worker.stdin.end();
    }
    res.end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const baseUrl = 'http://127.0.0.1:' + server.address().port;
    fs.writeFileSync(path.join(state, 'account.json'), JSON.stringify({ ...account, token: 'mock', baseUrl }));
    worker = spawn(process.execPath, ['clawbot.mjs'], { cwd: root, windowsHide: true, signal: t.signal });
    let errors = '';
    worker.stderr.on('data', data => { errors += data; });
    const [code] = await once(worker, 'exit');
    assert.equal(code, 0, errors);
  } finally {
    server.close();
    server.closeAllConnections();
  }
  assert.equal(replies.length, texts.length);
  replies.forEach((msg, i) => {
    assert.equal(msg.context_token, 'context-' + i);
    assert.equal(msg.to_user_id, account.userId);
  });
  const answers = replies.map(msg => msg.item_list[0].text_item.text);
  assert.match(answers[0], /找到 1 篇笔记[\s\S]*模拟密语/);
  assert.match(answers[1], /正文开头[\s\S]+继续/);
  assert.match(answers[2], /尾段/);
  assert.match(answers[3], /退出查询/);
  assert.match(answers[4], /未保存.*存 文字/);
  assert.match(answers[5], /登录页/);
  assert.match(answers[6], /请先完成登录/);
  assert.match(answers[7], /取消登录/);
  assert.match(answers[8], /已保存[\s\S]*ClawBot\/账号-/);
  const directory = fs.readdirSync(path.join(vault, 'ClawBot')).find(name => name.startsWith('账号-'));
  const notes = fs.readdirSync(path.join(vault, 'ClawBot', directory));
  assert.deepEqual(notes, ['查收快递 - 900008.md']);
  assert.equal(fs.existsSync(path.join(vault, 'ClawBot', '收藏')), false);
  assert.doesNotMatch(fs.readFileSync(path.join(state, 'chat.log'), 'utf8'), /模拟密语|正文开头|example\.org|尾段/);
});
