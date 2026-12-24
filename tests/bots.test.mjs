import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createBot } from '../bot-core.mjs';
import { startArchive } from '../archive.mjs';
import { BOT_FOLDERS, saveNote } from '../bot-notes.mjs';
import { createTransport as qqbot } from '../bot-qqbot.mjs';
import { createTransport as wecom } from '../bot-wecom.mjs';
import { createSession } from '../bot-worker.mjs';
import { createTransport as feishu } from '../bot-feishu.mjs';
import { createTransport as dingtalk } from '../bot-dingtalk.mjs';

const app = { appId: 'app', appSecret: 'fake-secret', pairCode: 'A01234BCDE' };
function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'guicang-bots-'));
  const vault = path.join(base, 'vault');
  const state = path.join(base, 'state', 'clawbot');
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(vault);
  const protect = (...folders) => fs.writeFileSync(path.join(base, 'state', 'settings.json'), JSON.stringify({
    Vault: vault, Browser: 'edge', ClawBotSearch: { [vault]: { ProtectedFolders: folders } }
  }));
  protect('私密');
  fs.mkdirSync(path.join(vault, '私密'));
  fs.writeFileSync(path.join(vault, '私密', '隐藏标题.md'), '藏起来的内容');
  fs.writeFileSync(path.join(vault, '测试文章.md'), '---\nurl: "https://example.org/link"\n---\n开篇' + '很长'.repeat(600) + '读到末尾');
  const events = [];
  const publish = (event, data) => events.push({ event, ...data });
  const sessions = [];
  t.after(async () => {
    for (const bot of sessions) await bot.close();
    fs.rmSync(base, { recursive: true, force: true });
  });
  return { base, state, vault, protect, events, publish, sessions };
}
const message = (id, text, sender = 'me') => ({ id, botId: 'app', direct: true, sender, items: [{ type: 'text', text }] });

function boundBot(f, channel, userId = 'me') {
  const replies = [];
  const bot = createBot({ ...f, channel, userId, botId: 'app', sendText: (to, text) => {
    assert.equal(to.sender, userId);
    replies.push(text);
  } });
  f.sessions.push(bot);
  return { replies, send: (id, text, extra) => bot.handle({ ...message(id, text, userId), ...extra }) };
}

test('五个入口都能存多行正文，去掉指令，查找和保护规则照常生效', async t => {
  const f = fixture(t);
  for (const [channel, folder] of Object.entries(BOT_FOLDERS)) {
    const { send, replies } = boundBot(f, channel);
    const title = '查明天的安排' + folder;
    const content = title + '\n第二行原文';
    await send('one', '存 ' + content);
    await send('one', '存 ' + content);
    assert.equal(replies.length, 1);
    const saved = f.events.at(-1);
    assert.equal(saved.event, 'saved');
    const [source, account, file] = path.relative(f.vault, saved.file).split(path.sep);
    assert.equal(source, folder);
    assert.match(account, /^账号-[0-9a-f]{12}$/);
    assert.equal(file, title + ' - one.md');
    assert.ok(replies[0].includes(folder + '/' + account));
    const body = fs.readFileSync(saved.file, 'utf8');
    assert.ok(body.includes(content));
    assert.doesNotMatch(body, /存 查/);
    await send('two', '存　' + title);
    assert.equal(fs.readdirSync(path.dirname(saved.file)).length, 2);
    await send('q', '查 ' + title);
    assert.match(replies.at(-1), /找到 2 篇/);
    await send('choose', '1');
    assert.doesNotMatch(replies.at(-1), /收到时间/);
    f.protect(folder + '/' + account);
    await send('protected', '查 ' + title);
    assert.match(replies.at(-1), /没有找到/);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(f.state, 'chat.log'), 'utf8'), /查明天的安排|第二行原文/);
});

