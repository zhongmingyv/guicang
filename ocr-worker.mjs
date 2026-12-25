// 桌面端通过标准输入发指令。只排队新归档的文件路径，识别结果仅写在原笔记里。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { desktop } from './desktop-platform.mjs';
import { searchScope } from './bot-search.mjs';
import { archivedNotes, recognizeNote } from './ocr.mjs';
import { createOcrEngine } from './ocr-engine.mjs';

const state = desktop.stateDirectory;
const settings = () => JSON.parse(readFileSync(path.join(state, 'settings.json'), 'utf8').replace(/^\uFEFF/, ''));
const engine = createOcrEngine();
const cache = new Map();
let db, running = false, closing = false, history = null, cancel = false, probe = false;
let auto = false, generation = 0;
const send = (type, message) => {
  if (!closing) process.stdout.write(JSON.stringify({ type, message }) + '\n');
};
const stopped = () => Object.assign(new Error(), { code: 'STOPPED' });
const failure = error => error.code === 'OCR_UNAVAILABLE'
  ? desktop.ocrUnavailable
  : '图片识别未完成，请检查笔记库、保护列表和目录权限。';

function queue() {
  if (!db) {
    db = new DatabaseSync(path.join(state, 'ocr.sqlite'));
    db.exec('PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS pending (file TEXT PRIMARY KEY)');
  }
  return db;
}

async function runNote(scope, file, manual) {
  const token = generation;
  async function check() {
    const current = settings();
    if (closing || (manual ? cancel : (!current.AutoOcr || token !== generation))) throw stopped();
    const latest = await searchScope(current);
    if (latest.vault !== scope.vault || latest.signature !== scope.signature) throw stopped();
  }
  return recognizeNote({ scope, file, engine, check, cache });
}

async function backfill() {
  const current = settings();
  if (current.Vault !== history.vault) {
    send('done', '笔记库已切换，补识别已停止。');
    return;
  }
  const scope = await searchScope(current);
  await engine.probe();
  let scanned = 0, added = 0, failed = 0, last = 0;
  const summary = () => '检查 ' + scanned + ' 篇，新增 ' + added + ' 张' + (failed ? '，未完成 ' + failed + ' 项' : '') + '。';
  try {
    for await (const file of archivedNotes(scope)) {
      if (closing || cancel) throw stopped();
      const t = Date.now();
      if (t - last > 500) {
        send('progress', '正在补识别，' + summary());
        last = t;
        const latest = await searchScope(settings());
        if (latest.vault !== scope.vault || latest.signature !== scope.signature) throw stopped();
      }
      scanned++;
      try {
        const result = await runNote(scope, file, true);
        added += result.added;
        failed += result.failed;
      } catch (error) {
        if (['STOPPED', 'OCR_UNAVAILABLE'].includes(error.code)) throw error;
        failed++;
      }
    }
    send('done', '补识别完成，' + summary());
  } catch (error) {
    if (error.code !== 'STOPPED') throw error;
    send('done', '补识别已停止，' + summary());
  }
}

async function pump() {
  if (running) return;
  running = true;
  try {
    while (!closing) {
      if (history) {
        try { await backfill(); }
        catch (error) { send('error', failure(error)); }
        finally { history = null; cancel = false; }
      } else if (probe) {
        probe = false;
        send('status', '已开启新归档图片识别，系统语言为 ' + await engine.probe() + '。');
      } else {
        if (!auto) break;
        const next = queue().prepare('SELECT file FROM pending ORDER BY rowid LIMIT 1').get();
        if (!next) break;
        const current = settings();
        if (!current.AutoOcr) break;
        const scope = await searchScope(current);
        try {
          const result = await runNote(scope, next.file, false);
          if (result.failed) send('warning', '有图片未能识别，原归档已保留，可稍后补识别。');
        } catch (error) {
          if (error.code === 'OCR_UNAVAILABLE') throw error;
          if (!['STOPPED', 'ENOENT'].includes(error.code)) send('warning', failure(error));
        }
        if (closing) break; // 退出时保留当前任务，下次启动凭笔记里的标记去重。
        queue().prepare('DELETE FROM pending WHERE file=?').run(next.file);
      }
    }
  } catch (error) {
    send('warning', failure(error));
  } finally {
    engine.close();
    cache.clear();
    running = false;
    if (!closing && history) void pump();
  }
}

const input = createInterface({ input: process.stdin });
input.on('line', line => {
  let command;
  try {
    command = JSON.parse(Buffer.from(line, 'base64').toString('utf8'));
    switch (command.type) {
      case 'cancel': cancel = Boolean(history); return;
      case 'history': history = command; break;
      case 'disable':
        generation++;
        auto = probe = false;
        queue().exec('DELETE FROM pending');
        return;
      case 'enable':
      case 'resume':
      case 'saved':
        if (!settings().AutoOcr) return;
        auto = true;
        if (command.type === 'enable') probe = true;
        if (command.type === 'saved' && path.isAbsolute(command.file))
          queue().prepare('INSERT OR IGNORE INTO pending VALUES (?)').run(command.file);
        break;
      default: return;
    }
    void pump();
  } catch (error) { send(command?.type === 'history' ? 'error' : 'warning', failure(error)); }
});
input.on('close', () => {
  closing = true;
  engine.close();
});
