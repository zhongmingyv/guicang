// 只处理归仓笔记引用的本地图片。自动识别和手动补识别共用同一套范围检查和写入逻辑。
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { markdownFiles, parseFrontmatter } from './archive-history.mjs';
import { pathKey } from './bot-search.mjs';
import { MAX_IMAGE_BYTES } from './ocr-engine.mjs';

const archiveFolder = /^(?:收藏|账号-[0-9a-f]{12})$/;
const imageType = /\.(?:png|jpe?g|bmp|gif|webp|tiff?|avif|heic|heif)$/i;
const maxNoteBytes = 16 * 1024 * 1024;

function allowed(scope, file) {
  const relative = path.relative(scope.vault, file);
  if (!relative || path.isAbsolute(relative)) return false;
  let current = '';
  for (const part of relative.split(path.sep)) {
    if (part.startsWith('.') || /[:\\\x00-\x1f]|[. ]$/.test(part)) return false;
    current = current ? current + '/' + part : part;
    if (scope.protectedFolders.has(pathKey(current))) return false;
  }
  return true;
}

export async function* archivedNotes(scope) {
  const enter = directory => {
    const parts = path.relative(scope.vault, directory).split(path.sep);
    return (parts.length === 1 || archiveFolder.test(parts[1])) && allowed(scope, directory);
  };
  for await (const file of markdownFiles(scope.vault, enter)) {
    if (archiveFolder.test(path.relative(scope.vault, file).split(path.sep)[1]) && allowed(scope, file)) yield file;
  }
}

function* imageFiles(scope, file, source, body) {
  const seen = new Set();
  const root = path.join(scope.vault, source);
  const embeds = /(?<!\\)(?:!\[\[([^|\]\r\n]+)(?:\|[^\]\r\n]*)?\]\]|(?:!\[[^\]\r\n]*\]|\[📎 [^\]\r\n]*\])\((?:<([^>\r\n]+)>|([^\s)]+))\))/g;
  for (const match of body.matchAll(embeds)) {
    let link = match[1];
    if (!link) try { link = decodeURIComponent(match[2] ?? match[3]); } catch { continue; }
    link = link.replace(/\\/g, '/');
    if (!imageType.test(link) || /[:\x00-\x1f]|^\/|\/\.\.?(?:\/|$)/.test(link.replace(/^(\.\.\/)+/, ''))) continue;
    const base = link.startsWith('.') ? path.dirname(file) : link.startsWith('附件/') ? root : scope.vault;
    const image = path.resolve(base, link);
    if (!allowed(scope, image) || !path.relative(root, image).startsWith('附件' + path.sep) || seen.has(image)) continue;
    seen.add(image);
    yield image;
  }
}

// 保护列表按相对路径匹配。还要排除硬链接、目录联接和符号链接，避免通过别名读写其他目录。
async function localFile(file, limit) {
  const stat = await fs.lstat(file);
  return stat.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size <= limit &&
    path.relative(file, await fs.realpath(file)) === '';
}

export function normalizeOcr(text) {
  // Windows 简体中文引擎会在相邻汉字之间添加空格，直接写入会使连续关键词搜不到。
  return text.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
    .replace(/(\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu, '$1').trim();
}

function block(hash, index, text) {
  const quoted = text.replace(/([\\<>\x60*_\[\]#~!|])/g, '\\$1').replace(/^/gm, '> ');
  return '<!-- guicang-ocr:v1:' + hash + ' -->\n> [!note]- 图片 ' + index + ' 识别文字\n' +
    quoted + '\n<!-- /guicang-ocr -->';
}

export async function recognizeNote({ scope, file, engine, check = async () => {}, cache = new Map() }) {
  const result = { added: 0, skipped: 0, failed: 0 };
  const parts = path.relative(scope.vault, file).split(path.sep);
  if (!path.isAbsolute(file) || !/\.md$/i.test(file) || parts.length < 3 || !archiveFolder.test(parts[1]) ||
      !allowed(scope, file) || !await localFile(file, maxNoteBytes)) return result;
  const raw = await fs.readFile(file, 'utf8');
  const note = parseFrontmatter(raw);
  if (!note) return result;
  const { props, body } = note;
  const source = props.source_plugin || (props.xiaohongshu_id && '小红书');
  if (source !== parts[0] || !(props.source_id || props.xiaohongshu_id)) return result;
  const hashes = new Set(Array.from(body.matchAll(/^<!-- guicang-ocr:v1:([a-f0-9]{64}) -->\r?$/gm), m => m[1]));
  const additions = [];
  let index = 0;
  for (const image of imageFiles(scope, file, source, body)) {
    index++;
    await check();
    try {
      if (!await localFile(image, MAX_IMAGE_BYTES)) { result.skipped++; continue; }
      const bytes = await fs.readFile(image);
      const hash = createHash('sha256').update(bytes).digest('hex');
      if (hashes.has(hash)) { result.skipped++; continue; }
      let text = cache.get(hash);
      if (text === undefined) {
        text = normalizeOcr(await engine.recognize(bytes));
        if (cache.size >= 64) cache.delete(cache.keys().next().value);
        if (text.length < 65536) cache.set(hash, text);
      }
      if (!text) { result.skipped++; continue; }
      additions.push(block(hash, index, text));
      hashes.add(hash);
    } catch (error) {
      if (error.code === 'OCR_UNAVAILABLE') throw error;
      result.failed++;
    }
  }
  if (!additions.length) return result;
  await check();
  if (!await localFile(file, maxNoteBytes)) { result.failed += additions.length; return result; }
  // 不创建、不截断。切换库、保护范围变化或原文被编辑时放弃本次写入。
  const handle = await fs.open(file, constants.O_RDWR | constants.O_APPEND);
  try {
    if ((await handle.stat()).nlink !== 1 || await handle.readFile('utf8') !== raw) {
      result.failed += additions.length;
      return result;
    }
    await check();
    const extra = (raw.endsWith('\n') ? '\n' : '\n\n') + additions.join('\n\n') + '\n';
    await handle.appendFile(raw.includes('\r\n') ? extra.replace(/\n/g, '\r\n') : extra, 'utf8');
    result.added = additions.length;
    return result;
  } finally { await handle.close(); }
}
