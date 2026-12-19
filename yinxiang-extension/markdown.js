// 各平台共用：在扩展页里把笔记的 HTML / ENML 转成 Markdown。桌面工具启动时复制到各扩展目录。
// 图片在正文中以 <<cm-image:N>> 占位，N 为 images 数组下标，最多 30 张；超出的图片保留原图链接。

export function imageSlots(limit = 30) {
  const images = [], slots = new Map();
  return {
    images,
    picture(url) {
      if (!url) return '';
      if (!slots.has(url) && images.length < limit) { slots.set(url, images.length); images.push(url); }
      return '\n\n' + (slots.has(url) ? '<<cm-image:' + slots.get(url) + '>>' : '![](' + url.replace(/[()\s<>]/g, encodeURIComponent) + ')') + '\n\n';
    }
  };
}

export function fence(code, language = '') {
  return '\n\n```' + String(language).replace(/[^a-z0-9+#]/gi, '').toLowerCase() + '\n' +
    String(code).replace(/ /g, ' ').replace(/^```/gm, ' ```').replace(/\n+$/, '') + '\n```\n\n';
}

export function tidy(markdown) {
  let fenced = false;
  return markdown.split('\n').map(line => {
    const marker = /^```/.test(line);
    if (marker) fenced = !fenced;
    if (fenced || marker) return line;
    // 嵌套列表靠行首缩进表示层级，保留；其他行去掉首尾空白。
    return /^\s+([-*+]|\d+\.)\s/.test(line) ? line.trimEnd() : line.trim();
  }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// special(node) 可处理平台私有元素（如印象笔记的 en-media），返回 undefined 时按普通 HTML 处理。
export function htmlToMarkdown(root, { slots = imageSlots(), special = () => undefined, base = 'https://example.invalid/' } = {}) {
  const escape = value => value.replace(/([\\`*_\[\]<>#|~])/g, '\\$1');
  const target = value => value.replace(/[()\s<>]/g, encodeURIComponent);
  const flat = value => value.replace(/\s*\n\s*/g, ' ').trim();
  const href = value => {
    try { const url = new URL(String(value ?? '').trim(), base); return ['https:', 'http:'].includes(url.protocol) ? url.href : ''; }
    catch { return ''; }
  };
  const skip = new Set(['script', 'style', 'noscript', 'object', 'embed', 'iframe', 'title', 'head', 'meta', 'link', 'button',
    'input', 'textarea', 'select', 'form', 'template', 'canvas', 'svg', 'video', 'audio']);
  const blocks = new Set(['p', 'div', 'section', 'article', 'header', 'footer', 'center', 'dl', 'dt', 'dd', 'address',
    'figure', 'figcaption', 'main', 'aside', 'details', 'summary', 'body', 'html']);
  const wrap = (value, mark) => {
    const core = value.trim();
    if (!core || core.includes('<<cm-image:') || core.includes('\n')) return value;
    const start = value.indexOf(core);
    return value.slice(0, start) + mark + core + mark + value.slice(start + core.length);
  };
  function walk(node, bold) {
    if (node.nodeType === 3 || node.nodeType === 4) return escape(node.nodeValue.replace(/[\s ]+/g, ' '));
    if (node.nodeType !== 1) return '';
    const tag = node.localName.toLowerCase();
    const style = node.getAttribute('style') ?? '';
    if (skip.has(tag) || /display:\s*none/.test(style)) return '';
    const custom = special(node, slots);
    if (custom !== undefined) return custom;
    const strong = bold || /font-weight:\s*(?:bold|[6-9]00)/.test(style);
    const inner = () => [...node.childNodes].map(child => walk(child, strong)).join('');
    if (tag === 'br') return '\n';
    if (tag === 'hr') return '\n\n---\n\n';
    if (tag === 'img') {
      const width = Number(node.getAttribute('width') || 0);
      if (width && width < 16) return '';
      return slots.picture(href(node.getAttribute('data-src') || node.getAttribute('data-original') || node.getAttribute('src')));
    }
    if (tag === 'pre' || /-en-codeblock:\s*true/.test(style)) {
      const lines = tag === 'pre' ? node.textContent
        : [...node.childNodes].map(child => child.nodeType === 1 && child.localName === 'br' ? '\n'
          : child.textContent + (child.nodeType === 1 && blocks.has(child.localName) ? '\n' : '')).join('');
      const language = /(?:language|lang)-([a-z0-9+#]+)/i.exec((node.querySelector?.('code')?.className ?? '') + ' ' + (node.getAttribute('class') ?? ''))?.[1];
      return fence(lines, language);
    }
    const heading = /^h([1-6])$/.exec(tag);
    if (heading) {
      const value = flat([...node.childNodes].map(child => walk(child, true)).join(''));
      return value ? '\n\n' + '#'.repeat(Number(heading[1])) + ' ' + value + '\n\n' : '';
    }
    if (tag === 'code') return node.textContent.trim() ? '`' + node.textContent.replace(/`/g, "'").trim() + '`' : '';
    if (tag === 'a') {
      const value = inner(), url = href(node.getAttribute('href'));
      return !url || value.includes('<<cm-image:') || !flat(value) ? value : '[' + flat(value) + '](' + target(url) + ')';
    }
    if (tag === 'blockquote') {
      const value = inner().replace(/\n{3,}/g, '\n\n').trim();
      return value ? '\n\n' + value.split('\n').map(line => '> ' + line.trim()).join('\n') + '\n\n' : '';
    }
    if (tag === 'ul' || tag === 'ol') {
      const items = [...node.children].filter(item => item.localName === 'li').map((item, index) => {
        const value = [...item.childNodes].map(child => walk(child, strong)).join('').replace(/\n{2,}/g, '\n').trim();
        return value ? (tag === 'ol' ? (index + 1) + '. ' : '- ') + value.replace(/\n/g, '\n   ') : '';
      }).filter(Boolean);
      return items.length ? '\n\n' + items.join('\n') + '\n\n' : '';
    }
    if (tag === 'table') {
      const direct = [...node.children].flatMap(child => ['thead', 'tbody', 'tfoot'].includes(child.localName) ? [...child.children] : [child])
        .filter(row => row.localName === 'tr').map(row => [...row.children].filter(cell => ['td', 'th'].includes(cell.localName)));
      if (!direct.length) return '';
      // 剪藏网页常用表格排版：单列或嵌套表格时，按普通段落输出单元格内容。
      if (direct.every(row => row.length <= 1) || node.getElementsByTagName('table').length)
        return '\n\n' + direct.flat().map(cell => walk(cell, false)).join('\n\n') + '\n\n';
      const rows = direct.map(row => row.map(cell => flat(walk(cell, false)).replace(/<<cm-image:\d+>>/g, '') || ' '));
      const width = Math.max(...rows.map(row => row.length));
      const line = row => '| ' + Array.from({ length: width }, (_, index) => row[index] ?? ' ').join(' | ') + ' |';
      return '\n\n' + [line(rows[0]), '|' + ' --- |'.repeat(width), ...rows.slice(1).map(line)].join('\n') + '\n\n';
    }
    let value = inner();
    if (['strong', 'b'].includes(tag) || (!bold && strong)) value = bold ? value : wrap(value, '**');
    else if (['em', 'i'].includes(tag)) value = wrap(value, '*');
    else if (['del', 's', 'strike'].includes(tag) || /line-through/.test(style)) value = wrap(value, '~~');
    return blocks.has(tag) || tag === 'li' ? '\n\n' + value + '\n\n' : value;
  }
  return { markdown: tidy(walk(root, false)), images: slots.images };
}
