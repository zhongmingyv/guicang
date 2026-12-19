// inspectPage 注入到有道云笔记网页（ISOLATED world）运行，必须自包含。使用网页版自己的文件接口，凭据为页面 Cookie。
// 动作：{type:'state'}、{type:'root'}、{type:'dir',id}、{type:'note',id}、{type:'image',url}；无动作时不读取。
// 正文转换在扩展页里完成（platform.js），这里只负责带登录状态的请求。
export async function inspectPage(action) {
  const api = 'https://note.youdao.com/yws/api/personal/';
  const cstk = /(?:^|;\s*)YNOTE_CSTK=([^;]+)/.exec(document.cookie)?.[1] ?? '';
  const form = values => new URLSearchParams({ ...values, cstk });
  const request = async (path, body) => {
    try {
      const response = await fetch(api + path + (path.includes('?') ? '&' : '?') + 'keyfrom=web&sev=j1&sec=v1&cstk=' + encodeURIComponent(cstk), {
        method: body ? 'POST' : 'GET', credentials: 'include', body, signal: AbortSignal.timeout(30000) });
      return response.ok ? response : null;
    } catch { return null; }
  };
  const json = async (path, body) => { try { return await (await request(path, body))?.json(); } catch { return null; } };

  if (action?.type === 'state') return { login: Boolean(cstk) };
  if (action?.type === 'root') {
    const data = await json('file?method=getByPath', form({ path: '/', entire: 'true', purge: 'false' }));
    return { id: data?.fileEntry?.id ?? '' };
  }
  if (action?.type === 'dir') {
    const data = await json('file/' + encodeURIComponent(action.id) +
      '?all=true&f=true&len=1000&sort=1&isReverse=false&method=listPageByParentId');
    if (!Array.isArray(data?.entries)) return null;
    return { count: Number(data.count) || data.entries.length, entries: data.entries.map(item => item.fileEntry).filter(Boolean)
      .map(file => ({ id: String(file.id ?? ''), name: String(file.name ?? ''), dir: file.dir === true })).filter(file => file.id) };
  }
  if (action?.type === 'note') {
    // 网页版的请求都带 sev=j1（支持新版 j1 编辑器）和 editorVersion；缺少时服务器把新版笔记换成「客户端版本过低」的提示。
    const outdated = /客户端版本过低|当前笔记内容暂时无法查看|\\u5ba2\\u6237\\u7aef\\u7248\\u672c\\u8fc7\\u4f4e/;
    let raw = '';
    for (const editorVersion of [String(Date.now()), 'new-json-editor']) {
      const response = await request('sync?method=download', form({ fileId: action.id, version: '-1', convert: 'true',
        editorVersion, editorType: '1' }));
      if (!response) return { error: true };
      raw = await response.text();
      if (!outdated.test(raw.slice(0, 2000))) break;
    }
    return { raw };
  }
  // 有道自己的资源地址带登录 Cookie；其中 /yws/api/ 下载接口还要 cstk 参数，和网页版一致。
  const resource = value => {
    let url;
    try { url = new URL(value, 'https://note.youdao.com/'); } catch { return null; }
    const own = /(^|\.)youdao\.com$/.test(url.hostname);
    if (own && url.pathname.startsWith('/yws/api/') && !url.searchParams.has('cstk')) {
      url.searchParams.set('cstk', cstk);
      if (!url.searchParams.has('keyfrom')) url.searchParams.set('keyfrom', 'web');
    }
    return { url: url.href, credentials: own ? 'include' : 'omit' };
  };
  const base64 = bytes => {
    let binary = '';
    for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    return btoa(binary);
  };
  if (action?.type === 'file') {
    // 附件按原样下载；返回的是网页或 JSON 错误信息时说明没拿到文件。
    try {
      const target = resource(action.url);
      if (!target) return null;
      const response = await fetch(target.url, { credentials: target.credentials, signal: AbortSignal.timeout(180000) });
      if (!response.ok) return null;
      const type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      if (/^(?:text\/html|application\/json)$/.test(type) && !/\.(?:html?|json)$/i.test(action.name ?? '')) return null;
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!bytes.length || bytes.length > 100 * 1024 * 1024) return null;
      return { data: base64(bytes) };
    } catch { return null; }
  }
  if (action?.type === 'image') {
    // 笔记图片存在有道云的资源地址下，需要登录 Cookie 才能读取；按文件头识别真实格式。
    try {
      const target = resource(action.url);
      if (!target) return null;
      const response = await fetch(target.url, { credentials: target.credentials, signal: AbortSignal.timeout(45000) });
      if (!response.ok) return null;
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!bytes.length || bytes.length > 25 * 1024 * 1024) return null;
      const head = [...bytes.slice(0, 12)];
      const type = head[0] === 0xff && head[1] === 0xd8 ? 'image/jpeg'
        : head[0] === 0x89 && head[1] === 0x50 ? 'image/png'
        : head[0] === 0x47 && head[1] === 0x49 ? 'image/gif'
        : head[0] === 0x42 && head[1] === 0x4d ? 'image/bmp'
        : head[8] === 0x57 && head[9] === 0x45 && head[10] === 0x42 && head[11] === 0x50 ? 'image/webp'
        : String.fromCharCode(...head.slice(4, 12)).startsWith('ftypavi') ? 'image/avif' : '';
      if (!type) return null;
      return { type, data: base64(bytes) };
    } catch { return null; }
  }
  return { links: [] };
}
