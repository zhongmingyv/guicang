// 只复制明确列出的发行资源。永远不递归复制项目根、用户配置或本机 node_modules。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../../', import.meta.url));
const workers = [
  'archive-history', 'archive', 'bot-core', 'bot-dingtalk', 'bot-feishu', 'bot-inbox', 'bot-notes',
  'bot-qqbot', 'bot-search', 'bot-wecom', 'bot-worker', 'clawbot', 'desktop-platform', 'edge',
  'login', 'media-tools', 'ocr-engine', 'ocr-worker', 'ocr', 'platform-window', 'schedule', 'startup-favorites'
];
export const sources = ['xhs', 'douyin', 'bilibili', 'wechat', 'zhihu', 'csdn', 'tieba', 'toutiao',
  'yuque', 'yinxiang', 'youdao', 'notion', 'siyuan', 'qzone', 'weibo'];
const bots = ['clawbot', 'dingtalk', 'feishu', 'qqbot', 'wecom'];

export function stage(target) {
  if (!path.isAbsolute(target) || fs.existsSync(target)) throw new Error('需要新的绝对路径作为打包目录');
  fs.mkdirSync(target);
  const copy = (from, to = from) => {
    const source = path.join(project, from);
    const destination = path.join(target, to);
    if (!fs.lstatSync(source).isFile()) throw new Error('无效资源 ' + from);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
  };
  for (const item of workers) copy(item + '.mjs');
  for (const item of ['package.json', 'package-lock.json', 'guicang.ico', 'help/binding.css']) copy(item);
  copy('macos/runtime/mac-bookmarks.mjs', 'mac-bookmarks.mjs');
  for (const key of [...sources, ...bots, 'bookmarks']) copy('logos/' + key + '.png');
  for (const bot of bots) copy('help/' + bot + '.html');
  for (const folder of ['extension-common', ...sources.map(key => key + '-extension')]) {
    for (const file of fs.readdirSync(path.join(project, folder))) {
      if (/^(?:manifest\.json|(?:article|capture|hook|launch|markdown|media|note-api|platform|profile|queue)\.js|(?:launch|queue)\.html|queue\.css|icon(?:16|32|48|128)\.png)$/.test(file))
        copy(folder + '/' + file);
    }
    if (folder !== 'extension-common') JSON.parse(fs.readFileSync(path.join(target, folder, 'manifest.json'), 'utf8'));
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) stage(process.argv[2]);
