import fs from 'node:fs';
import * as files from 'node:fs/promises';
import path from 'node:path';
import * as sqlite from 'node:sqlite';

const keyPattern = /^[a-z0-9][a-z0-9_-]{0,79}$/i;
const imagePattern = /\.(?:jpg|png|webp|gif|avif)$/i;
const videoPattern = /\.(?:mp4|webm)$/i;

export function sourceKey(plugin) {
  return plugin.key ?? 'edge-' + plugin.id;
}

export function normalizeItemId(plugin, id) {
  return plugin.key === 'bilibili' ? id : id.toLowerCase();
}

function underVault(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
    ? relative.split(path.sep).join('/') : null;
}

function currentFile(root, relative) {
  if (!relative || !underVault(root, path.resolve(root, relative))) return false;
  try { return fs.lstatSync(path.resolve(root, relative)).isFile(); }
  catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    throw error;
  }
}

function scalar(value) {
  if (value.startsWith('"')) {
    try { const parsed = JSON.parse(value); if (typeof parsed === 'string') return parsed; } catch { /* unquoted values below */ }
  }
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replace(/''/g, "'");
  return value.replace(/\s+#.*$/, '').trim();
}

export function parseFrontmatter(text) {
  const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!match) return null;
  const props = Object.create(null);
  for (const line of match[1].split(/\r?\n/)) {
    const entry = /^([a-zA-Z_]+):[ \t]*(.*)$/.exec(line);
    if (entry) props[entry[1]] = scalar(entry[2].trim());
  }
  return { props, body: text.slice(match[0].length) };
}

function identify(props, plugins) {
  if (!props) return null;
  const id = props.source_id || props.xiaohongshu_id;
  if (!keyPattern.test(id ?? '')) return null;
  let plugin;
  if (props.source_key) plugin = plugins.find(candidate => sourceKey(candidate) === props.source_key);
  else if (props.xiaohongshu_id) plugin = plugins.find(candidate => candidate.key === 'xhs');
  else plugin = plugins.find(candidate => candidate.name === props.source_plugin);
  return plugin ? { plugin, id: normalizeItemId(plugin, id) } : null;
}

export async function* markdownFiles(directory, enter = () => true) {
  let entries;
  try { entries = await files.readdir(directory, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const location = path.join(directory, entry.name);
    if (entry.isDirectory() && enter(location)) yield* markdownFiles(location, enter);
    else if (entry.isFile() && /\.md$/i.test(entry.name)) yield location;
  }
}

async function readArchive(root, filename, plugins, archiveRoot) {
  const handle = await files.open(filename, 'r').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!handle) return null;
  try {
    const buffer = Buffer.alloc(8192);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const props = parseFrontmatter(buffer.toString('utf8', 0, bytesRead))?.props;
    const identity = identify(props, plugins);
    if (!identity) return null;
    const { plugin, id } = identity;
    const stat = await handle.stat();
    const tail = Buffer.alloc(Math.min(stat.size, 131072));
    const written = await handle.read(tail, 0, tail.length, stat.size - tail.length);
    let body = tail.toString('utf8', 0, written.bytesRead);
    // 补识别文字可能把原来的附件区挤出末尾 128 KiB。重建索引时回读归仓生成的正文。
    if (stat.size > tail.length && body.includes('<!-- /guicang-ocr -->')) {
      const original = Buffer.alloc(Math.min(stat.size, 2 * 1024 * 1024));
      const read = await handle.read(original, 0, original.length, 0);
      body = original.toString('utf8', 0, read.bytesRead).split('<!-- guicang-ocr:v1:', 1)[0];
    }
    const media = [];
    const prefix = '附件/';
    // 附件引用有两种写法：旧笔记的 ![[路径]] 和现在的标准 Markdown ![](编码后的路径)。
    for (const embed of body.matchAll(/^!(?:\[\[([^|\]\r\n]+)(?:\|[^\]\r\n]*)?\]\]|\[[^\]\r\n]*\]\(<?([^)\s>]+)>?\))/gm)) {
      let link = embed[1] ?? embed[2];
      if (embed[2]) try { link = decodeURIComponent(link); } catch { continue; }
      link = link.replace(/\\/g, '/');
      const part = link.lastIndexOf(prefix);
      if (part < 0) continue;
      const managed = link.slice(part + prefix.length);
      if (!managed.startsWith(id + '-') || !/^[a-z0-9_-]+\/\d+\.[a-z0-9]+$/i.test(managed)) continue;
      const given = underVault(root, path.resolve(link.startsWith('.') ? path.dirname(filename) : root, link));
      const original = underVault(root, path.join(archiveRoot(root, plugin), '附件', managed));
      if (original) media.push(currentFile(root, given) ? given : original);
    }
    const images = media.filter(file => imagePattern.test(file)).length;
    const video = media.some(file => videoPattern.test(file)) || /^视频 · 已保存到本地\s*$/m.test(body);
    const partial = /^图片 · 已保存 (\d+) \/ (\d+) 张\s*$/m.exec(body);
    const archived = Date.parse(props.archived ?? '');
    return {
      key: sourceKey(plugin), id, title: props.title || path.basename(filename, '.md'), url: props.source || '',
      date: Number.isFinite(archived) ? archived : stat.mtimeMs,
      notePath: underVault(root, filename), media: [...new Set(media)],
      expectedImages: partial ? Number(partial[2]) : images, savedImages: partial ? Number(partial[1]) : images,
      expectedVideo: video || /^视频 · 仅保留原文链接\s*$/m.test(body), savedVideo: video
    };
  } finally {
    await handle.close();
  }
}