test('纯文字必须同条发「存 空格 正文」，单独发存、引用、加号或冒号都不保存也不等下一条', async t => {
  const f = fixture(t);
  for (const channel of Object.keys(BOT_FOLDERS)) {
    const { send, replies } = boundBot(f, channel);
    for (const extra of [{ direct: false }, { sender: 'other' }, { botId: 'other' }, { action: true }]) {
      await send('ignore', '存 不能写入', extra);
    }
    assert.equal(replies.length, 0);
    const ignored = ['存', '普通备忘', '存   ', '存+内容', '存＋内容', '存：内容', '存:内容', '存款记录', '存\n正文', '存\t正文'];
    for (const [i, text] of ignored.entries()) await send('ignored' + i, text);
    await send('quote', '', { items: [{ type: 'text', text: '存', quote: '引用原文' }] });
    assert.doesNotMatch(replies.join('\n'), /下一条|已保存|等待/);
    await send('start', '存');
    await send('query', '查 测试文章');
    assert.match(replies.at(-1), /找到 1 篇/);
    await send('again', '存');
    await send('read', '1');
    assert.match(replies.at(-1), /开篇/);
  }
  assert.deepEqual(f.events, []);
  assert.deepEqual(fs.readdirSync(f.vault).sort(), ['测试文章.md', '私密'].sort());
  assert.doesNotMatch(fs.readFileSync(path.join(f.state, 'chat.log'), 'utf8'), /普通备忘|引用原文|存款记录/);
});

test('无法识别的条目不会让普通文字误存，带分享链接的消息仍可直接归档', async t => {
  const f = fixture(t);
  const { send, replies } = boundBot(f, 'clawbot');
  const placeholder = { type: 'unsupported', text: '未识别的内容' };
  await send('empty', '', { items: [placeholder] });
  assert.match(replies.at(-1), /没有链接或内容/);
  await send('plain', '', { items: [{ type: 'text', text: '不要保存的文字' }, placeholder] });
  assert.match(replies.at(-1), /未保存/);
  assert.deepEqual(f.events, []);
  await send('card', '', { items: [placeholder, { type: 'text', text: '[链接] 原文\nhttps://example.org/news' }] });
  const [saved] = f.events;
  assert.equal(path.dirname(saved.file), path.join(f.vault, 'ClawBot', '收藏'));
  assert.ok(fs.readFileSync(saved.file, 'utf8').includes('https://example.org/news'));
  assert.doesNotMatch(fs.readFileSync(path.join(f.state, 'chat.log'), 'utf8'), /不要保存的文字/);
});

test('图片、视频、文件和语音直接归档，不依赖存命令或前一条消息', async t => {
  const f = fixture(t);
  for (const [channel, folder] of Object.entries(BOT_FOLDERS)) {
    const { send } = boundBot(f, channel);
    for (const type of ['image', 'video', 'file', 'voice']) {
      if (type === 'video') await send('only', '存');
      await send(type, '', { items: [{ type, name: '附件.txt', extension: '.amr', load: () => Buffer.from(type) }] });
      const file = f.events.at(-1).file;
      assert.equal(path.dirname(file), path.join(f.vault, folder, '收藏'));
      const link = /\]\((\.\.\/附件\/[^)]+)\)/.exec(fs.readFileSync(file, 'utf8'))[1];
      assert.equal(fs.readFileSync(path.resolve(path.dirname(file), link), 'utf8'), type);
    }
  }
});

test('存命令只取空格后的正文，忽略引用，不对正文里的链接另行补抓', async t => {
  const f = fixture(t);
  const { send } = boundBot(f, 'clawbot');
  const text = '存   查收资料\n参考 https://mp.weixin.qq.com/s/sample';
  await send('text', '', { items: [{ type: 'text', text, quote: '引用原文' }] });
  assert.deepEqual(f.events.map(e => e.event), ['saved']);
  const body = fs.readFileSync(f.events[0].file, 'utf8');
  assert.match(body, /查收资料\n参考 <https:\/\/mp.weixin.qq.com\/s\/sample>/);
  assert.doesNotMatch(body, /引用原文|存   查收/);
});

test('同平台换绑后相同消息号分开保存，重连仍使用相同账号目录', async t => {
  const f = fixture(t);
  const owner = 'ou_abc123';
  await boundBot(f, 'feishu', owner).send('repeat', '存 会议记录');
  await boundBot(f, 'feishu', 'other').send('repeat', '存 会议记录');
  const again = boundBot(f, 'feishu', owner);
  await again.send('repeat', '存 会议记录');
  await again.send('another', '存 登录时的注意事项');
  const files = f.events.filter(e => e.event === 'saved').map(e => e.file);
  assert.equal(files.length, 3);
  assert.notEqual(path.dirname(files[0]), path.dirname(files[1]));
  assert.equal(path.dirname(files[0]), path.dirname(files[2]));
  assert.ok(files.every(file => !file.includes(owner) && fs.existsSync(file)));
  assert.equal(f.events.at(-1).title, '登录时的注意事项');
});

