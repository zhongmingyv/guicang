// 只保留归档页内存中的连接凭据。关闭或刷新页面后需要重新填写。
export function connection({ label, hint, placeholder, required, url, link }) {
  let field, clear;
  return {
    setup(elements, status) {
      const form = document.createElement('div');
      form.className = 'source';
      const title = document.createElement('label');
      title.htmlFor = 'note-token';
      title.textContent = label;
      field = document.createElement('input');
      field.type = 'password';
      field.id = title.htmlFor;
      field.autocomplete = 'off';
      field.spellcheck = false;
      field.placeholder = placeholder;
      field.className = 'secondary';
      field.style.flex = '1 1 260px';
      clear = document.createElement('button');
      clear.textContent = '清除';
      clear.className = 'secondary';
      clear.onclick = () => { field.value = ''; field.focus(); status('已清除本页凭据。'); };
      form.append(title, field, clear);
      elements.connection.after(form);
      const help = document.createElement('p');
      help.style.cssText = 'margin-bottom:16px;font-size:13px';
      help.textContent = hint + ' 令牌只在本页使用，关闭或刷新后清除。';
      form.after(help);
      const site = document.getElementById('site-link');
      site.href = url;
      site.textContent = link + ' ↗';
      elements['favorites-link'].hidden = true;
      elements.source.closest('label').hidden = true;
      const manual = document.getElementById('manual');
      manual.open = true;
      manual.querySelector('summary').textContent = '按需选择文档';
      elements.scan.textContent = '读取文档列表';
      elements.sync.textContent = '同步全部文档';
      status('可先读取文档列表并选择要归档的内容，已归档的文档会自动跳过。');
    },
    busy(value) { if (field) field.disabled = clear.disabled = value; },
    token() {
      const value = field?.value.trim() || '';
      if (required && !value) throw new Error('请先填写 ' + label + '。');
      if (value && !/^[\x21-\x7e]+$/.test(value)) throw new Error('令牌格式不正确，请仅粘贴令牌本身。');
      return value;
    }
  };
}

export async function request(url, options, name) {
  try {
    return await fetch(url, { credentials: 'omit', redirect: 'error', cache: 'no-store',
      referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(60000), ...options });
  } catch { throw new Error('无法连接' + name + '，请检查服务和网络后重试。'); }
}

export async function attachment(response) {
  const max = 100 * 1024 * 1024;
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > max)
    throw new Error('附件不可用或超过 100 MB。');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > max) throw new Error('附件超过 100 MB。');
    chunks.push(chunk);
  }
  return new Blob(chunks, { type: 'application/octet-stream' });
}

// 仅将各自来源明确允许的附件交给下载器，普通外部链接不发起任何请求。
export function formatNote(note, content, resolve) {
  const files = [], slots = new Map();
  function replace(original, label, href) {
    const file = resolve(href.replaceAll('&amp;', '&'), label);
    if (!file) return original;
    if (!slots.has(file.path)) {
      if (files.length >= 30) return original;
      slots.set(file.path, files.length);
      files.push(file);
    }
    return '<<cm-file:' + slots.get(file.path) + '>>';
  }
  const markdown = content.split(/(^\x60{3,}[^\n]*\n[\s\S]*?^\x60{3,}\s*$|^~{3,}[^\n]*\n[\s\S]*?^~{3,}\s*$|\x60[^\n\x60]*\x60)/gm)
    .map((part, index) => index % 2 ? part : part
      .replace(/!?\[([^\]\n]*)\]\(\s*<?([^\s<>)]+)>?(?:\s+["'][^"\n]*["'])?\s*\)/g, replace)
      .replace(/<(file|image|pdf|video|audio)\b[^>]*?\bsrc="([^"]+)"[^>]*?(?:\/>|>(.*?)<\/\1>)/gi,
        (all, type, href, title) => replace(all, title || type, href)))
    .join('');
  return { ...note, markdown, files, images: [] };
}
