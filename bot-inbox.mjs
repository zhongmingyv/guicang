// 每个绑定一个收件箱。消息及已下载的附件加密保存，成功处理后一起删除。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export function openInbox(base, binding, key) {
  const dir = path.join(base, 'state', 'bots', 'pending');
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, binding + '.sqlite'));
  db.exec('PRAGMA auto_vacuum=FULL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000;');
  db.exec(
    'CREATE TABLE IF NOT EXISTS inbox (seq INTEGER PRIMARY KEY, id TEXT UNIQUE, body BLOB NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS media (id TEXT REFERENCES inbox(id) ON DELETE CASCADE, idx INTEGER, name BLOB, data BLOB NOT NULL, PRIMARY KEY(id,idx));'
  );
  const insert = db.prepare('INSERT OR IGNORE INTO inbox(id,body) VALUES(?,?)');
  const remove = db.prepare('DELETE FROM inbox WHERE id=?');
  const read = db.prepare('SELECT body FROM inbox WHERE id=?');
  const list = db.prepare('SELECT id FROM inbox ORDER BY seq');
  const lookup = db.prepare('SELECT name FROM media WHERE id=? AND idx=?');
  const readMedia = db.prepare('SELECT data FROM media WHERE id=? AND idx=?');
  const writeMedia = db.prepare('INSERT OR REPLACE INTO media(id,idx,name,data) VALUES(?,?,?,?)');
  const secret = crypto.hkdfSync('sha256', key, binding, 'guicang/inbox/v1', 32);
  function seal(label, bytes) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', secret, iv);
    cipher.setAAD(Buffer.from(label));
    return Buffer.concat([iv, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
  }
  function unseal(label, data) {
    const cipher = crypto.createDecipheriv('aes-256-gcm', secret, data.subarray(0, 12));
    cipher.setAAD(Buffer.from(label));
    cipher.setAuthTag(data.subarray(-16));
    return Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]);
  }

  return {
    ids: () => list.all().map(row => row.id),
    add(message, vault) {
      const bytes = Buffer.from(JSON.stringify({ message, vault }));
      return insert.run(message.id, seal(message.id, bytes)).changes > 0;
    },
    read(id) {
      const row = read.get(id);
      return row && JSON.parse(unseal(id, row.body).toString('utf8'));
    },
    cached(id, index) {
      const row = lookup.get(id, index);
      if (row?.name) row.name = unseal(id + '/' + index + '/name', row.name).toString('utf8');
      return row;
    },
    media(id, index) {
      const row = readMedia.get(id, index);
      return row && unseal(id + '/' + index, row.data);
    },
    saveMedia(id, index, data, name) {
      const label = id + '/' + index;
      writeMedia.run(id, index, name ? seal(label + '/name', Buffer.from(name)) : null, seal(label, data));
    },
    done(id) { remove.run(id); },
    close() { db.close(); }
  };
}