test('配对仅限对应应用的私聊，发送失败可以重试，成功后不能被重新认领', async t => {
  const f = fixture(t);
  let receive, reject = true;
  const calls = [];
  const transport = {
    connect(fn) { receive = fn; }, close() {},
    async sendText(target, text) {
      calls.push([target.sender, text]);
      if (reject) throw new Error('private diagnostic');
    }
  };
  const session = createSession({ ...f, channel: 'feishu', config: app, transport });
  f.sessions.push(session);
  await session.start();
  const pair = message('1', '绑定 ' + app.pairCode);
  await receive({ ...pair, direct: false });
  await receive({ ...pair, botId: 'other' });
  await receive({ ...pair, action: true });
  await receive(message('2', '绑定 0000000000'));
  await receive(message('3', '查测试文章'));
  assert.equal(calls.length, 0);
  await receive(pair);
  await receive(message('4', '查测试文章'));
  assert.equal(calls.length, 1);
  assert.doesNotMatch(JSON.stringify(f.events), /private diagnostic|A01234BCDE|fake-secret|paired/);
  reject = false;
  await receive(pair);
  await receive({ ...pair, sender: 'other' });
  await receive(message('5', '查测试文章', 'other'));
  await receive(pair);
  assert.deepEqual(f.events.filter(x => x.event === 'paired'), [{ event: 'paired', userId: 'me' }]);
  assert.equal(calls.length, 2);
  assert.equal(fs.existsSync(path.join(f.state, 'chat.log')), false);
});

test('飞书私聊保存图文，验证卡片操作来源、一次性选择和保护列表变更', async t => {
  const f = fixture(t);
  const callbacks = {}, sent = [], gets = [];
  let failCard = false;
  const client = {
    on(key, fn) { callbacks[key] = fn; }, async connect() {}, async disconnect() {},
    async send(sender, content) {
      if (failCard && content.card) throw new Error('no card');
      sent.push({ sender, ...content });
      return { messageId: 'sent' + sent.length };
    },
    rawClient: { im: { v1: { messageResource: { async get(req) {
      gets.push(req);
      return { getReadableStream: () => Readable.from([Buffer.from('image data')]) };
    } } } } }
  };
  const transport = feishu(app, options => {
    assert.equal(options.transport, 'websocket');
    assert.equal(options.safety.batch.text.delayMs, 0);
    return client;
  });
  const session = createSession({ ...f, channel: 'feishu', config: app, transport });
  f.sessions.push(session);
  await session.start();
  let seq = 0;
  const send = (content, extra) => callbacks.message({ senderId: 'ou_me', chatType: 'p2p', chatId: 'oc_dm',
    messageId: 'om_' + ++seq, content, rawContentType: 'text', ...extra });
  const bind = '绑定 ' + app.pairCode;
  await send(bind, { chatType: 'group' });
  await send(bind, { raw: { sender: { sender_type: 'app' } } });
  assert.equal(sent.length, 0);
  await send(bind);
  const image = { messageId: 'om_photo', rawContentType: 'post', resources: [{ type: 'image', fileKey: 'img_key' }] };
  await send('图片', { ...image, senderId: 'ou_other' });
  assert.equal(gets.length, 0);
  await send('图文笔记', image);
  await send('图文笔记', image);
  assert.deepEqual(gets, [{ path: { message_id: 'om_photo', file_key: 'img_key' }, params: { type: 'image' } }]);
  const saved = f.events.filter(x => x.event === 'saved');
  assert.equal(saved.length, 1);
  assert.equal(path.dirname(saved[0].file), path.join(f.vault, '飞书', '收藏'));
  assert.match(fs.readFileSync(saved[0].file, 'utf8'), /图文笔记/);
  await send('存 飞书随手记');
  assert.equal(f.events.at(-1).title, '飞书随手记');
  assert.match(path.relative(f.vault, f.events.at(-1).file), /^飞书[\\/]账号-[0-9a-f]{12}[\\/]/);
  await send('查隐藏标题');
  assert.match(sent.at(-1).text, /没有找到/);
  await send('查+测试文章');
  function click() {
    const action = sent.at(-1).card.elements[1].actions[0];
    return { action, messageId: 'sent' + sent.length, chatId: 'oc_dm', operator: { openId: 'ou_me' } };
  }
  const choose = click(), old = sent.length;
  assert.equal(choose.action.value.command, '1');
  await callbacks.cardAction({ ...choose, operator: { openId: 'ou_other' } });
  await callbacks.cardAction({ ...choose, chatId: 'oc_else' });
  await callbacks.cardAction({ ...choose, messageId: 'else' });
  assert.equal(sent.length, old);
  await callbacks.cardAction(choose);
  await callbacks.cardAction(choose);
  assert.equal(sent.length, old + 1);
  assert.match(sent.at(-1).card.elements[0].text.content, /https:\/\/example.org\/link[\s\S]*开篇/);
  assert.equal(click().action.value.command, '继续');
  f.protect('私密', '新增');
  await callbacks.cardAction(click());
  assert.match(sent.at(-1).text, /搜索范围已更新/);
  failCard = true;
  await send('查 测试文章');
  assert.match(sent.at(-1).text, /1\. 测试文章/);
  await transport.sendImage({ sender: 'ou_me' }, saved[0].file);
  assert.ok(Buffer.isBuffer(sent.at(-1).image.source));
  assert.ok(sent.every(x => x.sender === 'ou_me'));
  assert.doesNotMatch(fs.readFileSync(path.join(f.state, 'chat.log'), 'utf8'), /测试文章|开篇|A01234BCDE/);
});

