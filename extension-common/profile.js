// QQ空间、微博的归档来源选择和分页读取。只在这两个扩展的归档页加载。
const modes = { public: '他人公开内容', favorites: '我的收藏', mine: '我发布的' };

export function accountNumber(input, pattern, link) {
  const value = input.trim();
  const id = pattern.test(value) ? value : link.exec(value)?.[1];
  return id && pattern.test(id) ? id : '';
}

async function sourcePicker({ account, pattern, link }) {
  const { profile } = await chrome.storage.local.get('profile');
  const box = document.getElementById('options');
  box.querySelector('legend').textContent = '归档来源';
  const field = document.createElement('label');
  field.className = 'source';
  const input = document.createElement('input');
  input.type = 'text';
  input.inputMode = 'numeric';
  input.autocomplete = 'off';
  input.maxLength = 256;
  input.placeholder = '输入对方的' + account + '，或粘贴数字主页链接';
  input.value = profile?.id || '';
  input.style.cssText = 'font:inherit;font-weight:400;flex:1;min-width:0;padding:7px 10px;border:1px solid #d9d9e7;border-radius:7px';
  field.append(account, input);
  box.after(field);
  let mode = Object.hasOwn(modes, profile?.mode) ? profile.mode : 'public';
  function selection() {
    return { mode, id: accountNumber(input.value, pattern, link) };
  }
  function remember() {
    field.hidden = mode !== 'public';
    chrome.storage.local.set({ profile: selection() }).catch(() => {
      document.getElementById('status').textContent = '未能在浏览器中保存归档选项。';
    });
  }
  for (const [key, text] of Object.entries(modes)) {
    const label = document.createElement('label');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'mode';
    radio.value = key;
    radio.checked = mode === key;
    radio.addEventListener('change', () => { mode = key; remember(); });
    label.append(radio, text);
    box.append(label);
  }
  field.hidden = mode !== 'public';
  box.hidden = false;
  const sync = document.getElementById('sync');
  input.addEventListener('change', remember);
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) { remember(); sync.click(); }
  });
  new MutationObserver(() => { box.disabled = input.disabled = sync.disabled; })
    .observe(sync, { attributes: true, attributeFilter: ['disabled'] });
  // 手动扫描任意标签页会绕过选定的来源，只保留队列的重试功能。
  document.querySelector('#manual summary').textContent = '重试队列中未完成的条目';
  document.querySelector('#manual .source').hidden = true;
  document.getElementById('scan').hidden = true;
  const notice = document.createElement('p');
  notice.setAttribute('role', 'status');
  document.getElementById('status').after(notice);
  return { selection, notice };
}

export function stop(message) {
  return Object.assign(new Error(message), { stop: true });
}

async function session(site, name, { page, paused, delay, startupTab }) {
  const current = await chrome.tabs.getCurrent();
  const tabs = await chrome.tabs.query({ url: site + '/*', windowId: current?.windowId });
  const tab = startupTab || tabs[0] || await chrome.tabs.create({ url: site + '/', active: false, windowId: current?.windowId });
  for (let n = 0; n < 30 && !paused(); n++) {
    const state = await chrome.tabs.get(tab.id).catch(() => null);
    if (!state) throw stop(name + '标签页已关闭。');
    if (state.status === 'complete') {
      if (!state.url?.startsWith(site + '/')) break;
      const result = await page(tab.id, { type: 'session' }).catch(() => null);
      if (result?.error) throw stop(result.error);
      if (result?.uid) {
        if (!startupTab) await chrome.storage.session.set({ favoritesPage: { id: tab.id, url: state.url } });
        return { tabId: tab.id, login: result.uid };
      }
      if (result?.login === false) break;
    }
    await delay(500);
  }
  if (!paused()) throw stop('请在当前浏览器登录' + name + '，打开网页版主页并完成验证后再同步。');
}

// 仅接收平台图片域名，避免把网页中任意地址当成扩展下载任务。
export function imageURL(value, hosts) {
  if (typeof value !== 'string' || !value) return '';
  try {
    const url = new URL(value.startsWith('//') ? 'https:' + value : value);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port || !hosts.test(url.hostname)) return '';
    url.protocol = 'https:';
    return url.href;
  } catch { return ''; }
}

