// 在文件传输助手页面的 MAIN world 于 document_start 运行。
// 网页版会把合并转发的聊天记录替换成「无法显示此消息」，这里先保留 webwxsync 返回的原始消息，供归档时解析其中的链接。
(() => {
  const key = '__collectionMasterWechatRaw';
  if (globalThis[key]) return;
  const store = { messages: [], ids: new Set() };
  Object.defineProperty(globalThis, key, { value: store });

  function keep(data) {
    for (const message of Array.isArray(data?.AddMsgList) ? data.AddMsgList : []) {
      if (!message || (message.ToUserName !== 'filehelper' && message.FromUserName !== 'filehelper')) continue;
      const id = String(message.MsgId ?? '');
      if (!/^\d{1,40}$/.test(id) || store.ids.has(id)) continue;
      store.ids.add(id);
      store.messages.push({
        MsgId: id, MsgType: Number(message.MsgType), AppMsgType: Number(message.AppMsgType),
        Content: String(message.Content ?? '').slice(0, 1000000), Url: String(message.Url ?? ''),
        CreateTime: Number(message.CreateTime) || 0
      });
    }
    while (store.messages.length > 3000) store.ids.delete(store.messages.shift().MsgId);
  }

  const open = XMLHttpRequest.prototype.open;
  const send = XMLHttpRequest.prototype.send;
  const marked = new WeakSet();
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    if (/\/webwxsync(?:\?|$)/.test(String(url))) marked.add(this);
    else marked.delete(this);
    return open.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    if (marked.has(this)) {
      this.addEventListener('load', () => {
        try { keep(this.responseType === 'json' ? this.response : JSON.parse(this.responseText)); }
        catch { /* the page handles malformed responses itself */ }
      }, { once: true });
    }
    return send.apply(this, args);
  };
})();