test('钉钉 Stream 恢复绑定，拒绝群聊、跨组织及其他账号，数字续读、附件下载和原图单发', async t => {
  const f = fixture(t);
  const sent = [], ack = [], uploads = [], downloads = [];
  let callback, pending, seq = 0;
  class Client {
    registerCallbackListener(topic, fn) { callback = fn; }
    socketCallBackResponse(id) { ack.push(id); }
    async connect() { this.connected = true; }
    disconnect() {}
  }
  const request = async (url, options) => {
    if (url.endsWith('/oauth2/accessToken')) return Response.json({ accessToken: 'mock', expireIn: 7200 });
    if (url.startsWith('https://oapi.dingtalk.com/media/upload?')) {
      uploads.push(options.body.get('media'));
      return Response.json({ media_id: '@sample', errcode: 0 });
    }
    if (url === 'https://example.org/download') return new Response('document');
    assert.equal(options.headers['x-acs-dingtalk-access-token'], 'mock');
    const data = JSON.parse(options.body);
    if (url.endsWith('/robot/messageFiles/download')) {
      downloads.push(data);
      return Response.json({ downloadUrl: 'https://example.org/download' });
    }
    assert.equal(url, 'https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend');
    sent.push({ ...data, params: JSON.parse(data.msgParam) });
    return Response.json({ processQueryKey: 'sent' });
  };
  const config = { ...app, robotCode: 'robot', userId: 'me' };
  const transport = dingtalk(config, Client, request);
  const connect = transport.connect;
  transport.connect = (receive, status) => connect(msg => pending = receive(msg), status);
  const session = createSession({ ...f, config, channel: 'dingtalk', transport });
  f.sessions.push(session);
  await session.start();
  assert.equal(f.events.at(-1).level, 'success');
  async function send(content, extra) {
    const id = String(++seq);
    pending = null;
    callback({ headers: { messageId: id }, data: JSON.stringify({
      msgId: 'msg:/' + id, robotCode: 'robot', conversationType: '1', senderStaffId: 'me', chatbotCorpId: 'corp',
      senderCorpId: 'corp', msgtype: 'text', text: { content }, sessionWebhook: 'secret-url', ...extra
    }) });
    await pending;
  }
  for (const extra of [{ robotCode: 'other' }, { conversationType: '2' }, { senderCorpId: 'else' }, { senderStaffId: 'other' }])
    await send('查测试文章', extra);
  assert.equal(sent.length, 0);
  await send('查 测试文章');
  assert.match(sent.at(-1).params.content, /1\. 测试文章/);
  await send('1');
  assert.match(sent.at(-1).params.content, /开篇[\s\S]*继续/);
  await send('继续');
  assert.match(sent.at(-1).params.content, /读到末尾/);
  await send('', { msgtype: 'file', content: { downloadCode: 'code', fileName: '文档.txt' } });
  assert.deepEqual(downloads, [{ robotCode: 'robot', downloadCode: 'code' }]);
  const saved = f.events.find(x => x.event === 'saved');
  assert.equal(path.dirname(saved.file), path.join(f.vault, '钉钉', '收藏'));
  const dir = path.join(f.vault, '钉钉', '附件');
  const doc = fs.readdirSync(dir, { recursive: true }).find(x => x.endsWith('.txt'));
  assert.equal(fs.readFileSync(path.join(dir, doc), 'utf8'), 'document');
  await send('存 钉钉随手记');
  assert.equal(f.events.at(-1).title, '钉钉随手记');
  assert.match(path.relative(f.vault, f.events.at(-1).file), /^钉钉[\\/]账号-[0-9a-f]{12}[\\/]/);
  await transport.sendImage({ sender: 'me' }, saved.file);
  assert.equal(uploads[0].name, '归仓登录.png');
  assert.equal(sent.at(-1).msgKey, 'sampleFile');
  assert.equal(sent.at(-1).params.mediaId, '@sample');
  assert.ok(sent.every(x => x.robotCode === 'robot' && x.userIds.join() === 'me'));
  assert.equal(ack.length, seq);
  assert.doesNotMatch(JSON.stringify(sent), /secret-url/);
});

