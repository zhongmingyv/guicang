// 各聊天入口共用的笔记格式、附件和链接识别。媒体仅在通过私聊身份校验后按需下载。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export const BOT_FOLDERS = Object.freeze({ clawbot: 'ClawBot', feishu: '飞书', dingtalk: '钉钉', qqbot: 'QQ', wecom: '企业微信' });

function sniff(bytes) {
  const hex = bytes.subarray(0, 12).toString('hex');
  if (hex.startsWith('ffd8ff')) return '.jpg';
  if (hex.startsWith('89504e47')) return '.png';
  if (hex.startsWith('47494638')) return '.gif';
  if (hex.startsWith('52494646') && hex.slice(16, 24) === '57454250') return '.webp';
  if (hex.slice(8, 16) === '66747970') return '.mp4';
  if (bytes.subarray(0, 12).toString('latin1').includes('#!SILK')) return '.silk';
  if (hex.startsWith('2321414d52')) return '.amr';
  return '';
}

// 微信语音是 SILK 格式，转成 WAV 后系统播放器和 Obsidian 都能直接播放。
export async function silkToWav(silk) {
  const { decode } = await import('silk-wasm');
  const rate = 24000;
  const { data } = await decode(silk, rate);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + data.byteLength, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(data.byteLength, 40);
  return Buffer.concat([header, Buffer.from(data.buffer, data.byteOffset, data.byteLength)]);
}

// 读取 zip（合并转发的聊天记录以 zip 文件发来）。只支持不加密的存储和 deflate 压缩，足够处理微信生成的包。
export function readZip(buffer) {
  let end = -1;
  for (let index = buffer.length - 22; index >= Math.max(0, buffer.length - 65558); index--)
    if (buffer.readUInt32LE(index) === 0x06054b50) { end = index; break; }
  if (end < 0) throw new Error('不是有效的 zip 文件');
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  const entries = new Map();
  for (let index = 0; index < count; index++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('zip 目录损坏');
    const method = buffer.readUInt16LE(offset + 10);
    const compressed = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const local = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8').replace(/\\/g, '/');
    offset += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith('/')) continue;
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const raw = buffer.subarray(start, start + compressed);
    entries.set(name, () => method === 0 ? Buffer.from(raw) : method === 8 ? zlib.inflateRawSync(raw) : null);
  }
  return entries;
}

// ---------- 写笔记 ----------

