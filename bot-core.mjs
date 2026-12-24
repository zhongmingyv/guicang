// 每个绑定独享串行消息队列、查询和登录会话。收发协议由各入口提供。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOGINS } from './login.mjs';
import { createSearch, commandText } from './bot-search.mjs';
import { BOT_FOLDERS, parseShared, saveNote } from './bot-notes.mjs';
import { openInbox } from './bot-inbox.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

export function channelsReply(result) {
  if (result.ok && result.video) return '✅ 视频已保存到笔记：' + result.title;
  return '⚠️ 已保存链接，未保存视频。' + (result.error || '分享页没有提供可保存的视频。') +
    '\n如果有原视频，请从相册或文件中直接发给我。';
}

const LOGIN_AFTER_FAILURE = new Set(['xhs', 'douyin', 'bilibili', 'zhihu', 'csdn', 'toutiao']);
export function shouldCheckLogin(result) {
  return !result.ok && result.checkLogin !== false && !result.task?.afterLogin && LOGIN_AFTER_FAILURE.has(result.task?.plugin);
}
const LOGIN_NAMES = {
  xhs: ['小红书'], douyin: ['抖音'], bilibili: ['b站', '哔哩哔哩', 'bilibili'], wechat: ['文件传输助手', '微信文件传输助手'],
  zhihu: ['知乎'], csdn: ['csdn'], tieba: ['贴吧', '百度贴吧', '百度'], toutiao: ['头条', '今日头条'], yuque: ['语雀'],
  yinxiang: ['印象笔记', '印象'], youdao: ['有道', '有道云笔记', '有道云'], qzone: ['qq空间'], weibo: ['微博']
};

function loginPlugin(text) {
  const name = text.trim().toLowerCase().replace(/\s+/g, '');
  return Object.keys(LOGIN_NAMES).find(key => LOGIN_NAMES[key].includes(name)) ?? null;
}

export function clipAfterLogin(task, event) {
  const { retried, ...clip } = task;
  return { ...clip, afterLogin: true, browser: event.browser ?? task.browser, loginOrigin: event.origin };
}