test('同名用户同时登录，二维码和抓取回执只回原平台、原绑定', async t => {
  const f = fixture(t);
  const out = [];
  function create(channel, botId = 'app') {
    const bot = createBot({ ...f, channel, userId: 'me', botId,
      sendImage: (target, file) => out.push([channel, botId, target.sender, file]),
      sendText: (target, text) => out.push([channel, botId, target.sender, text]) });
    f.sessions.push(bot);
    return bot;
  }
  const a = create('feishu'), b = create('dingtalk'), c = create('feishu', 'replacement');
  const dir = path.join(f.state, 'logins');
  await a.handle(message('feishu-1', '登录B站'));
  await b.handle(message('dingtalk-1', '登录知乎'));
  const logins = fs.readdirSync(dir).map(name => JSON.parse(fs.readFileSync(path.join(dir, name))));
  assert.equal(logins.length, 2);
  const { id } = logins.find(x => x.plugin === 'bilibili');
  const write = (n, data) => fs.writeFileSync(path.join(dir, id + '.out.' + n + '.json'), JSON.stringify(data));
  write(1, { type: 'choose', methods: [{ key: 'wechat' }] });
  await b.check();
  await a.check();
  assert.match(out.at(-1)[3], /微信扫码/);
  await a.handle(message('feishu-2', '1'));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, id + '.input.json'))), { choice: 'wechat' });
  write(2, { type: 'qr', method: 'wechat', file: 'qr.png' });
  out.length = 0;
  await b.check();
  await c.check();
  assert.equal(out.length, 0);
  await a.check();
  assert.deepEqual(out.at(-1), ['feishu', 'app', 'me', 'qr.png']);
  await a.handle(message('feishu-3', '0'));
  await a.handle(message('feishu-4', 'https://www.zhihu.com/question/123/answer/456'));
  const clips = path.join(f.state, 'clips');
  const task = JSON.parse(fs.readFileSync(path.join(clips, 'feishu-4.json')));
  assert.equal(task.channel, 'feishu');
  assert.equal(task.plugin, 'zhihu');
  assert.ok(task.bindingId);
  const receipt = path.join(clips, 'feishu-4.result.json');
  fs.writeFileSync(receipt, JSON.stringify({ ok: true, toUser: 'me', task, title: '网页' }));
  out.length = 0;
  await b.check();
  await c.check();
  assert.equal(out.length, 0);
  assert.ok(fs.existsSync(receipt));
  await a.check();
  assert.deepEqual(out, [['feishu', 'app', 'me', '📄 全文已补进笔记：网页']]);
  assert.equal(fs.existsSync(receipt), false);
});

