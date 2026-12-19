// 各平台共用：在后台标签页打开文章，读取正文排版和图片。桌面工具启动时复制到各扩展目录。
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const maxAttempts = 3;

// 打不开时本次不归档，下次同步重试；连续 3 次打不开则只保存链接。
// stopOnVerify：平台要求验证或登录时停止本次同步，不计入次数，避免反复请求。
export function articleReader({ site, pause = 0, stopOnVerify = false, reader = readArticle, world = 'ISOLATED', normalize = article => article }) {
  return async note => {
    let article = null, keep = false;
    const tab = await chrome.tabs.create({ url: note.source, active: false });
    try {
      for (let attempt = 0; attempt < 60; attempt++) {
        await delay(500);
        const current = await chrome.tabs.get(tab.id).catch(() => null);
        if (!current) break;
        if (current.status !== 'complete') continue;
        try {
          const [answer] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world, func: reader });
          article = answer?.result ?? null;
        } catch { article = null; /* error pages cannot be scripted */ }
        if (article?.article || article?.retry || (article && attempt >= 16)) break;
      }
      // 遇到验证页时保留标签页并切到前台，用户可以直接在里面完成验证。
      keep = Boolean(article?.retry && stopOnVerify);
      if (keep) await chrome.tabs.update(tab.id, { active: true }).catch(() => { keep = false; });
    } finally {
      if (!keep) await chrome.tabs.remove(tab.id).catch(() => {});
    }
    if (pause) await delay(pause + Math.random() * pause);
    const key = 'open-failures:' + note.id;
    // 知乎、CSDN、贴吧、头条、语雀的页面没读到正文，可能是拦截页或已删除，按打不开处理。
    if (article && !article.retry && !article.unread) {
      await chrome.storage.local.remove(key);
      if (!article.article || !article.markdown) return note;
      return { ...note, ...normalize({ title: article.title || note.title, author: article.author || note.author }, note),
        markdown: article.markdown + (article.locked ? '\n\n> 原文有未解锁的内容，这里只保存了可见部分。' : ''), images: article.images };
    }
    if (article?.retry && stopOnVerify) {
      const error = new Error(site + (article.reason ? '出现' + article.reason : '要求登录或安全验证') + '，已停止本次同步。' +
        (keep ? '已打开验证页面，请在里面完成验证或登录后再点同步。' : '请在当前浏览器打开' + site + '完成后再同步。'));
      error.stop = true;
      throw error;
    }
    const failures = ((await chrome.storage.local.get(key))[key] ?? 0) + 1;
    if (failures >= maxAttempts) {
      await chrome.storage.local.remove(key);
      return { ...note, text: (note.text ? note.text + '\n\n' : '') + '文章连续 ' + failures + ' 次未能打开，仅保存链接。' };
    }
    await chrome.storage.local.set({ [key]: failures });
    throw new Error((article?.retry ? site + '要求验证，请在当前浏览器打开这篇文章完成验证' : '文章打不开，可能是网络原因') +
      '（第 ' + failures + ' 次）。下次同步会重试。');
  };
}

