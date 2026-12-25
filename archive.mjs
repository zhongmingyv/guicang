import { desktop } from './desktop-platform.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createSchedule } from './schedule.mjs';
import { createHistory, normalizeItemId, sourceKey } from './archive-history.mjs';
import { mergeMp4 } from './media-tools.mjs';
import { BOT_FOLDERS } from './bot-notes.mjs';

export const archivePort = 17483;
const limits = new Map([
  ['image/jpeg', ['jpg', 25]], ['image/png', ['png', 25]],
  ['image/webp', ['webp', 25]], ['image/gif', ['gif', 25]], ['image/avif', ['avif', 25]], ['image/bmp', ['bmp', 25]],
  ['video/mp4', ['mp4', 160]], ['video/webm', ['webm', 160]],
  ['audio/mpeg', ['mp3', 80]], ['audio/ogg', ['ogg', 80]], ['audio/wav', ['wav', 80]],
  ['application/pdf', ['pdf', 80]]
]);
const fileLimit = 300 * 1024 * 1024;
const archiveId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const assetLimit = 30;
const namedFilePlugins = new Set(['wechat', 'youdao', 'yinxiang', 'notion', 'siyuan']);

export function extensionId(manifestPath) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  return crypto.createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex')
    .slice(0, 32).replace(/[0-9a-f]/g, digit => String.fromCharCode(97 + parseInt(digit, 16)));
}