test('五个入口直接发送相同链接，浏览器逆序写回原收藏目录，再由各自的机器人回复', async t => {
  const f = fixture(t);
  const plugin = { id: 'f'.repeat(32), key: 'wechat', name: '微信' };
  const server = await startArchive({ plugins: [plugin], settingsFile: path.join(f.base, 'state', 'settings.json'), port: 0 });
  f.sessions.push(server);
  async function post(route, data) {
    const response = await fetch('http://127.0.0.1:' + server.port + route, { method: 'POST',
      headers: { origin: 'chrome-extension://' + plugin.id, 'content-type': 'application/json' }, body: JSON.stringify(data) });
    const answer = await response.json();
    assert.equal(response.status, 200, answer.error);
    return answer;
  }
  const replies = [];
  const channels = BOT_FOLDERS;
  for (const channel of Object.keys(channels)) {
    const bot = createBot({ ...f, channel, botId: 'app', userId: 'me',
      sendText: (target, text) => replies.push([channel, text]) });
    f.sessions.push(bot);
    await bot.handle(message(channel + '-1234', 'https://mp.weixin.qq.com/s/sample'));
  }
  const next = async () => (await post('/clip/next', { browser: 'edge' })).task;
  const tasks = [];
  for (const _ of Object.keys(channels)) tasks.push(await next());
  replies.length = 0;
  for (const task of tasks.reverse()) {
    assert.ok(task);
    const { token } = await post('/clip/start', { token: task.token, id: task.noteId, source: task.url, title: '同名文章' });
    await post('/archive/' + token + '/finish', { body: '原文属于 ' + task.token });
  }
  for (const bot of f.sessions) if (bot !== server) await bot.check();
  for (const [key, source] of Object.entries(channels)) {
    const file = path.join(f.vault, source, '收藏', '同名文章 - ' + key + '-1234.md');
    const body = fs.readFileSync(file, 'utf8');
    assert.ok(body.includes('source_plugin: "' + source + '"'));
    assert.ok(body.includes('原文属于 ' + key + '-1234'));
    assert.ok(body.includes('## ' + source + ' 收到的消息'));
    assert.deepEqual(replies.filter(([channel]) => channel === key), [[key, '📄 全文已补进笔记：同名文章']]);
  }
});

test('普通笔记里提及的网址不自动打开，单发 HTTPS 网址和链接卡片可以抓取', async t => {
  const { vault } = fixture(t);
  for (const key of ['feishu', 'dingtalk']) {
    const save = (id, text) => saveNote(message(key + id, text), vault, key);
    assert.ok(!(await save(1, '随手记 https://example.org/memo')).clip);
    assert.ok(!(await save(2, 'https://127.0.0.1/page')).clip);
    assert.equal((await save(3, 'https://example.org/post')).clip.mode, 'article');
    assert.equal((await save(4, '[链接] 网页\nhttps://example.org/post')).clip.mode, 'article');
  }
});

test('五端入队后立刻退出，重启按顺序处理文字和附件，隔离账号、加密内容、去重', async t => {
  const f = fixture(t);
  for (const [channel, folder] of Object.entries(BOT_FOLDERS)) {
    const replies = [], downloads = [];
    function start(userId = 'me') {
      const bot = createBot({ ...f, channel, userId, botId: 'app', inboxKey: 'test-desktop-key',
        sendText(to, text) { replies.push([to.sender, text]); },
        loadMedia(ref) { downloads.push(ref); return Buffer.from('attachment-content'); } });
      f.sessions.push(bot);
      return bot;
    }
    const old = start();
    const text = message('text', '存 断点恢复专用密语');
    const file = { ...message('file', ''), items: [{ type: 'file', name: '材料.txt', ref: 'test-private-download-id' }] };
    old.handle(text);
    old.handle(file);
    old.handle(text);
    old.close();
    assert.equal(replies.length, 0);
    assert.deepEqual(downloads, []);
    const dir = path.join(f.base, 'state', 'bots', 'pending');
    for (const filename of fs.readdirSync(dir)) {
      const blob = fs.readFileSync(path.join(dir, filename));
      assert.ok(!blob.includes('断点恢复专用密语') && !blob.includes('test-private-download-id'));
    }
    const another = start('someone');
    await another.recover();
    another.close();
    assert.equal(replies.length, 0);
    const restored = start();
    await restored.recover();
    assert.equal(replies.length, 2);
    assert.ok(replies.every(([sender]) => sender === 'me'));
    assert.match(replies[0][1], /断点恢复专用密语/);
    assert.match(replies[1][1], /材料/);
    assert.equal(fs.readFileSync(path.join(f.vault, folder, '附件', 'file', '材料.txt'), 'utf8'), 'attachment-content');
    await restored.handle(text);
    await restored.handle(file);
    restored.close();
    await start().recover();
    assert.equal(replies.length, 2);
    assert.deepEqual(downloads, ['test-private-download-id']);
  }
});

