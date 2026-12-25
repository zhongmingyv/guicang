// 仅在用户点击「浏览器书签」时读取 Chrome 和 Edge 的本地书签。拒绝覆盖普通笔记。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const marker = '<!-- guicang:mac-bookmarks:v1 -->';
const clean = value => String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/([\\\[\]<>#*_!|])/g, '\\$1');

function render(roots, name) {
  const lines = [marker, '# ' + clean(name)];
  let count = 0;
  function visit(folder, title, depth) {
    if (!Array.isArray(folder?.children) || depth > 64) return;
    lines.push('', '#'.repeat(Math.min(6, depth)) + ' ' + clean(title), '');
    for (const item of folder.children) {
      if (item?.type === 'folder') visit(item, item.name, depth + 1);
      else if (item?.type === 'url' && /^https?:\/\/[^\s<>]+$/i.test(item.url)) {
        lines.push('- [' + clean(item.name || item.url) + '](<' + item.url + '>)');
        count++;
      }
    }
  }
  for (const [key, title] of [['bookmark_bar', '书签栏'], ['other', '其他书签'], ['synced', '移动设备书签']])
    visit(roots[key], title, 2);
  return { count, text: lines.join('\n') + '\n' };
}

async function stat(file) {
  return fs.lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
}

export async function syncBookmarks(vault, home = os.homedir()) {
  if (!path.isAbsolute(vault)) throw new Error('vault');
  const root = await fs.realpath(vault);
  const directory = path.join(root, '浏览器书签');
  const support = path.join(home, 'Library', 'Application Support');
  let notes = 0, links = 0;
  for (const [browser, relative] of [['Chrome', 'Google/Chrome'], ['Edge', 'Microsoft Edge']]) {
    const profiles = path.join(support, relative);
    if (!(await stat(profiles))?.isDirectory()) continue;
    for (const profile of await fs.readdir(profiles, { withFileTypes: true })) {
      if (!profile.isDirectory() || !/^(Default|Profile \d+)$/.test(profile.name)) continue;
      const input = path.join(profiles, profile.name, 'Bookmarks');
      if (!(await stat(input))?.isFile()) continue;
      const { roots } = JSON.parse(await fs.readFile(input, 'utf8'));
      if (!roots || !Object.values(roots).some(r => Array.isArray(r?.children))) continue;
      const name = browser + ' 书签' + (profile.name === 'Default' ? '' : '（' + profile.name + '）');
      const { text, count } = render(roots, name);
      if (!await stat(directory)) await fs.mkdir(directory);
      if (!(await stat(directory))?.isDirectory() || await fs.realpath(directory) !== directory) throw new Error('directory');
      const target = path.join(directory, name + '.md');
      const record = await stat(target);
      if (record && (!record.isFile() || record.nlink !== 1)) throw new Error('alias');
      const original = record ? await fs.readFile(target, 'utf8') : '';
      if (record && !original.startsWith(marker + '\n')) throw new Error('conflict');
      if (original !== text) {
        const temp = path.join(directory, '.' + randomUUID() + '.tmp');
        await fs.writeFile(temp, text, { flag: 'wx', mode: 0o600 });
        try {
          if (!record) await fs.link(temp, target);
          else if (await fs.readFile(target, 'utf8') === original) await fs.rename(temp, target);
          else throw new Error('conflict');
        } finally { await fs.rm(temp, { force: true }); }
      }
      notes++;
      links += count;
    }
  }
  return { notes, links };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const input = createInterface({ input: process.stdin });
  for await (const line of input) {
    let message;
    try {
      const { notes, links } = await syncBookmarks(JSON.parse(line).vault);
      message = notes ? '已同步 ' + notes + ' 份书签清单，共 ' + links + ' 条链接。' : '没有找到 Chrome 或 Edge 书签。';
    } catch { message = '书签同步未完成，请检查文件权限和同名笔记。'; }
    process.stdout.write(JSON.stringify({ type: 'status', message }) + '\n');
  }
}