function childFolder(parent, name) {
  const directory = path.join(parent, name);
  try { fs.mkdirSync(directory); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  if (!fs.lstatSync(directory).isDirectory()) throw new Error('归档目录必须是笔记库中的普通文件夹。');
  return directory;
}

function selectedVault(settingsFile) {
  let selected;
  try { selected = JSON.parse(fs.readFileSync(settingsFile, 'utf8')).Vault; } catch { /* display the normal setup hint */ }
  if (typeof selected !== 'string' || !path.isAbsolute(selected))
    throw new Error('请先在桌面工具里选择笔记库目录。');
  let vault;
  try { vault = fs.realpathSync(selected); } catch { throw new Error('找不到已选笔记库，请在桌面工具中重新选择。'); }
  if (!fs.statSync(vault).isDirectory()) throw new Error('笔记库必须是一个文件夹，请在桌面工具中重新选择。');
  // 归档记录按笔记库区分：Obsidian 登记过的目录沿用它的笔记库 ID（保留已有记录），否则用目录路径生成 ID，不要求安装 Obsidian。
  let vaultId;
  try {
    const indexFile = desktop.obsidianIndex;
    const index = JSON.parse(fs.readFileSync(indexFile, 'utf8').replace(/^\uFEFF/, ''));
    vaultId = Object.entries(index.vaults ?? {}).find(([, entry]) => {
      try { return desktop.vaultKey(fs.realpathSync(entry.path)) === desktop.vaultKey(vault); } catch { return false; }
    })?.[0];
  } catch { /* Obsidian 未安装或未登记此目录 */ }
  vaultId ??= 'dir-' + crypto.createHash('sha256').update(desktop.vaultKey(vault)).digest('hex').slice(0, 16);
  return { id: vaultId, root: vault };
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  if (Number(request.headers['content-length']) > 1024 * 1024) throw new Error('笔记正文过大。');
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Error('笔记正文过大。');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function archiveRoot(vault, plugin, create = false) {
  if (!create) return path.join(vault, plugin.name);
  return childFolder(vault, plugin.name);
}

export function validSourceName(name) {
  return typeof name === 'string' && name.trim() === name && name.length > 0 && name.length <= 32 &&
    !/[<>:"/\\|?*\u0000-\u001f]|[. ]$/.test(name) &&
    !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name);
}

function readExternalClients(file, builtin) {
  let records;
  try { records = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch { return []; }
  if (!Array.isArray(records)) return [];
  const ids = new Set(builtin.keys());
  const names = new Set([...builtin.values()].map(plugin => plugin.name.toLowerCase()));
  return records.filter(record => {
    if (!record || !/^[a-p]{32}$/.test(record.id) || !validSourceName(record.name) || ids.has(record.id) ||
        names.has(record.name.toLowerCase())) return false;
    ids.add(record.id);
    names.add(record.name.toLowerCase());
    return true;
  });
}

function metadata(value, plugin) {
  if (typeof value?.id !== 'string' || !archiveId.test(value.id)) throw new Error('请提供稳定的笔记编号。');
  let source = '';
  if (typeof value.source === 'string' && value.source.length <= 2000) {
    try {
      const url = new URL(value.source);
      if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) source = url.href;
    } catch { /* source links are optional */ }
  }
  if (plugin.key === 'xhs' && /^[a-f0-9]{24}$/i.test(value.id))
    source = 'https://www.xiaohongshu.com/explore/' + value.id.toLowerCase();
  if (plugin.key === 'siyuan' && /^\d{14}-[a-z0-9]{7}$/.test(value.id))
    source = 'siyuan://blocks/' + value.id;
  return {
    id: normalizeItemId(plugin, value.id),
    source,
    title: typeof value.title === 'string' && value.title.trim() ? value.title.trim().slice(0, 300) : plugin.name + '笔记',
    author: typeof value.author === 'string' ? value.author.trim().slice(0, 180) : '',
    text: typeof value.text === 'string' ? value.text.trim().slice(0, 100000) : '',
    video: value.video === true,
    expectedImages: Number.isInteger(value.expectedImages) ? Math.max(0, Math.min(25, value.expectedImages)) : 0,
    tags: Array.isArray(value.tags) ? value.tags.filter(tag => typeof tag === 'string' &&
      /^[\p{L}\p{N}_/-]{1,48}$/u.test(tag)).slice(0, 16) : [],
    folder: folderPath(value.folder)
  };
}

// 扩展可提交原平台的文件夹层级（如有道云笔记的目录、印象笔记的笔记本），笔记按层级保存在「收藏」下的子文件夹里。
function folderPath(value) {
  if (!Array.isArray(value)) return [];
  return value.filter(part => typeof part === 'string').map(part => part
    .replace(/[<>:"/\\|?*\[\]#^\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).replace(/^[. ]+|[. ]+$/g, ''))
    .filter(part => part && !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(part)).slice(0, 8);
}

// 微信文件保留原文件名，去掉 Windows 和 Obsidian 链接不允许的字符。
function originalName(header) {
  let name = '';
  try { name = decodeURIComponent(header ?? ''); } catch { /* invalid names are rejected below */ }
  name = name.replace(/[<>:"/\\|?*\[\]#^\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^[. ]+|[. ]+$/g, '');
  const extension = /\.[A-Za-z0-9]{1,12}$/.exec(name)?.[0] ?? '';
  return Array.from(name.slice(0, name.length - extension.length)).slice(0, 60).join('').trim() + extension;
}

function embedPath(job, name) {
  return '../'.repeat(job.note.folder.length + 1) + '附件/' + job.folder + '/' + name;
}

// 附件用标准 Markdown 写法 ![](相对路径)，Obsidian、VS Code、Typora 都能显示。中文保留原样，只编码会破坏链接的字符。
export function linkPath(value) {
  return value.replace(/[%\s()<>\[\]#?^|\\`]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
}

// 图片和视频嵌入显示；其他附件（PDF、文档等）写成普通链接，显示原文件名。
function mediaLink(job, name) {
  const target = linkPath(embedPath(job, name));
  // 视频：Obsidian 认 ![](…) 显示播放器；VS Code 预览不认，下一行再给一个链接，点开用它自带的媒体预览播放。
  if (/\.(?:mp4|webm|mov|m4v)$/i.test(name)) return '![](' + target + ')\n[▶ 打开视频](' + target + ')';
  if (/\.(?:png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(name)) return '![](' + target + ')';
  const label = name.replace(/^\d+-/, '').replace(/[\[\]\\]/g, ' ').trim() || name;
  return '[📎 ' + label + '](' + target + ')';
}

function markdown(job, time) {
  const { note, files, folder, plugin } = job;
  const pictures = files.filter(file => file.type.startsWith('image/'));
  const videos = files.filter(file => file.type.startsWith('video/'));
  const videoStatus = note.video ? (videos.length ? '已保存到本地' : '仅保留原文链接') : '无';
  const lines = [
    '---', 'title: ' + JSON.stringify(note.title), 'source: ' + JSON.stringify(note.source),
    'source_plugin: ' + JSON.stringify(plugin.name), 'source_id: ' + JSON.stringify(note.id),
    'source_key: ' + JSON.stringify(sourceKey(plugin)),
    'author: ' + JSON.stringify(note.author), 'archived: ' + JSON.stringify(new Date(time).toISOString())
  ];
  if (plugin.key === 'xhs') lines.push('xiaohongshu_id: ' + JSON.stringify(note.id));
  lines.push('tags:', ...new Set([plugin.tag ?? '收藏大师', '收藏', ...note.tags].map(tag => '  - ' + JSON.stringify(tag))), '---',
    '', '# ' + note.title.replace(/[\r\n]+/g, ' ').replace(/([\\<>\[\]!#])/g, '\\$1'));
  if (note.source) lines.push('', '[打开原文](<' + note.source.replace(/[<>]/g, value => encodeURIComponent(value)) + '>)');
  if (note.video) lines.push('', '视频 · ' + videoStatus);
  if (pictures.length < note.expectedImages) lines.push('', '图片 · 已保存 ' + pictures.length + ' / ' + note.expectedImages + ' 张');
  if (job.body) lines.push('', job.body);
  else if (note.text) {
    const safeText = note.text.replace(/([\\<>\x60*_\[\]#~!|])/g, '\\$1').replace(/^(\s*[-+]|\s*\d+\.) (?=\S)/gm, '\\$1 ');
    lines.push('', safeText);
  }
  // 扩展提交排好版的正文时，图片已嵌在正文中，附件区只列出正文未引用的文件。
  const unlisted = job.body ? files.filter(file => !job.body.includes(mediaLink(job, file.name))) : files;
  if (unlisted.length) {
    lines.push('', '## 附件', '');
    for (const file of unlisted) lines.push(mediaLink(job, file.name));
  }
  return { body: lines.join('\n') + '\n', images: pictures.length, video: videos.length > 0 };
}

// 每个抓全文任务是 clips 目录里的 <编号>.json，处理结果写成 <编号>.result.json，交回原机器人。
// 领取后 15 分钟内不再分给其他归档页；归仓或浏览器中途关闭时，下次打开会重新领取。
function clipQueue(directory) {
  const claims = new Map();
  const valid = id => typeof id === 'string' && /^[\w-]{1,80}$/.test(id);
  const read = id => { try { return JSON.parse(fs.readFileSync(path.join(directory, id + '.json'), 'utf8')); } catch { return null; } };
  return {
    next(plugin, browser) {
      if (!fs.existsSync(directory)) return null;
      for (const name of fs.readdirSync(directory).filter(file => /^[\w-]+\.json$/.test(file) && !file.endsWith('.result.json'))) {
        const id = name.slice(0, -5);
        if (Date.now() - (claims.get(id) ?? 0) < 15 * 60 * 1000) continue;
        const task = read(id);
        if (task?.plugin !== plugin.key || (task.browser && task.browser !== browser)) continue;
        claims.set(id, Date.now());
        return { token: id, url: task.url, mode: task.mode, video: task.video === true, noteId: task.noteId, title: task.title,
          retried: task.retried === true, loginOrigin: task.loginOrigin };
      }
      return null;
    },
    claimed(id, plugin) {
      if (!valid(id) || !claims.has(id)) return null;
      const task = read(id);
      return task?.plugin === plugin.key ? task : null;
    },
    // 第一次失败时放回队列重试一次：页面加载慢、CDN 偶发拒绝时常常第二次就能读到。
    retry(id) {
      const task = read(id);
      if (!task || task.retried) return false;
      const file = path.join(directory, id + '.json');
      fs.writeFileSync(file + '.tmp', JSON.stringify({ ...task, retried: true }));
      fs.renameSync(file + '.tmp', file);
      claims.delete(id);
      return true;
    },
    finish(id, result) {
      if (!valid(id)) return;
      claims.delete(id);
      const task = read(id);
      if (!task) return;
      const file = path.join(directory, id + '.result.json');
      // 附上原任务，原机器人可在登录后重新排队。
      fs.writeFileSync(file + '.tmp', JSON.stringify({ ...result, id, toUser: task.toUser, contextToken: task.contextToken, task }));
      fs.renameSync(file + '.tmp', file);
      fs.rmSync(path.join(directory, id + '.json'), { force: true });
    }
  };
}

// 全文保持原机器人来源。旧微信任务不含 channel。
function clipNote(generated, job) {
  const source = BOT_FOLDERS[job.clip.channel ?? 'clawbot'];
  let previous = '';
  try { previous = fs.readFileSync(job.target, 'utf8'); } catch { /* 用户删掉了原笔记时照样写入全文 */ }
  previous = previous.replace(/\r\n?/g, '\n');
  const received = /^received:\s*(.+)$/m.exec(previous)?.[1] ?? JSON.stringify(job.clip.created ?? new Date().toISOString());
  const original = previous.replace(/^---\n[\s\S]*?\n---\n/, '').replace(/^\s*# .*\n/, '').trim();
  const [, front, rest] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(generated);
  const lines = [];
  for (const line of front.split('\n')) {
    if (line.startsWith('source_key:')) continue;
    if (line.startsWith('source_plugin:')) {
      lines.push('source_plugin: ' + JSON.stringify(source), 'clip_plugin: ' + JSON.stringify(job.plugin.name), 'received: ' + received);
      if (job.clip.record) lines.push('forwarded_by: ' + JSON.stringify(job.clip.record.author), 'sent_at: ' + JSON.stringify(job.clip.record.sentAt));
      continue;
    }
    if (job.clip.record && line.startsWith('source_id:')) {
      lines.push('source_id: ' + JSON.stringify(job.clip.id), 'clip_id: ' + JSON.stringify(job.note.id));
      continue;
    }
    lines.push(line);
    if (line === 'tags:') lines.push('  - ' + JSON.stringify(source));
    if (line === 'tags:' && job.clip.record) lines.push('  - "聊天记录"');
  }
  return '---\n' + lines.join('\n') + '\n---\n' + rest.trimEnd() + '\n\n---\n\n## ' + source + ' 收到的消息\n\n' + original + '\n';
}

export async function startArchive({ plugins, settingsFile, port = archivePort, report = () => {}, resolveOrigin, openScheduledTab }) {
  const jobs = new Map();
  const base = path.dirname(settingsFile);
  const clips = clipQueue(path.join(base, 'clawbot', 'clips'));
  const builtin = new Map(plugins.map(plugin => [plugin.id, plugin]));
  const clientsFile = path.join(base, 'clients.json');
  const history = createHistory(path.join(base, 'archive.sqlite'), archiveRoot);
  const allClients = () => [...plugins, ...readExternalClients(clientsFile, builtin)];
  const schedules = new Map(plugins.filter(plugin => plugin.queue).map(plugin => [plugin.id, createSchedule(
    path.join(base, plugin.key === 'xhs' ? 'archive-schedule.json' : plugin.key + '-schedule.json'),
    openScheduledTab ? () => openScheduledTab(plugin) : undefined
  )]));
  const closeSchedules = () => { for (const schedule of schedules.values()) schedule.close(); };
  function discard(folder, parent) {
    if (!folder || !fs.existsSync(folder)) return;
    if (path.dirname(fs.realpathSync(folder)) !== fs.realpathSync(parent)) throw new Error('附件临时目录位置无效。');
    fs.rmSync(folder, { recursive: true });
  }
  function release(token, job) {
    jobs.delete(token);
    discard(job.staged, job.attachments);
  }
  const server = http.createServer({ requestTimeout: 180000 }, async (request, response) => {
    function send(code, data) {
      if (response.destroyed || response.writableEnded) return;
      response.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(data));
    }
    const origin = request.headers.origin;
    const chromiumId = /^chrome-extension:\/\/([a-p]{32})$/.exec(origin ?? '')?.[1];
    const extension = chromiumId ?? resolveOrigin?.(origin);
    const plugin = builtin.get(extension) || (chromiumId ? readExternalClients(clientsFile, builtin).find(client => client.id === chromiumId) : null);
    if (request.headers.host !== '127.0.0.1:' + server.address()?.port || !plugin) {
      send(403, { error: '此扩展未接入归仓。' });
      return;
    }
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Access-Control-Allow-Methods', 'POST, PUT, DELETE, OPTIONS');
    response.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-File-Name');
    if (request.headers['access-control-request-private-network'] === 'true')
      response.setHeader('Access-Control-Allow-Private-Network', 'true');
    if (request.method === 'OPTIONS') { response.writeHead(204).end(); return; }

    try {
      const schedule = schedules.get(extension);
      if (!schedule && request.url.startsWith('/schedule/')) { send(404, { error: '此扩展未配置本地定时检查。' }); return; }
      if (request.method === 'POST' && request.url === '/check') {
        send(200, { vault: selectedVault(settingsFile).root });
        return;
      }
      if (request.method === 'POST' && request.url === '/archive/catalog') {
        const vault = selectedVault(settingsFile);
        await history.ensure(vault, allClients());
        send(200, { vault: vault.root, ids: history.catalog(vault, plugin) });
        return;
      }
      if (request.method === 'POST' && request.url === '/archive/history') {
        const vault = selectedVault(settingsFile);
        await history.ensure(vault, allClients(), true);
        send(200, { vault: vault.root, items: history.list(vault, plugin, 100) });
        return;
      }
      if (request.method === 'POST' && request.url === '/schedule/status') {
        send(200, schedule.status());
        return;
      }
      if (request.method === 'POST' && request.url === '/schedule/change') {
        const { enabled } = await readJson(request);
        if (enabled === true) selectedVault(settingsFile);
        send(200, schedule.set(enabled));
        return;
      }
      if (request.method === 'POST' && request.url === '/schedule/claim') {
        const { token, startup } = await readJson(request);
        send(200, { accepted: schedule.claim(token, startup === true) });
        return;
      }
      if (request.method === 'POST' && request.url === '/schedule/result') {
        const { token, result, stats } = await readJson(request);
        schedule.finish(token, result, stats);
        send(200, schedule.status());
        return;
      }
      if (request.method === 'POST' && request.url === '/archive/start') {
        const input = await readJson(request);
        const note = metadata(input, plugin);
        schedule?.progress();
        const vault = selectedVault(settingsFile);
        if (input.vault !== undefined && input.vault !== vault.root)
          throw new Error('桌面工具已切换笔记库，请重新同步收藏。');
        await history.ensure(vault, allClients());
        if (history.has(vault, plugin, note.id)) { send(200, { duplicate: true }); return; }
        const directory = archiveRoot(vault.root, plugin, true);
        const notes = note.folder.reduce(childFolder, childFolder(directory, '收藏'));
        const suffix = ' - ' + note.id + '.md';
        if (jobs.size >= 30) throw new Error('归档队列已满，请稍后重试。');
        if ([...jobs.values()].some(job => job.vault.id === vault.id && job.plugin.id === plugin.id && job.note.id === note.id))
          throw new Error('这个条目正在归档。');
        const attachments = childFolder(directory, '附件');
        const token = crypto.randomUUID();
        const staged = fs.mkdtempSync(path.join(attachments, '.pending-'));
        const name = note.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 75)
          .replace(/^[. ]+|[. ]+$/g, '') || plugin.name + '笔记';
        jobs.set(token, { vault, plugin, note, notes, attachments, staged, files: [], tracks: new Map(),
          folder: note.id + '-' + token.slice(0, 8), target: path.join(notes, name + suffix), updated: Date.now() });
        send(200, { token });
        return;
      }
      // 对应平台的归档页来领取机器人转来的链接，读完原文后补进原笔记。
      if (request.method === 'POST' && request.url === '/clip/next') {
        const { browser } = request.headers['content-length'] > 0 ? await readJson(request) : {};
        send(200, { task: clips.next(plugin, browser) });
        return;
      }
      if (request.method === 'POST' && request.url === '/clip/fail') {
        const { token, error, checkLogin, retry } = await readJson(request);
        if (clips.claimed(token, plugin) && (retry === false || !clips.retry(token)))
          clips.finish(token, { ok: false, checkLogin: checkLogin !== false,
            error: typeof error === 'string' && error.trim() ? error.trim().slice(0, 300) : '原文读取失败' });
        send(200, { done: true });
        return;
      }
      if (request.method === 'POST' && request.url === '/clip/start') {
        const input = await readJson(request);
        const task = clips.claimed(input.token, plugin);
        if (!task) { send(404, { error: '这个机器人任务已经处理过或已失效。' }); return; }
        const note = metadata({ ...input, id: archiveId.test(input.id ?? '') ? input.id : task.noteId }, plugin);
        const vault = selectedVault(settingsFile);
        let taskVault = '';
        try { taskVault = fs.realpathSync(task.vault); } catch { /* 原笔记库已不存在 */ }
        if (desktop.vaultKey(taskVault) !== desktop.vaultKey(vault.root)) throw new Error('归仓已切换笔记库，这个链接不再补全文。');
        const source = BOT_FOLDERS[task.channel ?? 'clawbot'];
        if (typeof source !== 'string') throw new Error('未知的机器人来源。');
        const notes = path.dirname(task.notePath), attachments = childFolder(childFolder(vault.root, source), '附件');
        if (jobs.size >= 30) throw new Error('归档队列已满，请稍后重试。');
        let folder = task.id + '-全文';
        for (let index = 2; fs.existsSync(path.join(attachments, folder)); index++) folder = task.id + '-全文-' + index;
        const token = crypto.randomUUID();
        const staged = fs.mkdtempSync(path.join(attachments, '.pending-'));
        jobs.set(token, { vault, plugin, note: { ...note, folder: [] }, notes, attachments, staged, files: [], tracks: new Map(),
          folder, target: task.notePath, clip: task, updated: Date.now() });
        send(200, { token });
        return;
      }
      const match = /^\/archive\/([a-f0-9-]{36})\/(media|finish|video-track|audio-track|mux)$/.exec(request.url);
      const token = match?.[1];
      const job = jobs.get(token);
      if (!job || job.plugin.id !== extension) { send(404, { error: '找不到该归档任务，请重新读取。' }); return; }
      if (job.busy) { send(409, { error: '该条目仍在接收附件。' }); return; }
      job.updated = Date.now();
      const action = match[2];
      const track = action.endsWith('-track');
      if ((track || action === 'mux') && plugin.key !== 'bilibili') { send(404, { error: '扩展未配置分轨处理。' }); return; }
      if ((action === 'media' || track) && request.method === 'PUT') {
        const type = request.headers['content-type'];
        const trackType = action === 'audio-track' ? 'audio/mp4' : 'video/mp4';
        // 微信文件和笔记平台的附件（PDF、Office 文档等）按原文件名保存。
        const original = !track && namedFilePlugins.has(plugin.key) && type === 'application/octet-stream' ? originalName(request.headers['x-file-name']) : '';
        const limit = original ? ['', fileLimit / 1048576] : track ? (type === trackType && !job.tracks.has(action) ? ['mp4', action === 'audio-track' ? 40 : 150] : null) : limits.get(type);
        if (!limit || job.files.length >= assetLimit)
          throw new Error('附件格式不支持或超过数量限制。');
        const sizeLimit = limit[1] * 1024 * 1024;
        if (Number(request.headers['content-length']) > sizeLimit) throw new Error('附件超过大小限制。');
        const name = track ? '.' + action + '.mp4' : String(job.files.length + 1).padStart(2, '0') + (original ? '-' + original : '.' + limit[0]);
        const file = path.join(job.staged, name);
        let size = 0;
        job.busy = true;
        try {
          await pipeline(request, new Transform({
            transform(chunk, encoding, done) {
              size += chunk.length;
              if (size > sizeLimit) done(new Error('附件超过大小限制。'));
              else done(null, chunk);
            }
          }), fs.createWriteStream(file, { flags: 'wx' }));
          if (!size) throw new Error('附件为空。');
          if (track) job.tracks.set(action, file);
          else job.files.push({ type, name });
        } catch (error) {
          fs.rmSync(file, { force: true });
          throw error;
        } finally {
          job.updated = Date.now();
          job.busy = false;
        }
        send(200, track ? { saved: true } : { saved: true, embed: embedPath(job, name), link: mediaLink(job, name) });
        return;
      }
      if (action === 'mux' && request.method === 'POST') {
        const video = job.tracks.get('video-track'), audio = job.tracks.get('audio-track');
        if (!video || !audio || job.files.length >= assetLimit) throw new Error('音视频分轨不完整。');
        const name = String(job.files.length + 1).padStart(2, '0') + '.mp4';
        job.busy = true;
        try {
          await mergeMp4(base, video, audio, path.join(job.staged, name));
          job.files.push({ type: 'video/mp4', name });
        } finally {
          job.busy = false;
          job.updated = Date.now();
          for (const file of job.tracks.values()) fs.rmSync(file, { force: true });
          job.tracks.clear();
        }
        send(200, { saved: true });
        return;
      }
      if (match[2] === 'finish' && request.method === 'DELETE') {
        release(token, job);
        send(200, { cancelled: true });
        return;
      }
      if (match[2] === 'finish' && request.method === 'POST' && job.clip) {
        if (/^application\/json\b/.test(request.headers['content-type'] ?? '')) {
          const { body } = await readJson(request);
          if (typeof body === 'string' && body.trim()) job.body = body.replace(/\r\n?/g, '\n').trim().slice(0, 500000);
        }
        for (const file of job.tracks.values()) fs.rmSync(file, { force: true });
        job.tracks.clear();
        const output = markdown(job, Date.now());
        const destination = path.join(job.attachments, job.folder);
        const temporary = job.target + '.' + token + '.tmp';
        // 文件名换成原文标题，编号不变。
        const name = job.note.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 75)
          .replace(/^[. ]+|[. ]+$/g, '') || BOT_FOLDERS[job.clip.channel ?? 'clawbot'];
        const renamed = path.join(job.notes, name + ' - ' + job.clip.id + '.md');
        let moved = false;
        try {
          fs.writeFileSync(temporary, clipNote(output.body, job), { flag: 'wx' });
          if (job.files.length) {
            fs.renameSync(job.staged, destination);
            moved = true;
          }
          fs.renameSync(temporary, renamed);
          if (renamed.toLowerCase() !== job.target.toLowerCase()) fs.rmSync(job.target, { force: true });
        } catch (error) {
          if (moved) discard(destination, job.attachments);
          throw error;
        } finally {
          fs.rmSync(temporary, { force: true });
          release(token, job);
        }
        clips.finish(job.clip.id, { ok: true, title: job.note.title, images: output.images, expectedImages: Math.max(job.note.expectedImages, output.images),
          video: output.video, expectedVideo: job.note.video });
        const source = BOT_FOLDERS[job.clip.channel ?? 'clawbot'];
        report('archive', job.clip.mode === 'channels' ? source + ' · 视频号 · ' + job.note.title :
          source + ' · ' + job.plugin.name + ' · ' + job.note.title + '（全文）', undefined, renamed);
        send(200, { saved: true, images: output.images, video: output.video });
        return;
      }
      if (match[2] === 'finish' && request.method === 'POST') {
        if (/^application\/json\b/.test(request.headers['content-type'] ?? '')) {
          const { body } = await readJson(request);
          if (typeof body === 'string' && body.trim()) job.body = body.replace(/\r\n?/g, '\n').trim().slice(0, 500000);
        }
        for (const file of job.tracks.values()) fs.rmSync(file, { force: true });
        job.tracks.clear();
        const time = Date.now();
        const output = markdown(job, time);
        const temporary = path.join(job.notes, '.' + token + '.tmp');
        const destination = path.join(job.attachments, job.folder);
        let moved = false, committed = false;
        try {
          if (history.has(job.vault, job.plugin, job.note.id)) {
            send(200, { duplicate: true });
            return;
          }
          fs.writeFileSync(temporary, output.body, { flag: 'wx' });
          if (job.files.length) {
            fs.renameSync(job.staged, destination);
            moved = true;
          }
          fs.linkSync(temporary, job.target);
          committed = true;
          const relative = filename => path.relative(job.vault.root, filename).split(path.sep).join('/');
          try {
            history.record(job.vault, { key: sourceKey(job.plugin), id: job.note.id, title: job.note.title,
              url: job.note.source, date: time, notePath: relative(job.target),
              expectedImages: Math.max(job.note.expectedImages, output.images), savedImages: output.images,
              expectedVideo: job.note.video || output.video, savedVideo: output.video,
              media: job.files.map(file => relative(path.join(destination, file.name))) });
          } catch {
            history.invalidate(job.vault);
            throw new Error('笔记已保存，SQLite 记录写入失败。下次同步会重新识别。');
          }
        } finally {
          fs.rmSync(temporary, { force: true });
          if (!committed && moved) discard(destination, job.attachments);
          release(token, job);
        }
        const media = job.note.video ? (output.video ? ' · 已保存视频' : ' · 视频仅保留链接') : '';
        report('archive', job.plugin.name + ' · ' + job.note.title + media, undefined, job.target);
        send(200, { saved: true, images: output.images, video: output.video });
        return;
      }
      send(405, { error: '此操作不可用。' });
    } catch (error) {
      const message = error.code ? '写入笔记库失败（' + error.code + '）。' : error.message;
      send(400, { error: message });
    }
  });
  try { await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve)); }
  catch (error) { closeSchedules(); await history.close(); throw error; }
  let initialVault;
  try { initialVault = selectedVault(settingsFile); } catch { /* the user can select a vault later */ }
  if (initialVault) history.ensure(initialVault, allClients()).catch(error => report('archive-warning', '归档记录导入失败。' + error.message));
  const sweep = setInterval(() => {
    for (const [token, job] of jobs) {
      if (!job.busy && Date.now() - job.updated > 20 * 60 * 1000) {
        try { release(token, job); } catch { /* the vault may be offline */ }
      }
    }
  }, 60000);
  sweep.unref();
  return {
    port: server.address().port,
    startOnce(key) {
      const plugin = plugins.find(item => item.key === key);
      return schedules.get(plugin?.id)?.startOnce();
    },
    async close() {
      closeSchedules();
      clearInterval(sweep);
      await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
      await history.close();
      for (const [token, job] of jobs) {
        try { release(token, job); } catch { /* the vault may be offline */ }
      }
    }
  };
}