test('笔记库暂时掉线时缓存已下载附件，切换库不串写，恢复原库后无需重新下载', async t => {
  const f = fixture(t);
  const settings = path.join(f.base, 'state', 'settings.json');
  const file = { ...message('cached', ''), items: [{ type: 'file', ref: 'expiring' }] };
  let attempts = 0;
  function start() {
    const bot = createBot({ ...f, channel: 'wecom', userId: 'me', botId: 'app', sendText() {},
      loadMedia: () => {
        attempts++;
        if (attempts > 1) throw new Error('下载地址已过期');
        return { buffer: Buffer.from('private-bytes'), filename: '报告.txt' };
      } });
    f.sessions.push(bot);
    return bot;
  }
  const offline = path.join(f.base, 'later');
  fs.writeFileSync(settings, JSON.stringify({ Vault: offline }));
  const first = start();
  await first.handle(file);
  first.close();
  assert.equal(f.events.at(-1).level, 'error');
  f.protect();
  const other = start();
  await other.recover();
  other.close();
  assert.equal(fs.existsSync(path.join(f.vault, '企业微信')), false);
  fs.mkdirSync(offline);
  fs.writeFileSync(settings, JSON.stringify({ Vault: offline }));
  await start().recover();
  assert.equal(attempts, 1);
  assert.equal(fs.readFileSync(path.join(offline, '企业微信', '附件', 'cached', '报告.txt'), 'utf8'), 'private-bytes');
  assert.equal(f.events.filter(e => e.event === 'saved').length, 1);
});

test('附件写入后中断，恢复不会重复下载或生成第二份附件', async t => {
  const f = fixture(t);
  let count = 0;
  function start() {
    const bot = createBot({ ...f, channel: 'dingtalk', userId: 'me', botId: 'app', sendText() {},
      loadMedia: () => { count++; return Buffer.from('cached bytes'); } });
    f.sessions.push(bot);
    return bot;
  }
  const notes = path.join(f.vault, '钉钉', '收藏');
  const media = path.join(f.vault, '钉钉', '附件', 'detail');
  // 用同名目录模拟笔记写入失败，保留已完成的附件。
  const obstacle = path.join(notes, '报告 - detail.md');
  fs.mkdirSync(obstacle, { recursive: true });
  const first = start();
  await first.handle({ ...message('detail', ''), items: [{ type: 'file', ref: 'file-key', name: '报告.txt' }] });
  assert.equal(f.events.at(-1).level, 'error');
  assert.deepEqual(fs.readdirSync(media), ['报告.txt']);
  first.close();
  fs.rmdirSync(obstacle);
  await start().recover();
  assert.equal(count, 1);
  assert.deepEqual(fs.readdirSync(media), ['报告.txt']);
  assert.deepEqual(fs.readdirSync(notes), ['报告 - detail.md']);
  assert.equal(f.events.at(-1).event, 'saved');
});

