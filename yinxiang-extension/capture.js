// inspectPage 注入到印象笔记网页（ISOLATED world）运行，必须自包含。
// 印象笔记的笔记列表通过官方 NoteStore 接口读取（见 platform.js），这里只识别当前打开的笔记，供手动归档使用。
export function inspectPage() {
  const guid = /(?:[#&?]n=|\/nl\/\d+\/|\/notes?\/)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(location.href)?.[1];
  if (!guid) return { links: [] };
  const title = (document.querySelector('[id*="NOTE_TITLE"], .focus-NotesView-Note-noteTitle, h1')?.textContent || document.title)
    .replace(/\s+/g, ' ').trim().replace(/\s*[-|]\s*印象笔记.*$/, '');
  return { links: [], detail: { id: 'yx-' + guid.toLowerCase(), guid: guid.toLowerCase(), title: title.slice(0, 180) || '印象笔记',
    source: '', author: '', text: '', video: false, images: [], tags: ['印象笔记/笔记'] } };
}