// HTML 只在未挂载的模板中解析，不执行脚本、加载远程资源或复制评论区。
export function readHTML(html, image, selector) {
  const template = document.createElement('template');
  template.innerHTML = html;
  const root = selector ? template.content.querySelector(selector) : template.content;
  if (!root) return null;
  const images = [];
  for (const node of root.querySelectorAll('script,style,template,iframe,object,noscript,form,svg')) node.remove();
  for (const node of root.querySelectorAll('img')) {
    const url = image && image(node.getAttribute('orgsrc') || node.dataset.original ||
      node.dataset.src || node.getAttribute('src'));
    if (url && !node.matches('.woo-picture-img.emoji, .face, .W_face, [type="face"]')) {
      images.push(url);
      node.replaceWith('\n\uFFFC\n');
    } else node.replaceWith(node.alt || '');
  }
  for (const node of root.querySelectorAll('br,p,div,h1,h2,h3,h4,h5,h6,blockquote,li,figcaption,tr')) node.after('\n');
  return { text: root.textContent.replace(/\u00a0/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(), images };
}

export function titleOf(value, fallback) {
  return Array.from((value || '').replace(/[\s\uFFFC]+/g, ' ').trim()).slice(0, 56).join('') || fallback;
}

export async function stableId(prefix, value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return prefix + Array.from(new Uint8Array(bytes, 0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
}

// 本机服务的图片计数上限是 25。按正文顺序拆分，给续篇独立的稳定编号。
export function parts(note) {
  const images = [...new Set(note.images.filter(Boolean))];
  const body = (note.text || '').split('\uFFFC');
  const result = [];
  let markdown = '', offset = 0;
  const flush = () => {
    const n = result.length + 1;
    result.push({ ...note, id: note.id + (n > 1 ? '-p' + n : ''),
      title: note.title + (images.length > 25 ? '（' + n + '/' + Math.ceil(images.length / 25) + '）' : ''),
      markdown: markdown.trim(), images: images.slice(offset, offset + 25) });
    offset += 25;
    markdown = '';
  };
  const escape = value => value.replace(/([\\\x60*_\[\]<>#!|~])/g, '\\$1');
  const rendered = new Set();
  function insert(url) {
    if (!url || rendered.has(url)) return;
    if (rendered.size - offset === 25) flush();
    markdown += '\n\n<<cm-image:' + (rendered.size - offset) + '>>\n\n';
    rendered.add(url);
  }
  for (let i = 0; i < body.length; i++) {
    markdown += escape(body[i]);
    if (i < body.length - 1) insert(note.images[i]);
  }
  for (const url of images) insert(url);
  flush();
  return result;
}

export async function profilePlatform(options) {
  const { name, site, account, intro, crawl } = options;
  const { selection, notice } = await sourcePicker(options);
  async function collect(context) {
    const { status, paused, delay, page } = context;
    // 启动采集只允许当前登录账号的收藏，不沿用或更改手动选择的来源和账号。
    const { mode, id } = context.startupTab ? { mode: 'favorites' } : selection();
    notice.textContent = '';
    if (mode === 'public' && !id) throw new Error('请输入有效的' + account + '或数字主页链接。');
    const entries = new Map();
    status('正在确认' + name + '登录状态…');
    const active = await session(site, name, context);
    if (!active) return { entries, complete: false };
    const { tabId, login } = active;
    const uid = mode === 'public' ? id : login;
    const warnings = new Set();
    let excluded = 0;
    const read = async (type, args = {}) => {
      if (paused()) throw stop('已暂停。');
      await delay(600);
      if (paused()) throw stop('已暂停。');
      const response = await page(tabId, { type, login, uid, ...args }).catch(() => null);
      if (!response) throw stop(name + '网页已关闭或已切换，请重新打开后再同步。');
      if (response.error) throw response.stop ? stop(response.error) : new Error(response.error);
      return response.data;
    };
    function add(note) {
      if (entries.has(note.id)) return;
      for (const part of parts(note)) entries.set(part.id, { ...part, tags: [modes[mode], ...(note.tags || [])] });
    }
    async function section(label, work) {
      if (paused()) return;
      try {
        await work(number => status('正在读取' + label + ' · 第 ' + number + ' 页 · 已找到 ' + entries.size + ' 条'));
      } catch (error) {
        if (error.stop) throw error;
        warnings.add(label + '未读完。' + error.message);
      }
    }
    try {
      await crawl({ mode, uid, read, add, section, paused, has: id => entries.has(id),
        exclude: () => excluded++, warn: message => warnings.add(message) });
    } catch (error) {
      if (!paused()) throw error;
    }
    if (excluded) notice.textContent = '已跳过 ' + excluded + ' 个受限、来源不符或无法确认公开范围的条目。';
    if (warnings.size) notice.textContent += [...warnings].join(' ');
    return { entries, complete: !warnings.size && !paused() };
  }
  return { name, site, homePath: '/', world: 'MAIN', imageReferrerPolicy: 'no-referrer', collect,
    emptyMessage: '所选来源暂时没有可归档的图文。',
    text: { intro, sync: '开始同步', 'favorites-link': '查看网站标签页' } };
}