export function createHistory(file, archiveRoot) {
  const Database = sqlite.DatabaseSync ?? sqlite.Database;
  const db = new Database(file);
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
    db.exec(
      'CREATE TABLE IF NOT EXISTS archive_items (' +
      'vault_id TEXT NOT NULL, source_key TEXT NOT NULL, item_id TEXT NOT NULL,' +
      'title TEXT NOT NULL, source_url TEXT NOT NULL, archived_at INTEGER NOT NULL,' +
      'note_path TEXT NOT NULL, note_present INTEGER NOT NULL,' +
      'expected_images INTEGER NOT NULL, saved_images INTEGER NOT NULL,' +
      'expected_video INTEGER NOT NULL, saved_video INTEGER NOT NULL, media_paths TEXT NOT NULL,' +
      'PRIMARY KEY (vault_id, source_key, item_id)) STRICT'
    );
  } catch (error) {
    db.close();
    throw error;
  }

  const write = db.prepare(
    'INSERT INTO archive_items VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?) ' +
    'ON CONFLICT(vault_id, source_key, item_id) DO UPDATE SET note_path=excluded.note_path, note_present=1'
  );
  const ids = db.prepare('SELECT item_id FROM archive_items WHERE vault_id=? AND source_key=? ORDER BY item_id');
  const get = db.prepare('SELECT * FROM archive_items WHERE vault_id=? AND source_key=? AND item_id=?');
  const vaultRows = db.prepare('SELECT * FROM archive_items WHERE vault_id=?');
  const bySource = db.prepare('SELECT * FROM archive_items WHERE vault_id=? AND source_key=? ORDER BY archived_at DESC LIMIT ?');
  const missing = db.prepare('UPDATE archive_items SET note_present=0 WHERE vault_id=? AND source_key=? AND item_id=? AND note_path=?');
  const imported = new Map(), scans = new Map();

  function record(vault, item) {
    write.run(vault.id, item.key, item.id, item.title, item.url, Math.trunc(item.date), item.notePath,
      item.expectedImages, item.savedImages, Number(item.expectedVideo), Number(item.savedVideo), JSON.stringify(item.media));
  }

  async function scan(vault, plugins) {
    const available = new Set(plugins.map(sourceKey));
    const previous = vaultRows.all(vault.id).filter(row => available.has(row.source_key));
    const knownPaths = new Map(previous.map(row => [row.source_key + ':' + row.item_id, row.note_path]));
    const found = new Map();
    for await (const file of markdownFiles(vault.root)) {
      const item = await readArchive(vault.root, file, plugins, archiveRoot);
      if (!item) continue;
      const identity = item.key + ':' + item.id;
      const current = found.get(identity);
      const known = knownPaths.get(identity);
      if (!current || item.notePath === known || (current.notePath !== known && item.notePath.localeCompare(current.notePath) < 0))
        found.set(identity, item);
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const old of previous) {
        const current = found.get(old.source_key + ':' + old.item_id);
        if (!current) missing.run(vault.id, old.source_key, old.item_id, old.note_path);
      }
      for (const item of found.values()) record(vault, item);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  async function ensure(vault, plugins, refreshMissing = false) {
    while (scans.has(vault.id)) await scans.get(vault.id);
    const known = imported.get(vault.id);
    const keys = plugins.map(sourceKey);
    const rows = vaultRows.all(vault.id).filter(row => keys.includes(row.source_key));
    if (known?.root === vault.root && keys.every(key => known.keys.has(key)) && !rows.some(row => {
      const exists = currentFile(vault.root, row.note_path);
      return exists !== Boolean(row.note_present) || (refreshMissing && !exists);
    })) return;
    const completion = scan(vault, plugins).then(() =>
      imported.set(vault.id, { root: vault.root, keys: new Set(keys) }));
    scans.set(vault.id, completion);
    try { await completion; }
    finally { if (scans.get(vault.id) === completion) scans.delete(vault.id); }
  }

  return {
    ensure,
    invalidate: vault => imported.delete(vault.id),
    has: (vault, plugin, id) => Boolean(get.get(vault.id, sourceKey(plugin), id)),
    catalog: (vault, plugin) => ids.all(vault.id, sourceKey(plugin)).map(row => row.item_id),
    list(vault, plugin, limit) {
      return bySource.all(vault.id, sourceKey(plugin), limit).map(row => {
        const { vault_id, media_paths, note_present, ...details } = row;
        const attachments = JSON.parse(media_paths);
        return { ...details, note_present: Boolean(note_present), attachments,
          missing_attachments: attachments.filter(file => !currentFile(vault.root, file)) };
      });
    },
    record,
    async close() {
      await Promise.allSettled(scans.values());
      db.close();
    }
  };
}