function safeName(value, fallback) {
  const name = String(value ?? '').replace(/[<>:"/\\|?*\[\]#^\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  const extension = /\.[A-Za-z0-9]{1,12}$/.exec(name)?.[0] ?? '';
  const stem = Array.from(name.slice(0, name.length - extension.length)).slice(0, 60).join('').trim().replace(/^[. ]+|[. ]+$/g, '');
  return (stem || fallback) + extension;
}

function linkPath(value) {
  return value.replace(/[%\s()<>\[\]#?^|\\`]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
}

function escapeText(text) {
  return text.replace(/([\\<>`*_\[\]#~!|])/g, '\\$1').replace(/^(\s*[-+]|\s*\d+\.) (?=\S)/gm, '\\$1 ');
}

// 文字里的网址写成可点击的链接，其余字符转义，避免被当成 Markdown 语法。
function textWithLinks(text) {
  const parts = [];
  let last = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'，。；）】]+/g)) {
    parts.push(escapeText(text.slice(last, match.index)), '<' + match[0] + '>');
    last = match.index + match[0].length;
  }
  parts.push(escapeText(text.slice(last)));
  return parts.join('');
}

function embed(name) {
  const target = linkPath('../附件/' + name);
  if (/\.(?:mp4|mov|m4v|webm)$/i.test(name)) return '![](' + target + ')\n[▶ 打开视频](' + target + ')';
  if (/\.(?:png|jpe?g|gif|webp|bmp)$/i.test(name)) return '![](' + target + ')';
  if (/\.(?:wav|mp3|m4a|amr|silk|opus|ogg)$/i.test(name)) return '![](' + target + ')\n[🔊 播放语音](' + target + ')';
  return '[📎 ' + name.split('/').pop().replace(/[\[\]\\]/g, ' ') + '](' + target + ')';
}

function dateText(ms) {
  const date = new Date(ms);
  const pad = value => String(value).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}

// 分享卡片会变成「[链接] 标题网址」这样的文字；转发单条消息时前面还有发送人和时间两行。
export function parseShared(text) {
  const lines = text.split(/\r?\n/);
  let author = '', sentAt = '';
  if (lines.length >= 3 && /^\d{4}年\d{1,2}月\d{1,2}日 \d{1,2}:\d{2}$/.test(lines[1].trim())) {
    author = lines[0].trim();
    sentAt = lines[1].trim();
    lines.splice(0, 2);
  }
  const body = lines.join('\n').trim();
  const channel = /^\[视频号\]/.test(body) && /https?:\/\/weixin\.qq\.com\/sph\/[\w-]+(?:\?[^\s<>"'，。；）】]*)?\s*$/i.exec(body);
  const url = channel ? channel[0].trim() : /https?:\/\/[^\s<>"'，。；）】]+/.exec(body)?.[0] ?? '';
  const card = /^\[(链接|视频号|小程序|公众号|音乐|视频)\]\s*([\s\S]*?)\s*(?:https?:\/\/\S+)?\s*$/.exec(body);
  let title = '';
  if (card) title = card[2].replace(/\s+/g, ' ').trim();
  else if (/复制打开抖音|v\.douyin\.com/.test(body)) {
    const share = /【(.+?)】\s*([^\n]*?)\s*https?:/.exec(body);
    if (share) title = (share[1] + ' ' + share[2]).replace(/\.\.\.$/, '').trim();
  }
  return { author, sentAt, body, url, title, kind: card?.[1] ?? '' };
}

// 微信在每条消息前写两行「·发送人」「发送时间」，嵌套记录会再缩进四格。
// 只把带时间的发送人行当作分隔符，正文中的项目符号和换行属于原消息。
export function splitChatRecord(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const records = [];
  let current;
  function finish() {
    if (!current) return;
    const body = current.lines.join('\n').trim();
    if (body && body !== '[聊天记录]') records.push({ author: current.author, sentAt: current.sentAt, body });
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === '·[聊天记录]') continue;
    const sentAt = lines[i + 1]?.trim();
    if (line.startsWith('·') && /^\d{4}年\d{1,2}月\d{1,2}日\s+\d{1,2}:\d{2}(?::\d{2})?$/.test(sentAt)) {
      finish();
      current = { author: line.slice(1).trim(), sentAt, indent: lines[i].length - lines[i].trimStart().length, lines: [] };
      i++;
    } else if (current) {
      current.lines.push(lines[i].slice(Math.min(current.indent, lines[i].length - lines[i].trimStart().length)));
    }
  }
  finish();
  return records;
}

// 渲染一条消息的正文。旧版或无法识别分隔符的聊天记录仍可整体保存。
export function chatRecordMarkdown(text, files, single = false) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const indentOf = line => Math.floor((line.length - line.trimStart().length) / 4);
  const senders = lines.filter(line => line.trim().startsWith('·') && line.trim() !== '·[聊天记录]');
  const base = !single && senders.length ? Math.min(...senders.map(indentOf)) : 0;
  const out = [];
  const links = [];
  let count = 0, pendingSender = null;
  const push = (level, value) => {
    const prefix = '> '.repeat(Math.max(0, level));
    if (out.length && out[out.length - 1] !== prefix.trimEnd()) out.push(prefix.trimEnd());
    out.push(...value.split('\n').map(part => prefix + part));
  };
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const level = indentOf(line) - base;
    if (trimmed === '·[聊天记录]') continue;
    if (!single && trimmed.startsWith('·')) { pendingSender = trimmed.slice(1).trim(); count++; continue; }
    if (pendingSender !== null && /^\d{4}年\d{1,2}月\d{1,2}日 \d{1,2}:\d{2}$/.test(trimmed)) {
      push(level, '**' + escapeText(pendingSender) + '** · ' + trimmed);
      pendingSender = null;
      continue;
    }
    if (pendingSender !== null) { push(level, '**' + escapeText(pendingSender) + '**'); pendingSender = null; }
    let match;
    if (trimmed === '[聊天记录]') push(level, '📂 聊天记录：');
    else if ((match = /^\[(图片|视频|文件|表情|语音)\]\s*(.+)$/.exec(trimmed))) {
      const file = files.get(match[2].trim().split(/[\\/]/).pop());
      push(level, file ? embed(file) : '[' + match[1] + '] ' + escapeText(match[2]) + '（聊天记录里没有附带）');
    } else if ((match = /^\[(链接|视频号|小程序|公众号|音乐)\]\s*(.*?)\s*(https?:\/\/\S+)?$/.exec(trimmed))) {
      const label = { 链接: '🔗', 视频号: '🎬 视频号', 小程序: '🧩 小程序', 公众号: '📰 公众号', 音乐: '🎵' }[match[1]];
      const title = match[2].replace(/\s+/g, ' ').trim() || match[3] || match[1];
      if (match[3]) links.push({ title, url: match[3] });
      push(level, label + ' ' + (match[3] ? '[' + escapeText(title) + '](<' + match[3] + '>)' : escapeText(title)));
    } else {
      for (const url of trimmed.match(/https?:\/\/[^\s<>"'，。；）】]+/g) ?? []) links.push({ title: '', url });
      push(level, textWithLinks(trimmed));
    }
  }
  return { body: out.join('\n'), count, links };
}

function frontmatter(note, source) {
  const lines = ['---', 'title: ' + JSON.stringify(note.title), 'source: ' + JSON.stringify(note.source ?? ''),
    'source_plugin: ' + JSON.stringify(source), 'source_id: ' + JSON.stringify(note.id),
    'author: ' + JSON.stringify(note.author ?? ''), 'received: ' + JSON.stringify(note.received),
    'archived: ' + JSON.stringify(new Date().toISOString()), 'tags:'];
  for (const tag of new Set([source, '收藏', ...(note.tags ?? [])])) lines.push('  - ' + JSON.stringify(tag));
  lines.push('---');
  return lines;
}

function folder(parent, name) {
  const directory = path.join(parent, name);
  fs.mkdirSync(directory, { recursive: true });
  return directory;
}

// 中断时只会留下临时文件。下次处理同一消息时可继续写，不让读者看到半份文件。
function writeComplete(file, data) {
  fs.writeFileSync(file + '.part', data, { flush: true });
  fs.renameSync(file + '.part', file);
}

// message.items 为文字或带 load() 的媒体条目，id 已由接收端转换为安全的本地编号。
export async function saveNote(message, vault, channel, bindingId) {
  const source = BOT_FOLDERS[channel];
  const { id, items } = message;
  if (!source || !/^[\w-]{1,72}$/.test(id)) throw new Error('消息编号或来源无效');
  const received = new Date(message.time || Date.now()).toISOString();
  const when = dateText(message.time || Date.now());
  const usable = items.filter(item => item.type !== 'unsupported');
  if (!usable.length) {
    const label = items.map(item => item.text).filter(Boolean).join('、') || '这条消息';
    return { reply: '⚠️ 只收到了「' + label + '」，没有链接或内容，所以没有保存。' +
      (channel === 'clawbot' ? '\n请在微信里长按它 → 多选 → 合并转发，再发给我。' : '链接和附件直接发，纯文字请发「存 文字」。') };
  }
  // 「存」使用绑定身份的短编号，不把用户 ID、昵称或消息内容用作目录名。
  if (bindingId !== undefined && !/^[a-f0-9]{24}$/.test(bindingId)) throw new Error('绑定编号无效');
  const directory = folder(vault, source);
  const notes = folder(directory, bindingId ? '账号-' + bindingId.slice(0, 12) : '收藏');
  const attachments = folder(directory, '附件');
  const entries = [];
  const savedFiles = [];
  const usedFiles = new Set();
  const saveFile = (name, bytes, attachmentDir = id) => {
    const target = folder(attachments, attachmentDir);
    let file = safeName(name, '附件');
    for (let index = 2; fs.existsSync(path.join(target, file)); index++) {
      const existing = path.join(target, file);
      // 同一消息可能在附件写入后、笔记完成前被中断。已完整写入的同名附件可复用。
      if (!usedFiles.has(existing) && fs.lstatSync(existing).isFile() && fs.readFileSync(existing).equals(bytes)) break;
      file = file.replace(/(\.[^.]+)?$/, '-' + index + '$1');
    }
    const destination = path.join(target, file);
    if (!fs.existsSync(destination)) writeComplete(destination, bytes);
    usedFiles.add(destination);
    savedFiles.push(file);
    return attachmentDir + '/' + file;
  };

  function writeNote(note, body, target) {
    note.title = note.title.replace(/[\r\n]+/g, ' ').trim() || source + ' ' + when;
    const lines = [...frontmatter(note, source), '', '# ' + note.title.replace(/([\\<>\[\]!#])/g, '\\$1'), '', '收到时间：' + when];
    if (note.source) lines.push('', '[打开原文](<' + note.source.replace(/[<>]/g, value => encodeURIComponent(value)) + '>)');
    lines.push('', ...body);
    const file = path.join(notes, safeName(note.title, source) + ' - ' + note.id + '.md');
    writeComplete(file, lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n');
    const clip = target ? { ...target, channel, id: note.id, title: note.title, notePath: file, attachments, vault } : null;
    return { title: note.title, file, clip };
  }

  let recordIndex = 0;
  function saveRecord(record, zipFiles) {
    const childId = id + '-' + String(++recordIndex).padStart(4, '0');
    const shared = parseShared(record.body);
    const files = new Map();
    const tags = ['聊天记录'];
    let attachmentTitle = '';
    for (const match of record.body.matchAll(/^[ \t]*\[(图片|视频|文件|表情|语音)\][ \t]*(.+)$/gm)) {
      const name = match[2].trim().split(/[\\/]/).pop();
      tags.push(match[1]);
      attachmentTitle ||= match[1] + ' ' + name.replace(/\.[^.]+$/, '');
      if (files.has(name)) continue;
      const media = zipFiles.get(name);
      try {
        const content = media?.load();
        if (!content) throw new Error('未附带文件');
        files.set(name, saveFile(name, content, childId));
        media.used = true;
      } catch (error) { if (error.syscall) throw error; problems.push(name + '：' + error.message); }
    }
    const rendered = chatRecordMarkdown(record.body, files, true);
    // 同一条文字里还可能有别的网址，优先选择能读取原文的那个。每篇只允许一个任务写回。
    const urls = [...new Set([shared.url, ...rendered.links.map(link => link.url)].filter(Boolean))];
    const target = urls.map(clipTarget).find(Boolean) ?? articleCard(shared);
    const source = target?.url || urls[0] || '';
    const firstLine = record.body.split('\n')[0].replace(/^\[[^\]]+\]\s*/, '').trim();
    const title = shared.title || rendered.links.find(link => link.title)?.title || attachmentTitle ||
      (shared.body === shared.url && target ? target.name + '链接' : firstLine.slice(0, 80)) || record.author;
    if (source) tags.push(shared.kind === '视频号' ? '视频号' : '链接');
    const origin = '**' + escapeText(record.author) + '** · ' + record.sentAt;
    const entry = writeNote({ id: childId, received, title, source, author: record.author, tags }, [origin, '', rendered.body], target);
    if (entry.clip) entry.clip.record = { author: record.author, sentAt: record.sentAt };
    entries.push(entry);
  }

  const note = { id, received, title: '', source: '', author: '', tags: [] };
  const body = [];
  const problems = [];
  for (const item of usable) {
    const quote = item.quote;
    if (quote) body.push('> ' + escapeText(quote).replace(/\n/g, '\n> '), '');
    try {
      if (item.type === 'text') {
        const text = item.text ?? '';
        // 明确要求记下的文字按原文写入，文中提到的网址不触发补抓全文。
        const shared = bindingId ? { body: text } : parseShared(text);
        if (shared.url && (shared.kind || shared.title)) {
          note.title ||= shared.title || shared.url;
          note.source ||= shared.url;
          note.author ||= shared.author;
          note.tags.push(shared.kind === '视频号' ? '视频号' : '链接');
          body.push((shared.sentAt ? '*' + escapeText(shared.author) + ' · ' + shared.sentAt + '*\n\n' : '') +
            (shared.kind ? '[' + shared.kind + '] ' : '') + '[' + escapeText(shared.title || shared.url) + '](<' + shared.url + '>)');
          if (shared.body.replace(/^\[[^\]]+\]\s*/, '').replace(shared.url, '').trim() !== shared.title)
            body.push('', textWithLinks(shared.body));
        } else {
          // 转发的单条消息：前两行是发送人和时间，标题取正文。
          // 只有一个网址时，标题先写「平台 + 链接」，抓到全文后换成原文标题。
          const onlyUrl = shared.url && shared.body.trim() === shared.url;
          let host = '';
          try { host = new URL(shared.url).hostname.replace(/^www\./, ''); } catch { /* 不是网址 */ }
          note.title ||= onlyUrl ? (clipTarget(shared.url)?.name ?? host) + ' 链接'
            : shared.body.split(/\r?\n/).find(line => line.trim())?.trim().slice(0, 40) || '文字';
          note.author ||= shared.author;
          if (shared.url) note.source ||= shared.url;
          note.tags.push('文字');
          body.push((shared.sentAt ? '*' + escapeText(shared.author) + ' · ' + shared.sentAt + '*\n\n' : '') + textWithLinks(shared.body));
        }
      } else if (item.type === 'image') {
        const bytes = await item.load();
        note.title ||= '图片 ' + when;
        note.tags.push('图片');
        body.push(embed(saveFile('图片' + (sniff(bytes) || '.jpg'), bytes)));
      } else if (item.type === 'transcript') {
        note.title ||= '语音：' + item.text.replace(/\s+/g, ' ').slice(0, 30);
        note.tags.push('语音');
        body.push('**语音转文字：** ' + escapeText(item.text));
      } else if (item.type === 'voice') {
        const voice = item;
        let bytes = await item.load();
        let extension = sniff(bytes) || item.extension || '.silk';
        if (extension === '.silk') {
          try { bytes = await silkToWav(bytes); extension = '.wav'; } catch { /* 转换失败时保留原始 SILK 文件 */ }
        }
        note.title ||= voice.text ? '语音：' + voice.text.replace(/\s+/g, ' ').slice(0, 30) : '语音 ' + when;
        note.tags.push('语音');
        body.push(embed(saveFile('语音' + extension, bytes)));
        if (voice.text) body.push('', '**语音转文字：** ' + escapeText(voice.text));
      } else if (item.type === 'video') {
        const bytes = await item.load();
        note.title ||= '视频 ' + when;
        note.tags.push('视频');
        body.push(embed(saveFile('视频' + (sniff(bytes) || '.mp4'), bytes)));
      } else if (item.type === 'file') {
        const bytes = await item.load();
        const name = item.name || '文件';
        if (channel === 'clawbot' && /^聊天记录.*\.zip$/i.test(name) && bytes.readUInt32LE(0) === 0x04034b50) {
          const zip = readZip(bytes);
          const textEntry = [...zip.keys()].filter(entry => /\.txt$/i.test(entry))
            .sort((a, b) => a.split('/').length - b.split('/').length || Number(/聊天记录/.test(b)) - Number(/聊天记录/.test(a)))[0];
          if (!textEntry) throw new Error('聊天记录里没有找到文字记录');
          const text = read(zip, textEntry);
          const records = splitChatRecord(text);
          const zipFiles = new Map();
          for (const [entry, load] of zip) {
            if (entry !== textEntry) zipFiles.set(entry.split('/').pop(), { load });
          }
          for (const record of records) {
            try { saveRecord(record, zipFiles); }
            catch (error) { if (error.syscall) throw error; problems.push('第 ' + recordIndex + ' 条保存失败：' + error.message); }
          }
          // 未被正文引用的附件也保留，无法识别格式时仍保存整份文字。
          const media = new Map();
          for (const [name, item] of zipFiles) {
            if (item.used) continue;
            try {
              const content = item.load();
              if (content) media.set(name, saveFile(name, content));
            } catch (error) { if (error.syscall) throw error; problems.push(name + '：' + error.message); }
          }
          if (records.length && entries.length) continue;
          const record = chatRecordMarkdown(text, media);
          note.title ||= '聊天记录 ' + when;
          note.tags.push('聊天记录');
          body.push(record.body);
        } else {
          note.title ||= name.replace(/\.[^.]+$/, '');
          note.tags.push('文件');
          body.push(embed(saveFile(name, bytes)));
        }
      }
    } catch (error) {
      if (error.syscall || item.ref) throw error;
      problems.push(error.message);
      body.push('⚠️ ' + escapeText(error.message));
    }
    body.push('');
  }
  if (entries.length) {
    if (note.title || body.some(Boolean)) entries.push(writeNote(note, body, clipTarget(note.source)));
    const count = entries.filter(entry => entry.clip).length;
    return { entries, reply: '✅ 已分别保存为 ' + entries.length + ' 篇笔记。' +
      (count ? '\n⏳ 正在逐条读取 ' + count + ' 个链接，能获取的正文和附件会补到对应笔记。' : '') +
      (problems.length ? '\n⚠️ 部分内容未保存：' + problems.slice(0, 3).join('；') : '') };
  }
  const onlyText = usable.length === 1 && usable[0].type === 'text';
  const explicitLink = onlyText && (usable[0].text.trim() === note.source || /^\s*\[链接\]/.test(usable[0].text));
  const target = onlyText && (clipTarget(note.source) || (channel !== 'clawbot' && explicitLink
    ? articleCard({ url: note.source, kind: '链接' }) : null));
  const { file, clip } = writeNote(note, body, target);
  if (clip) {
    return { title: note.title, file, clip,
      reply: '✅ 已保存链接：' + note.title + (clip.mode === 'channels'
        ? '\n⏳ 正在检查视频号分享页能否保存视频。'
        : '\n⏳ 正在用浏览器打开' + clip.name + '抓取全文' + (clip.mode === 'page' ? '和视频' : '') + '，完成后告诉你。') };
  }
  if (note.tags.includes('视频号') && !note.tags.includes('视频') && !problems.length && !savedFiles.length)
    return { title: note.title, file, reply: '已保存视频号分享信息，未收到视频文件。要保存视频，请直接发送原视频文件。' };
  const prefix = problems.length ? '⚠️ 已保存，但有内容没下载下来：' + problems.join('；') + '\n' : '✅ 已保存到笔记库：';
  return { reply: prefix + note.title, title: note.title, file };
}

// ---------- 抓全文 ----------

// 能单独处理一个网址的平台插件。page：插件打开详情页读取正文、图片和视频；article：插件按文章读取正文排版和图片。
const CLIP_RULES = [
  { key: 'xhs', name: '小红书', mode: 'page',
    test: url => (/(^|\.)(xiaohongshu|rednote)\.com$/.test(url.hostname) && /^\/(?:explore|discovery\/item)\/[0-9a-f]{24}/i.test(url.pathname)) || url.hostname === 'xhslink.com' },
  { key: 'douyin', name: '抖音', mode: 'page',
    test: url => (/(^|\.)douyin\.com$/.test(url.hostname) && (url.hostname === 'v.douyin.com' || /^\/(?:video|note)\/\d+/.test(url.pathname))) ||
      (/(^|\.)iesdouyin\.com$/.test(url.hostname) && /^\/share\/(?:video|note)\/\d+/.test(url.pathname)) },
  { key: 'bilibili', name: 'B 站', mode: 'page',
    test: url => url.hostname === 'b23.tv' || (/^(?:www\.|m\.)?bilibili\.com$/.test(url.hostname) && /^\/video\/(?:BV[0-9A-Za-z]{10}|av\d+)/i.test(url.pathname)),
    rewrite: url => { if (url.hostname === 'm.bilibili.com' || url.hostname === 'bilibili.com') url.hostname = 'www.bilibili.com'; return url; } },
  { key: 'wechat', name: '视频号', mode: 'channels', video: () => true,
    test: url => url.host === 'weixin.qq.com' && !url.username && !url.password && /^\/sph\/[\w-]+\/?$/.test(url.pathname) },
  { key: 'wechat', name: '公众号文章', mode: 'article', test: url => url.hostname === 'mp.weixin.qq.com' && /^\/s\b/.test(url.pathname) },
  { key: 'zhihu', name: '知乎', mode: 'article',
    test: url => (url.hostname === 'zhuanlan.zhihu.com' && /^\/p\/\d+/.test(url.pathname)) ||
      (/(^|\.)zhihu\.com$/.test(url.hostname) && /^\/question\/\d+\/answer\/\d+/.test(url.pathname)) },
  { key: 'csdn', name: 'CSDN', mode: 'article', test: url => url.hostname === 'blog.csdn.net' && /\/article\/details\/\d+/.test(url.pathname) },
  { key: 'toutiao', name: '今日头条', mode: 'article',
    test: url => /(^|\.)toutiao\.com$/.test(url.hostname) && /^\/(?:article|w|video|group)\/\d+/.test(url.pathname),
    video: url => /^\/video\//.test(url.pathname) }
];

// 合并转发中的普通网页卡片也交给微信扩展的文章阅读器。不要自动打开正文里随手提到的陌生网址。
function articleCard(shared) {
  if (shared.kind !== '链接' || !shared.url) return null;
  let url;
  try { url = new URL(shared.url); } catch { return null; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      !/\.[a-z]{2,}$/i.test(url.hostname) || /\.(?:localhost|local|internal|lan|home|invalid|test|onion)$/i.test(url.hostname))
    return null;
  return { plugin: 'wechat', name: '网页文章', mode: 'article', url: url.href, video: false,
    noteId: 'clip-' + crypto.createHash('sha1').update(url.href).digest('hex').slice(0, 16) };
}

export function clipTarget(value) {
  if (!value) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) return null;
  const rule = CLIP_RULES.find(candidate => candidate.test(url));
  if (!rule) return null;
  if (rule.rewrite) url = rule.rewrite(url);
  if (url.protocol === 'http:') url.protocol = 'https:';
  return { plugin: rule.key, name: rule.name, mode: rule.mode, url: url.href, video: rule.video?.(url) ?? false,
    noteId: 'clip-' + crypto.createHash('sha1').update(url.href).digest('hex').slice(0, 16) };
}

function read(zip, entry) {
  return zip.get(entry)().toString('utf8');
}
