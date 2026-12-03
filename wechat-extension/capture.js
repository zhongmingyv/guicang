// inspectPage 会注入到文件传输助手页面的 MAIN world 中运行，必须自包含。
// 每条消息带 kind（link / file / video / text），由归档页按勾选项过滤。只有一个网址的文字消息按链接处理。
// 原始消息由 hook.js 从 webwxsync 响应中保留；页面 Vuex 的 msgList 作为补充来源。

export function inspectPage() {
  const store = document.getElementById('app')?.__vue_app__?.config?.globalProperties?.$store;
  if (!store?.state) return { ready: false, login: false, links: [] };
  const login = store.state.currentChatState === 'logined';
  if (!login) return { ready: true, login: false, links: [] };
  const raw = globalThis.__collectionMasterWechatRaw?.messages ?? [];
  const list = Array.isArray(store.state.msgList) ? store.state.msgList : [];

  const link = value => {
    try {
      const url = new URL(String(value ?? '').trim());
      return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
    } catch { return ''; }
  };
  const unescape = value => String(value ?? '').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  const xml = value => {
    const source = String(value ?? '').replace(/^\s*<\?xml[^>]*\?>/, '').replace(/<br\s*\/?>/gi, '').trim();
    if (!source.startsWith('<')) return null;
    const parsed = new DOMParser().parseFromString(source, 'text/xml');
    return parsed.getElementsByTagName('parsererror').length ? null : parsed.documentElement;
  };
  const child = (node, name) => [...(node?.children ?? [])].find(element => element.tagName === name) ?? null;
  const text = (node, ...path) => {
    for (const name of path) node = child(node, name);
    return (node?.textContent ?? '').replace(/\s+/g, ' ').trim();
  };
  const html = value => {
    const content = new DOMParser().parseFromString(String(value ?? '').replace(/<br\s*\/?>/gi, '\n'), 'text/html');
    return (content.body.textContent || '').trim();
  };
  const titleFor = (title, url) => {
    const value = title.replace(/\s+/g, ' ').trim();
    if (value) return value.slice(0, 120);
    try { return new URL(url).hostname; } catch { return '微信链接'; }
  };

  const entries = new Map();
  function add(id, title, url, description, author, tags) {
    if (!url || entries.has(id)) return;
    entries.set(id, { id, kind: 'link', title: titleFor(title, url), text: description.slice(0, 5000), author: author.slice(0, 180),
      source: url, video: false, images: [], tags: ['微信/链接', ...tags] });
  }

  function addText(id, value) {
    if (!value || entries.has(id) || /^无法显示此消息/.test(value) || value.includes('/webwxgetpubliclinkimg?')) return;
    const line = value.split('\n').map(part => part.trim()).find(Boolean);
    entries.set(id, { id, kind: 'text', title: line.length > 40 ? line.slice(0, 40) + '…' : line, text: value, author: '',
      source: '', video: false, images: [], tags: ['微信/文字'] });
  }
  function addFile(id, kind, name, address, size) {
    let url;
    try { url = new URL(String(address ?? ''), location.origin); } catch { return; }
    if (!address || url.protocol !== 'https:' || entries.has(id) ||
        !(url.origin === location.origin || /^file\.[a-z0-9.-]*(?:qq|wechat)\.com$/.test(url.hostname) || /\.weixin\.qq\.com$/.test(url.hostname))) return;
    entries.set(id, { id, kind, title: name || '微信视频', text: '', author: '', source: '', video: kind === 'video', images: [],
      tags: [kind === 'video' ? '微信/视频' : '微信/文件'], file: { url: url.href, kind, name, size: Number(size) || 0 } });
  }

  // 聊天记录：recordinfo > datalist > dataitem。datatype 5 为网页链接，17 为嵌套的聊天记录。
  function records(info, messageId, counter, tags, depth) {
    if (!info || depth > 4) return;
    const datalist = child(info, 'datalist');
    for (const item of datalist ? [...datalist.children] : []) {
      if (item.tagName !== 'dataitem') continue;
      const type = item.getAttribute('datatype');
      if (type === '5') {
        const url = [text(item, 'link'), text(item, 'weburlitem', 'link'), text(item, 'weburlitem', 'clean_url'),
          text(item, 'streamweburl'), text(item, 'url')].map(link).find(Boolean);
        counter.value++;
        add(messageId + '-' + counter.value, text(item, 'datatitle') || text(item, 'weburlitem', 'title'), url,
          text(item, 'datadesc') || text(item, 'weburlitem', 'desc'), text(item, 'sourcename'), tags);
      } else if (type === '17') {
        const nested = child(item, 'recordxml');
        records(child(nested, 'recordinfo') ?? xml(nested?.textContent), messageId, counter, tags, depth + 1);
      }
    }
  }

  for (const message of raw) {
    if (message.MsgType === 1) {
      const value = html(message.Content);
      const url = /^\S+$/.test(value) ? link(value) : '';
      if (url) add(message.MsgId, '', url, '', '', ['微信/网址']);
      else addText(message.MsgId, value);
      continue;
    }
    if (message.MsgType !== 49) continue;
    const root = xml(unescape(message.Content));
    const appmsg = child(root, 'appmsg');
    if (!appmsg) continue;
    const type = Number(text(appmsg, 'type')) || message.AppMsgType;
    if (type === 5) {
      add(message.MsgId, text(appmsg, 'title'), link(text(appmsg, 'url')) || link(message.Url), text(appmsg, 'des'), '', []);
    } else if (type === 19) {
      const holder = child(appmsg, 'recorditem');
      const info = child(holder, 'recordinfo') ?? xml(holder?.textContent);
      const name = text(appmsg, 'title').replace(/[^\p{L}\p{N}_-]/gu, '').slice(0, 30);
      records(info, message.MsgId, { value: 0 }, ['微信/聊天记录', ...(name ? ['微信聊天记录/' + name] : [])], 0);
    }
  }

  // 文件和视频的下载地址由页面拼好，只能从 msgList 读取。页面加载早于扩展安装时，链接和文字也从这里读取。
  for (const message of list) {
    if (!message || message.isLocal || message.SendMsgId) continue;
    const id = /^\d{1,40}$/.test(String(message.MsgId ?? '')) ? String(message.MsgId)
      : [message.url, message.img, message.download, message.urlHightQuality]
        .map(value => /[?&]msgid=(\d{1,40})(?:&|$)/i.exec(String(value ?? ''))?.[1]).find(Boolean);
    if (!id) continue;
    if (Number(message.MsgType) === 49 && Number(message.AppMsgType) === 5) {
      const card = message.Content?.msg?.appmsg ?? {};
      add(id, html(card.title), link(card.url), html(card.des), '', []);
    } else if (Number(message.MsgType) === 1) {
      const value = html(message.Content);
      const url = /^\S+$/.test(value) ? link(value) : '';
      if (url) add(id, '', url, '', '', ['微信/网址']);
      else addText(id, value);
    } else if (Number(message.MsgType) === 49 && Number(message.AppMsgType) === 6) {
      addFile(id, 'file', String(message.file?.name ?? '').trim() || '微信文件', message.download, message.file?.size);
    } else if (Number(message.MsgType) === 43) {
      addFile(id, 'video', '', message.download || message.urlHightQuality, 0);
    }
  }
  return { ready: true, login, links: [...entries.values()] };
}