test('QQ 仅接收本人 C2C，保存图片、收发配对和查询，用原消息编号回图', async t => {
  const f = fixture(t);
  const handlers = {}, replies = [], images = [];
  let downloaded = 0, seq = 0;
  class Client {
    constructor(options) { assert.equal(options.intents, 1 << 25); }
    on(key, cb) { handlers[key] = cb; }
    async start() { handlers.ready(); }
    sendText(to, text) { replies.push([to, text]); }
    sendImage(to, input) { images.push([to, input]); }
    stop() {}
  }
  const transport = qqbot(app, Client, async () => { downloaded++; return new Response('qq-image'); });
  const session = createSession({ ...f, channel: 'qqbot', config: app, transport });
  f.sessions.push(session);
  await session.start();
  const send = (content, extra) => handlers.message({}, { kind: 'c2c', author: { id: 'me' }, messageId: String(++seq), content, ...extra });
  const pair = '绑定 ' + app.pairCode;
  await send(pair, { kind: 'group' });
  await send(pair, { author: { id: 'bot', isBot: true } });
  assert.equal(replies.length, 0);
  await send(pair);
  assert.match(replies[0][1], /身份/);
  const photo = { attachments: [{ content_type: 'image/png', url: 'https://gchat.qpic.cn/photo' }] };
  await send('', { ...photo, author: { id: 'other' } });
  assert.equal(downloaded, 0);
  await send('', photo);
  assert.equal(downloaded, 1);
  assert.equal(path.dirname(f.events.at(-1).file), path.join(f.vault, 'QQ', '收藏'));
  await send('存 腾讯私聊备忘');
  assert.equal(f.events.at(-1).title, '腾讯私聊备忘');
  await send('查 测试文章');
  assert.match(replies.at(-1)[1], /找到 1 篇/);
  assert.deepEqual(replies.at(-1)[0], { scope: 'c2c', targetId: 'me', msgId: String(seq) });
  await transport.sendImage({ sender: 'me', context: 'id' }, 'qr.png');
  assert.deepEqual(images, [[{ scope: 'c2c', targetId: 'me', msgId: 'id' }, { localPath: 'qr.png' }]]);
});

test('企业微信长连接鉴权、单聊配对、加密媒体下载、语音转写、文字和原图回复', async t => {
  const f = fixture(t);
  const handlers = {}, replies = [], images = [], downloads = [];
  class Client {
    constructor(options) { assert.equal(options.botId, app.appId); }
    on(name, fn) { handlers[name] = fn; }
    connect() { handlers.authenticated(); }
    disconnect() {}
    sendMessage(to, body) { replies.push([to, body.markdown.content]); }
    downloadFile(url, key) { downloads.push([url, key]); return { buffer: Buffer.from('doc'), filename: '工作.txt' }; }
    uploadMedia(bytes, options) { assert.equal(options.type, 'image'); return { media_id: 'qr' }; }
    sendMediaMessage(...args) { images.push(args); }
  }
  const transport = wecom(app, Client);
  const session = createSession({ ...f, channel: 'wecom', config: app, transport });
  f.sessions.push(session);
  await session.start();
  let seq = 0;
  const send = (content, extra) => handlers.message({ body: { chattype: 'single', aibotid: 'app', from: { userid: 'me' },
    msgid: String(++seq), msgtype: 'text', text: { content }, ...extra } });
  const pair = '绑定 ' + app.pairCode;
  await send(pair, { chattype: 'group' });
  await send(pair, { aibotid: 'other' });
  assert.equal(replies.length, 0);
  await send(pair);
  assert.match(replies[0][1], /身份/);
  await send('存 会议');
  assert.equal(f.events.at(-1).title, '会议');
  const file = { msgtype: 'file', file: { url: 'https://work.weixin.qq.com/doc', aeskey: 'mock' } };
  await send('', { ...file, from: { userid: 'other' } });
  await send('', file);
  assert.deepEqual(downloads, [[file.file.url, 'mock']]);
  const saved = f.events.at(-1).file;
  assert.equal(path.dirname(saved), path.join(f.vault, '企业微信', '收藏'));
  assert.ok(fs.readFileSync(saved, 'utf8').includes('工作.txt'));
  await send('', { msgtype: 'voice', voice: { content: '查 测试文章' } });
  assert.match(f.events.at(-1).title, /语音/);
  await send('查 测试文章');
  assert.match(replies.at(-1)[1], /找到 2 篇[\s\S]*语音：查 测试文章/);
  assert.ok(replies.every(([to]) => to === 'me'));
  await transport.sendImage({ sender: 'me' }, saved);
  assert.deepEqual(images, [['me', 'image', 'qr']]);
});
