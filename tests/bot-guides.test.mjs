import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const bots = ['clawbot', 'feishu', 'dingtalk', 'qqbot', 'wecom'];
const read = name => fs.readFileSync(new URL('../' + name, import.meta.url), 'utf8');

test('每个机器人都有独立的本地绑定指南，页面和图片均随安装包提供', () => {
  const installer = read('installer.iss');
  assert.ok(installer.includes('Source: "help\\*.html"'));
  assert.ok(installer.includes('Source: "help\\binding.css"'));
  assert.doesNotMatch(read('help/binding.css'), /@import|url\(/i);
  for (const key of bots) {
    const page = read('help/' + key + '.html');
    assert.ok(page.includes('href="' + key + '.html" aria-current="page"'));
    assert.equal(page.match(/aria-current=/g)?.length, 1);
    assert.match(page, /<h2>验证绑定<\/h2>/);
    assert.match(page, key === 'clawbot' ? /提交数字/ : /复制配对指令/);
    assert.doesNotMatch(page, /<script|<form|<iframe|src="https?:/i);
    for (const bot of bots) assert.ok(page.includes('href="' + bot + '.html"'));
    for (const [, target] of page.matchAll(/(?:src|href)="([^"]+)"/g)) {
      if (target.startsWith('https://')) continue;
      assert.ok(fs.existsSync(new URL('../help/' + target, import.meta.url)), target);
    }
    assert.ok(installer.includes('Source: "logos\\' + key + '.png"'));
  }
});