// readArticle 注入到文章页（ISOLATED world）运行，必须自包含。把正文转成 Markdown，
// 图片在正文中以 <<cm-image:N>> 占位，N 为 images 数组下标，最多 30 张；超出的图片保留原图链接。
export function readArticle() {
  const text = node => (node?.innerText || node?.textContent || '').trim();
  const meta = name => document.querySelector('meta[property="' + name + '"], meta[name="' + name + '"]')?.content?.trim() || '';
  const wechat = location.hostname === 'mp.weixin.qq.com';
  if (wechat && (document.getElementById('js_verify') || /环境异常|完成验证/.test(text(document.body).slice(0, 300))))
    return { retry: true };
  const zhihu = /(^|\.)zhihu\.com$/.test(location.hostname), csdn = /(^|\.)csdn\.net$/.test(location.hostname);
  if (zhihu && /^\/signin/.test(location.pathname)) return { retry: true, reason: '登录页面（这个浏览器里还没登录知乎）' };
  if (zhihu && (/^\/account\/unhuman/.test(location.pathname) || /网络环境存在异常|"code":403\d\d/.test(text(document.body).slice(0, 400))))
    return { retry: true, reason: '安全验证页面（访问太频繁）' };
  if (csdn && (location.hostname === 'passport.csdn.net' || /安全验证|访问过于频繁/.test(text(document.body).slice(0, 200))))
    return { retry: true };
  const toutiao = /(^|\.)toutiao\.com$/.test(location.hostname), yuque = /(^|\.)yuque\.com$/.test(location.hostname);
  if (toutiao && (/^\/(?:auth|login)/.test(location.pathname) || document.querySelector('#captcha_container, .captcha_verify_container')))
    return { retry: true };
  if (yuque && /^\/login/.test(location.pathname)) return { retry: true };
  let root = wechat ? document.getElementById('js_content') : null;
  if (zhihu) {
    const answer = /\/answer\/(\d+)/.exec(location.pathname)?.[1];
    const holder = answer ? document.querySelector('.AnswerItem[name="' + answer + '"]') : document.querySelector('.Post-Main, .Post-content, .PinItem');
    root = holder?.querySelector('.Post-RichTextContainer .RichText, .RichContent-inner .RichText, .RichText.ztext, .RichText') ?? null;
  }
  if (csdn) root = document.getElementById('content_views');
  if (toutiao) root = document.querySelector('.article-content article, .weitoutiao-html, .wtt-content, .article-content');
  if (yuque) root = document.querySelector('.ne-viewer-body, .lake-content, .yuque-doc-content, .lake-engine-view');
  const exact = Boolean(root) && !wechat;
  if (!root && !zhihu && !yuque) {
    const candidates = [...document.querySelectorAll('article, [itemprop="articleBody"], .rich_media_content, ' +
      '.article-content, .post-content, .entry-content, .markdown-body, #article_content, .Post-RichText')];
    root = candidates.sort((a, b) => text(b).length - text(a).length)[0] ?? null;
  }
  if (!root || (exact ? !text(root) && !root.querySelector('img') : text(root).length < 80)) return { article: false, unread: zhihu || yuque ||
    (csdn && /\/article\/details\//.test(location.pathname)) || (toutiao && /^\/(?:article|w|group)\//.test(location.pathname)) };

  const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'IFRAME', 'SVG', 'BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'FORM',
    'TEMPLATE', 'CANVAS', 'VIDEO', 'AUDIO', 'OBJECT', 'EMBED', 'MPVOICE', 'MPPROFILE', 'MP-COMMON-PROFILE']);
  const blocks = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'FIGURE', 'FIGCAPTION', 'DETAILS',
    'SUMMARY', 'DL', 'DT', 'DD', 'ASIDE', 'MAIN', 'CENTER']);
  const images = [], slots = new Map();
  const escape = value => value.replace(/([\\`*_\[\]<>#|~])/g, '\\$1');
  const href = value => {
    try {
      let url = new URL(value, location.href);
      if (url.hostname === 'link.zhihu.com' && url.searchParams.get('target')) url = new URL(url.searchParams.get('target'));
      return ['https:', 'http:'].includes(url.protocol) ? url.href : '';
    } catch { return ''; }
  };
  const target = value => value.replace(/[()\s<>]/g, character => encodeURIComponent(character));
  const imageUrl = image => {
    const url = href(image.getAttribute('data-src') || image.getAttribute('data-original') || image.getAttribute('data-actualsrc') || image.currentSrc || image.getAttribute('src'));
    return url && !/wx_fmt=svg|\.svg(?:[?#]|$)/i.test(url) ? url : '';
  };
  const wrap = (value, mark) => {
    const core = value.trim();
    if (!core || core.includes('<<cm-image:') || core.includes('\n')) return value;
    const start = value.indexOf(core);
    return value.slice(0, start) + mark + core + mark + value.slice(start + core.length);
  };
  const flat = value => value.replace(/\s*\n\s*/g, ' ').trim();

  function walk(node, bold) {
    if (node.nodeType === Node.TEXT_NODE) return escape(node.nodeValue.replace(/[\s ]+/g, ' '));
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const tag = node.tagName.toUpperCase();
    if (skip.has(tag)) return '';
    if (node.classList.contains('ztext-math') && node.dataset.tex) return '$' + node.dataset.tex.trim() + '$';
    if (node.matches('.katex--inline, .katex--display, .katex-display, .katex')) {
      const tex = node.querySelector('annotation[encoding="application/x-tex"]')?.textContent.replace(/\s*\n\s*/g, ' ').trim();
      if (tex) return node.matches('.katex--display, .katex-display') ? '\n\n$$' + tex + '$$\n\n' : '$' + tex + '$';
    }
    // 语雀的代码块由 CodeMirror 渲染，每行是一个 .cm-line。
    if (node.matches('.ne-codeblock, .lake-codeblock-content') && node.querySelector('.cm-line')) {
      const value = [...node.querySelectorAll('.cm-line')].map(line => line.textContent.replace(/\u00a0/g, ' ')).join('\n').replace(/^```/gm, ' ```');
      const language = node.getAttribute('data-language') || node.closest('[data-language]')?.getAttribute('data-language') || '';
      return '\n\n```' + language.replace(/[^a-z0-9+#]/gi, '').toLowerCase() + '\n' + value + '\n```\n\n';
    }
    const style = getComputedStyle(node);
    if (style.display === 'none') return '';
    const strong = bold || Number(style.fontWeight) >= 600;
    const inner = () => [...node.childNodes].map(child => walk(child, strong)).join('');
    if (tag === 'BR') return '\n';
    if (tag === 'HR') return '\n\n---\n\n';
    if (tag === 'IMG') {
      const url = imageUrl(node);
      const width = Number(node.getAttribute('data-w') || node.getAttribute('width') || node.naturalWidth || 0);
      if (!url || (width && width < 40)) return '';
      if (!slots.has(url) && images.length < 30) { slots.set(url, images.length); images.push(url); }
      return '\n\n' + (slots.has(url) ? '<<cm-image:' + slots.get(url) + '>>' : '![](' + target(url) + ')') + '\n\n';
    }
    const heading = /^H([1-6])$/.exec(tag);
    if (heading) {
      const value = flat([...node.childNodes].map(child => walk(child, true)).join(''));
      return value ? '\n\n' + '#'.repeat(Number(heading[1])) + ' ' + value + '\n\n' : '';
    }
    if (tag === 'PRE') {
      // 一个 pre 里可能每行一个 code（公众号），也可能夹着行号和复制按钮（CSDN），只取 code 的文字。
      const codes = [...node.querySelectorAll('code')];
      const value = (codes.length ? codes.map(code => (code.innerText || code.textContent).replace(/\n$/, '')).join('\n') : node.textContent)
        .replace(/\u00a0/g, ' ').replace(/^```/gm, ' ```').replace(/\n+$/, '');
      const language = /(?:language|lang)-([a-z0-9+#]+)/i.exec((codes[0]?.className ?? '') + ' ' + node.className)?.[1] ?? '';
      return '\n\n```' + language + '\n' + value + '\n```\n\n';
    }
    if (tag === 'CODE') return node.textContent.trim() ? '`' + node.textContent.replace(/`/g, "'").trim() + '`' : '';
    if (tag === 'A') {
      const value = inner();
      const url = href(node.getAttribute('href'));
      if (!url || value.includes('<<cm-image:') || !flat(value)) return value;
      return '[' + flat(value) + '](' + target(url) + ')';
    }
    if (tag === 'BLOCKQUOTE') {
      const value = inner().replace(/\n{3,}/g, '\n\n').trim();
      return value ? '\n\n' + value.split('\n').map(line => '> ' + line.trim()).join('\n') + '\n\n' : '';
    }
    if (tag === 'UL' || tag === 'OL') {
      const items = [...node.children].filter(item => item.tagName === 'LI').map((item, index) => {
        const value = [...item.childNodes].map(child => walk(child, strong)).join('').replace(/\n{2,}/g, '\n').trim();
        return value ? (tag === 'OL' ? (index + 1) + '. ' : '- ') + value.replace(/\n/g, '\n   ') : '';
      }).filter(Boolean);
      return items.length ? '\n\n' + items.join('\n') + '\n\n' : '';
    }
    if (tag === 'TABLE') {
      const rows = [...node.querySelectorAll('tr')].map(row =>
        [...row.children].map(cell => flat(walk(cell, false)).replace(/<<cm-image:\d+>>/g, '') || ' '));
      if (!rows.length) return '';
      const width = Math.max(...rows.map(row => row.length));
      const line = row => '| ' + Array.from({ length: width }, (_, index) => row[index] ?? ' ').join(' | ') + ' |';
      return '\n\n' + [line(rows[0]), '|' + ' --- |'.repeat(width), ...rows.slice(1).map(line)].join('\n') + '\n\n';
    }
    let value = inner();
    if (['STRONG', 'B'].includes(tag) || (!bold && strong && tag === 'SPAN')) value = bold ? value : wrap(value, '**');
    else if (['EM', 'I'].includes(tag)) value = wrap(value, '*');
    else if (['DEL', 'S', 'STRIKE'].includes(tag)) value = wrap(value, '~~');
    return blocks.has(tag) || /^(block|flex|grid|list-item|table)$/.test(style.display) ? '\n\n' + value + '\n\n' : value;
  }

  let fenced = false;
  const markdown = walk(root, false).split('\n').map(line => {
    const marker = /^```/.test(line);
    if (marker) fenced = !fenced;
    return fenced || marker ? line : line.trim();
  }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const locked = csdn && /解锁|关注.{0,6}后?阅读全文/.test(text(document.querySelector('.hide-article-box')));
  const title = (wechat ? text(document.getElementById('activity-name')) : '') || meta('og:title') ||
    text(document.querySelector('h1')) || document.title.trim();
  const author = (wechat ? text(document.getElementById('js_name')) : '') || meta('author');
  return { article: true, locked, title: title.slice(0, 200), author: author.slice(0, 120), markdown, images };
}