// 独立调用的测试进程共用临时密钥。桌面程序始终传入 Windows 用户保护的持久密钥。
const temporaryKey = crypto.randomBytes(32);
export function createBot({ channel, userId, botId, sendText, sendImage, loadMedia, inboxKey,
  publish = () => {}, base = root, deferRecovery = false }) {
  if (!Object.hasOwn(BOT_FOLDERS, channel) || !userId || !botId) throw new Error('缺少绑定身份');
  const folder = BOT_FOLDERS[channel];
  const bindingId = crypto.createHash('sha256').update(JSON.stringify([channel, botId, userId])).digest('hex').slice(0, 24);
  // 浏览器工作进程沿用原队列和日志位置。
  const stateDir = path.join(base, 'state', 'clawbot');
  const settingsFile = path.join(base, 'state', 'settings.json');
  const seenFile = path.join(stateDir, channel === 'clawbot' ? 'seen.json' : 'seen-' + channel + '.json');
  fs.mkdirSync(stateDir, { recursive: true });
  const inbox = openInbox(base, bindingId, inboxKey || temporaryKey);
  const scheduled = new Set(), retries = new Map();
  let closed = false, checking = false, pending = Promise.resolve();
  function emit(event, data) { if (!closed) publish(event, { ...data, channel, source: folder }); }
  function status(text, level) { emit('status', { text, level }); }
  const search = createSearch({ userId, botId }, settings, () => logins.size > 0);
  const timer = setInterval(check, 1500);
  timer.unref();

  async function reply(target, text, { privateReply, actions } = {}) {
    if (closed || !text || target.sender !== userId) return false;
    try {
      await sendText(target, text, actions);
      log('回复', privateReply ? '［' + privateReply + '］' : text);
      return true;
    } catch (error) {
      log('回复失败', privateReply ? privateReply + '发送失败' : error.message);
      status(folder + ' 发送失败，请检查网络和应用权限。', 'error');
      return false;
    }
  }

  async function image(target, file) {
    if (closed || target.sender !== userId) return;
    await sendImage(target, file);
    log('回复', '［图片］' + path.basename(file));
  }

  async function receive(message) {
    if (closed || !message?.direct || message.sender !== userId || message.botId !== botId) return;
    const id = message.id;
    if (!id) return;
    if (wasSeen(id)) return;
    const loginAnswer = loginCommand(message);
    if (loginAnswer !== null) {
      markSeen(id);
      log('收到', commandText(message));
      return reply(message, loginAnswer);
    }
    const result = await search(message);
    if (closed) return;
    if (result !== null) {
      markSeen(id);
      log('收到', '［查询笔记］');
      if (await reply(message, result.text, { privateReply: '查询结果', actions: result.actions })) result.delivered?.();
      return;
    }
    if (message.action) return; // 过期卡片不得作为普通笔记保存
    // 链接和附件直接归档。纯文字只保存同一条消息中「存 」后面的正文。
    const usable = message.items.filter(item => item.type !== 'unsupported');
    if (usable.length && usable.every(item => item.type === 'text')) {
      const text = usable.map(item => item.text).join('').trim();
      if (/^存[ \u3000]/.test(text)) {
        const content = text.slice(1).trim();
        return archiveMessage({ ...message, items: [{ type: 'text', text: content }] }, true);
      }
      if (!parseShared(text).url) {
        markSeen(id);
        return reply(message, '纯文字未保存。请在同一条消息里发「存 文字」，例如「存 明天十点开会」。');
      }
    }
    return archiveMessage(message, false);
  }

  async function archiveMessage(message, explicit) {
    log('收到', explicit ? '［保存笔记］' :
      message.items.map(item => item.type === 'text' ? item.text : '［' + (item.name || item.type) + '］').join(' ').slice(0, 500));
    const saved = await saveNote(message, readVault(), channel, explicit ? bindingId : undefined);
    let answer = saved.reply;
    if (explicit && saved.file) answer += '\n保存位置：' + folder + '/' + path.basename(path.dirname(saved.file));
    const notified = new Set();
    for (const item of saved.entries ?? [saved]) {
      if (item.clip) {
        queueClip(item.clip, message, !notified.has(item.clip.plugin));
        notified.add(item.clip.plugin);
      }
      if (item.title) emit('saved', { title: item.title, file: item.file });
    }
    markSeen(message.id);

    return reply(message, answer, { privateReply: explicit ? '保存结果' : undefined });
  }

  async function check() {
    if (closed || checking) return;
    checking = true;
    try { await checkClipResults(); if (!closed) await checkLogins(); }
    catch (error) { log('出错', error.message); }
    finally { checking = false; }
  }
  // 对话记录：收到的消息、回复、登录进度和出错原因都写进 state\clawbot\chat.log，归仓的「对话记录」窗口显示它。
  const chatLog = path.join(stateDir, 'chat.log');
  function log(kind, text) {
    const time = new Date().toLocaleString('zh-CN', { hour12: false });
    try {
      if (fs.existsSync(chatLog) && fs.statSync(chatLog).size > 2 * 1024 * 1024) fs.renameSync(chatLog, chatLog + '.old');
      fs.appendFileSync(chatLog, time + '  [' + folder + ' · ' + kind + '] ' + String(text).replace(/\r?\n/g, '\n    ') + '\n');
    } catch { /* 记录失败不影响收发 */ }
  }
  function readSeen() {
    try { return JSON.parse(fs.readFileSync(seenFile, 'utf8')); } catch { return []; }
  }
  function wasSeen(id) {
    const seen = readSeen();
    return seen.includes(id) || seen.includes(bindingId + ':' + id);
  }

  function markSeen(id) {
    const seen = readSeen().filter(value => value !== id);
    // 旧记录只有消息编号，新记录按绑定区分，换账号后编号相同也能正常接收。
    seen.push(bindingId + ':' + id);
    fs.writeFileSync(seenFile + '.tmp', JSON.stringify(seen.slice(-2000)), { flush: true });
    fs.renameSync(seenFile + '.tmp', seenFile);
  }

  function settings() {
    try { return JSON.parse(fs.readFileSync(settingsFile, 'utf8').replace(/^\uFEFF/, '')) ?? {}; } catch { return {}; }
  }

  function readVault() {
    const { Vault: vault } = settings();
    if (typeof vault !== 'string' || !path.isAbsolute(vault) || !fs.existsSync(vault) || !fs.statSync(vault).isDirectory())
      throw new Error('归仓还没有选择笔记库，请先在电脑上的归仓里选择。');
    return vault;
  }

  const clipsDir = path.join(stateDir, 'clips');

  function queueClip(clip, message, notify = true) {
    fs.mkdirSync(clipsDir, { recursive: true });
    const task = { ...clip, channel, bindingId, browser: settings().Browser, toUser: message.sender, contextToken: message.context, created: new Date().toISOString() };
    const file = path.join(clipsDir, clip.id + '.json');
    fs.writeFileSync(file + '.tmp', JSON.stringify(task, null, 2));
    fs.renameSync(file + '.tmp', file);
    if (notify) emit('clip', { plugin: clip.plugin, title: clip.title, mode: clip.mode });
    log('抓全文', '交给浏览器的' + clip.name + '插件：' + clip.url);
  }

  // 插件处理完后，归档服务在 clips 目录写入 <编号>.result.json；读到后回复原会话并清理。
  async function checkClipResults() {
    if (!fs.existsSync(clipsDir)) return;
    for (const name of fs.readdirSync(clipsDir).filter(file => file.endsWith('.result.json'))) {
      if (closed) return;
      const file = path.join(clipsDir, name);
      let result;
      try { result = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
      // 旧的微信任务没有 channel。其他入口或其他绑定的回执只能由原会话领取。
      if ((result.task?.channel ?? 'clawbot') !== channel || result.toUser !== userId ||
          (result.task?.bindingId !== bindingId && !(channel === 'clawbot' && !result.task?.bindingId))) continue;
      // 同一人同时只能有一段扫码对话。不同平台的失败结果留在磁盘，下轮再检查。
      if (shouldCheckLogin(result)) {
        const active = [...logins.values()].find(entry => entry.toUser === result.toUser);
        if (active) {
          if (active.plugin !== result.task.plugin || !active.clip || active.clip.browser !== result.task.browser) continue;
          active.waiting.push(result.task);
          log('登录', active.name + '：又有一篇笔记等待本次登录');
          fs.rmSync(file, { force: true });
          continue;
        }
      }
      fs.rmSync(file, { force: true });
      if (result.task?.mode === 'channels') {
        const text = channelsReply(result);
        if (result.ok && result.video) emit('saved', { title: result.title + '（视频）' });
        else status(text.split('\n')[0], 'muted');
        log('视频号', text);
        await reply({ sender: result.toUser, context: result.contextToken }, text);
        continue;
      }
      log('抓全文', (result.ok ? '完成：' + result.title : '失败：' + result.error) + (result.task ? '（' + result.task.plugin + '）' : ''));
      const media = [];
      if (result.expectedImages) media.push('图片 ' + result.images + '/' + result.expectedImages);
      if (result.expectedVideo) media.push(result.video ? '视频已保存' : '视频没能保存');
      const text = result.ok
        ? '📄 全文已补进笔记：' + result.title + (media.length ? '（' + media.join(' · ') + '）' : '')
        : '⚠️ ' + (result.task?.record ? '「' + result.task.title.slice(0, 50) + '」' : '') +
          '全文没抓到：' + result.error + '\n链接已经保存在笔记里。';
      if (result.ok) emit('saved', { title: result.title + '（全文）' });
      else status(folder + ' 链接的全文没抓到：' + result.error, 'error');
      // 需要登录的平台抓取失败时，先让浏览器检查是否没登录：没登录就在原会话引导登录，登录后重新抓；已登录才回复失败原因。
      if (shouldCheckLogin(result)) {
        startLogin({ plugin: result.task.plugin, toUser: result.toUser, contextToken: result.contextToken, clip: result.task, failure: text });
        continue;
      }
      await reply({ sender: result.toUser, context: result.contextToken }, text);
    }
  }

  // ---------- 登录浏览器平台（配合 login.mjs） ----------

  const loginsDir = path.join(stateDir, 'logins');
  const logins = new Map(); // 编号 → 进行中的登录对话
  function startLogin({ plugin, toUser, contextToken, clip, failure }) {
    // 同一个人之前的登录还在进行：通知浏览器停下，不然它会继续等扫码，新的登录要排在后面。
    for (const [id, entry] of logins) if (entry.toUser === toUser) { endLogin(id); writeLoginInput(id, 'cancel'); }
    fs.mkdirSync(loginsDir, { recursive: true });
    const id = 'login-' + Date.now() + '-' + crypto.randomBytes(3).toString('hex');
    logins.set(id, { id, plugin, name: LOGINS[plugin].name, toUser, contextToken, clip, waiting: [], failure, started: Date.now(), events: 0, methods: null });
    const file = path.join(loginsDir, id + '.json');
    fs.writeFileSync(file + '.tmp', JSON.stringify({ id, plugin, browser: settings().Browser, check: true }));
    fs.renameSync(file + '.tmp', file);
    emit('login', { plugin, name: LOGINS[plugin].name });
    log('登录', '请浏览器打开' + LOGINS[plugin].name + '的登录页（' + id + '）');
    return id;
  }

  function endLogin(id) {
    logins.delete(id);
    if (!fs.existsSync(loginsDir)) return;
    for (const name of fs.readdirSync(loginsDir).filter(file => file.startsWith(id))) fs.rmSync(path.join(loginsDir, name), { force: true });
  }

  function writeLoginInput(id, choice) {
    const file = path.join(loginsDir, id + '.input.json');
    fs.writeFileSync(file + '.tmp', JSON.stringify({ choice }));
    fs.renameSync(file + '.tmp', file);
  }

  // 收到的消息是登录对话的一部分时返回要回复的文字（空字符串表示不回复），不是则返回 null。
  function loginCommand(message) {
    const text = commandText(message);
    if (!text) return null;
    const entry = [...logins.values()].reverse().find(item => item.toUser === message.sender);
    if (entry && /^(0|取消|算了|不登录了?)$/.test(text)) {
      // 浏览器还没接手就删掉请求；已接手的通过 input 文件通知它关掉登录窗口，之后它发来的结束消息不再转发。
      fs.rmSync(path.join(loginsDir, entry.id + '.json'), { force: true });
      writeLoginInput(entry.id, 'cancel');
      logins.delete(entry.id);
      return '已取消登录。' + (entry.failure ? '链接已经保存在笔记里。' : '');
    }
    if (entry?.methods && /^[1-9]$/.test(text)) {
      const method = entry.methods[Number(text) - 1];
      if (!method) return '请回复 1–' + entry.methods.length + ' 选择登录方式，回复 0 取消。';
      entry.methods = null;
      writeLoginInput(entry.id, method.key);
      return '';
    }
    const match = /^登录\s*(.+)$/.exec(text);
    if (match) {
      const plugin = loginPlugin(match[1]);
      if (!plugin) return '还不支持登录「' + match[1].trim() + '」。可以登录：' + Object.values(LOGINS).map(item => item.name).join('、') + '。';
      startLogin({ plugin, toUser: message.sender, contextToken: message.context });
      return '⏳ 正在用电脑上的浏览器打开' + LOGINS[plugin].name + '的登录页…';
    }
    return null;
  }

  function requeueClip(task, event) {
    const clip = clipAfterLogin(task, event);
    fs.mkdirSync(clipsDir, { recursive: true });
    const file = path.join(clipsDir, clip.id + '.json');
    fs.writeFileSync(file + '.tmp', JSON.stringify(clip, null, 2));
    fs.renameSync(file + '.tmp', file);
    log('抓全文', clip.name + '登录后重抓（' + clip.browser + '，' + (clip.loginOrigin ?? '原站点') + '）');
    emit('clip', { plugin: clip.plugin, title: clip.title });
  }

  async function handleLoginEvent(entry, event) {
    log('登录', entry.name + '：' + event.type + (event.text ? ' ' + event.text : '') + (event.method ? ' ' + event.method : ''));
    const target = { sender: entry.toUser, context: entry.contextToken };
    const say = (text, actions) => reply(target, text, { actions });
    switch (event.type) {
      case 'started':
        // 浏览器已接手登录请求，正在打开页面和检查登录状态。不需要回复用户，entry.events 递增后就不会被 150 秒超时判定为"一直没有接手"。
        return;
      case 'already':
        // 小红书可能已登录海外站，但分享卡片仍是国内站的地址。用已确认的站点再抓一轮。
        if (entry.clip && (entry.waiting.length || (entry.plugin === 'xhs' && event.origin && new URL(entry.clip.url).origin !== event.origin))) {
          endLogin(entry.id);
          for (const task of [entry.clip, ...entry.waiting]) requeueClip(task, event);
          return say('✅ ' + entry.name + '已登录。⏳ 正在重新抓取全文…');
        }
        endLogin(entry.id);
        return say(entry.failure ?? '✅ ' + entry.name + '已经是登录状态。');
      case 'choose':
        entry.methods = event.methods;
        return say(entry.name + '需要登录' + (entry.clip ? '才能抓全文' : '') + '。回复数字选择登录方式：\n' +
          event.methods.map((method, index) => (index + 1) + ' ' + (method.key === 'wechat' ? '微信扫码' : '用' + method.app + ' App 扫码')).join('\n') +
          '\n0 取消', [...event.methods.map((_, i) => String(i + 1)), '0']);
      case 'qr': {
        entry.methods = null;
        const hint = event.method === 'wechat'
          ? '用微信识别下面的二维码，确认登录' + entry.name + '。'
          : '用' + event.app + ' App 的「扫一扫」登录' + entry.name + '：先保存下面的图片，再在扫一扫里选「相册」。';
        const fileHint = channel === 'dingtalk' ? '\n二维码以原图文件发送，请先下载并保存到相册。' : '';
        await say((event.refreshed ? '二维码已刷新。' : '') + hint + fileHint + '\n回复 0 取消。');
        try { await image(target, event.file); }
        catch (error) { log('出错', '二维码图片发送失败：' + error.message); await say('⚠️ 二维码图片没发出去：' + error.message + '。请在电脑上登录' + entry.name + '。'); }
        return;
      }
      case 'scanned':
        return say('已扫码，请在手机' + (event.app === '微信' ? '微信' : '的' + event.app + ' App ') + '上确认登录。');
      case 'success':
        endLogin(entry.id);
        if (entry.clip) {
          // 登录窗口刚关闭，等一会儿让 Cookie 持久化到浏览器 profile，再重新排队让扩展抓取。
          await sleep(3000);
          for (const task of [entry.clip, ...entry.waiting]) requeueClip(task, event);
        }
        return say('✅ ' + entry.name + '已登录。' + (entry.clip ? '⏳ 正在重新抓取全文…' : ''));
      case 'end':
        endLogin(entry.id);
        await say(event.text + (entry.failure ? '\n链接已经保存在笔记里。' : ''));
        if (event.image && fs.existsSync(event.image)) await image(target, event.image).catch(error => log('出错', '页面截图发送失败：' + error.message));
        return;
    }
  }

  // 清理已结束的登录留下的文件（取消后浏览器发来的结束消息、二维码截图）。
  function cleanLogins() {
    if (!fs.existsSync(loginsDir)) return;
    for (const name of fs.readdirSync(loginsDir)) {
      const id = /^(login-\d+-[0-9a-f]+)/.exec(name)?.[1];
      const file = path.join(loginsDir, name);
      if (id && !logins.has(id) && Date.now() - fs.statSync(file).mtimeMs > 15 * 60000) fs.rmSync(file, { force: true });
    }
  }

  async function checkLogins() {
    if (Math.random() < 0.02) cleanLogins();
    if (!logins.size) return;
    for (const entry of [...logins.values()]) {
      const events = fs.existsSync(loginsDir)
        ? fs.readdirSync(loginsDir).filter(name => name.startsWith(entry.id + '.out.')).sort() : [];
      for (const name of events) {
        const file = path.join(loginsDir, name);
        let event;
        try { event = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { continue; }
        fs.rmSync(file, { force: true });
        entry.events++;
        await handleLoginEvent(entry, event);
        if (!logins.has(entry.id)) break;
      }
      // 浏览器一直没接手（没打开、选了不支持的浏览器）：90 秒后放弃；接手后最多 12 分钟。
      const age = Date.now() - entry.started;
      if (logins.has(entry.id) && ((!entry.events && age > 150000) || age > 12 * 60000)) {
        log('登录', entry.name + '：浏览器' + (entry.events ? '超过 12 分钟没完成' : '一直没有接手') + '，放弃');
        endLogin(entry.id);
        await reply({ sender: entry.toUser, context: entry.contextToken },
          entry.failure ?? '⚠️ 电脑上的浏览器没有响应，没能打开' + entry.name + '的登录页。');
      }
    }
  }

  // 回调返回前先同步提交 SQLite。只有真正归档或指令完成后才移出队列。
  function enqueue(message) {
    if (closed || !message?.direct || message.sender !== userId || message.botId !== botId ||
        !message.id || wasSeen(message.id)) return pending;
    if (!inbox.add({ ...message, time: message.time || Date.now() }, settings().Vault)) return pending;
    return schedule(message.id, message);
  }

  async function deliver(id, live) {
    if (closed) return;
    if (wasSeen(id)) return inbox.done(id);
    const entry = inbox.read(id);
    if (!entry) return;
    const { message, vault } = entry;
    if (message.id !== id || !message.direct || message.sender !== userId || message.botId !== botId)
      throw new Error('绑定不符');
    // 优先缓存短效下载链接对应的文件，避免排队、重启或笔记库暂不可写时重复下载。
    for (const [index, item] of message.items.entries()) {
      if (!['file', 'image', 'video', 'voice'].includes(item.type)) continue;
      const cached = inbox.cached(id, index);
      if (cached) item.name ||= cached.name;
      else {
        const data = live?.items[index]?.load ? await live.items[index].load() : await loadMedia(item.ref);
        if (closed) return;
        const bytes = Buffer.isBuffer(data) ? data : data.buffer;
        if (!Buffer.isBuffer(bytes) || !bytes.length) throw new Error('附件为空');
        item.name ||= data.filename;
        inbox.saveMedia(id, index, bytes, item.name);
      }
      item.load = () => inbox.media(id, index);
    }
    if (vault && settings().Vault !== vault) throw new Error('笔记库已切换');
    await receive(message);
    if (!closed) inbox.done(id);
  }

  function schedule(id, live, attempt = 0) {
    if (closed || scheduled.has(id) || retries.has(id)) return pending;
    scheduled.add(id);
    pending = pending.then(() => deliver(id, live)).catch(async () => {
      if (closed) return;
      const hint = '消息已保留在本机待处理队列，请检查笔记库、磁盘空间或附件下载权限。';
      status(folder + ' ' + hint, 'error');
      log('待处理', hint);
      if (!attempt && live) await reply(live, '⚠️ ' + hint);
      if (closed || attempt >= 3) return;
      const retry = setTimeout(() => {
        retries.delete(id);
        schedule(id, live, attempt + 1);
      }, [10000, 60000, 300000][attempt]);
      retries.set(id, retry.unref());
    }).finally(() => scheduled.delete(id));
    return pending;
  }
  function recover() {
    if (!closed) for (const id of inbox.ids()) schedule(id);
    return pending;
  }
  if (!deferRecovery) recover();
  return {
    handle: enqueue,
    recover,
    check,
    close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      for (const retry of retries.values()) clearTimeout(retry);
      inbox.close();
      for (const id of logins.keys()) {
        try { endLogin(id); writeLoginInput(id, 'cancel'); } catch { /* 浏览器可能已经退出 */ }
      }
    }
  };
}