// 注入文件传输助手页面（MAIN world）分块下载文件，同源请求自动带上登录 Cookie。
export async function transferMedia(action, slot, value, limit) {
  const transfers = globalThis.__collectionMasterWechat ??= new Map();
  if (action === 'open') {
    const previous = transfers.get(slot);
    if (previous) {
      transfers.delete(slot);
      await previous.reader.cancel().catch(() => {});
    }
    let url;
    try { url = new URL(value, location.origin); } catch { return null; }
    if (url.protocol !== 'https:' || url.username || url.password ||
        !(url.origin === location.origin || /\.(?:qq|wechat)\.com$/.test(url.hostname))) return null;
    let response;
    try {
      // 视频接口要求 Range 请求头；跨域文件地址不加，以免触发预检。
      const headers = url.origin === location.origin && /\/webwxgetvideo$/.test(url.pathname) ? { Range: 'bytes=0-' } : {};
      response = await fetch(url, { credentials: 'include', headers, signal: AbortSignal.timeout(300000) });
    } catch { return null; }
    const range = /^bytes 0-(\d+)\/(\d+)$/i.exec(response.headers.get('content-range') || '');
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit ||
        (response.status === 206 && (!range || Number(range[1]) + 1 !== Number(range[2])))) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    transfers.set(slot, { reader: response.body.getReader(), size: 0, limit });
    return { type: (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase() };
  }
  const transfer = transfers.get(slot);
  if (!transfer) return null;
  if (action === 'close') {
    transfers.delete(slot);
    await transfer.reader.cancel().catch(() => {});
    return null;
  }
  let text = '', chunkSize = 0, done = false;
  while (chunkSize < 1024 * 1024) {
    const chunk = await transfer.reader.read();
    if (chunk.done) { done = true; transfers.delete(slot); break; }
    transfer.size += chunk.value.length;
    chunkSize += chunk.value.length;
    if (transfer.size > transfer.limit) {
      transfers.delete(slot);
      await transfer.reader.cancel().catch(() => {});
      return null;
    }
    for (let i = 0; i < chunk.value.length; i += 16384)
      text += String.fromCharCode(...chunk.value.subarray(i, i + 16384));
  }
  return { data: btoa(text), done };
}
