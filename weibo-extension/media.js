// 微博图片服务器会拒绝直接从扩展页发起的请求。在微博标签页读取图片，
// 只将本条笔记要保存的图片交给队列，不携带 Cookie，不改浏览器请求规则。
export async function pageImage(src) {
  if (location.origin !== 'https://weibo.com') return null;
  const url = new URL(src);
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      !/(^|\.)sinaimg\.cn$/i.test(url.hostname)) return null;
  const max = 25 * 1024 * 1024;
  // 页面中的 <img> 可能已缓存不带跨域响应头的版本，按可读请求重新取这张图。
  const response = await fetch(url, { credentials: 'omit', cache: 'no-store', referrerPolicy: 'strict-origin-when-cross-origin',
    redirect: 'error', signal: AbortSignal.timeout(45000) });
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (response.status !== 200 || !/^image\/(jpeg|png|gif|webp|avif)$/.test(type) ||
      Number(response.headers.get('content-length')) > max) {
    await response.body?.cancel();
    return null;
  }
  const blob = await response.blob();
  if (!blob.size || blob.size > max) return null;
  // Chromium 的脚本返回值要能通过 JSON 序列化。
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob.slice(0, blob.size, type));
  });
}

export async function expand(note) {
  if (!note.images.length) return note;
  const { favoritesPage } = await chrome.storage.session.get('favoritesPage');
  const tabId = favoritesPage?.id;
  if (!tabId) throw new Error('请保持微博网页打开，重新同步以读取图片。');
  const images = [];
  for (const url of note.images) {
    const [reply] = await chrome.scripting.executeScript({
      target: { tabId }, world: 'ISOLATED', func: pageImage, args: [url]
    }).catch(() => []);
    // 网页读取失败时仍让队列尝试原地址，保留原图链接。
    images.push(reply?.result || url);
  }
  return { ...note, images };
}
