// 在屏幕外的浏览器窗口打开登录页，截下二维码交给发起请求的机器人，
// 用户扫码确认后检测登录成功。只支持 Chromium 内核浏览器（Edge、Chrome、QQ浏览器），通过调试协议（CDP）操作。
//
// 与 bot-core.mjs 通过 state/clawbot/logins 目录交换文件：
//   <编号>.json            登录请求（机器人写）：{ id, plugin, check, method }
//   <编号>.input.json      用户的选择（机器人写）：{ choice: 'wechat' | 'app' | 'cancel' }
//   <编号>.out.<序号>.json  进展（这里写）：already / choose / qr / scanned / success / end
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// 每个平台的登录页和登录方式。steps 每次都点（切换到微信登录等），reveal 只在还没看到二维码时依次点（打开登录框）。
// 文字规则匹配元素的完整文字，attr 规则匹配图标的 class / src / alt / title。
const wechat = (...steps) => ({ key: 'wechat', app: '微信', steps });
const app = (name, ...reveal) => ({ key: 'app', app: name, reveal });
export const LOGINS = {
  // signedIn：没有可靠登录 Cookie 的平台，打开登录页后用这段脚本判断是否已登录。
  xhs: { name: '小红书', url: 'https://www.xiaohongshu.com/explore',
    // 只认指向个人主页的入口，推荐流里也可能出现单独的「我」。记录跳转后真正登录的站点。
    signedIn: `(() => {
      if (!['https://www.xiaohongshu.com', 'https://www.rednote.com'].includes(location.origin)) return null;
      const visible = e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden';
      const matches = (e, pattern) => visible(e) && pattern.test((e.innerText || '').trim());
      if ([...document.querySelectorAll('button, a, [role="button"], .login-btn')].some(e => matches(e, /^(登录|Log in)$/i))) return false;
      const own = [...document.querySelectorAll('a[href*="/user/profile/"]')].some(e =>
        e.origin === location.origin && /^[/]user[/]profile[/][a-f0-9]{24}[/]?$/i.test(e.pathname) && matches(e, /^(我|我的|Me|Profile)$/i));
      return own ? location.origin : null;
    })()`,
    methods: [app('小红书', { text: '^(登录|Log in)$' }, { text: '^(Use phone or QR code|使用手机号或扫码登录|手机号或二维码登录)$' }, { text: '^(QR code|二维码|二维码登录|扫码登录)$' })] },
  douyin: { name: '抖音', url: 'https://www.douyin.com/', cookies: { domain: 'douyin.com', names: ['sessionid_ss', 'sessionid'] },
    methods: [app('抖音', { text: '^登录$' }, { text: '^扫码登录$' })] },
  bilibili: { name: '哔哩哔哩', url: 'https://passport.bilibili.com/login', cookies: { domain: 'bilibili.com', names: ['SESSDATA'] },
    methods: [wechat({ text: '^(微信登录|微信|WeChat)$' }), app('哔哩哔哩')] },
  wechat: { name: '微信文件传输助手', url: 'https://filehelper.weixin.qq.com/', methods: [wechat()] },
  zhihu: { name: '知乎', url: 'https://www.zhihu.com/signin', cookies: { domain: 'zhihu.com', names: ['z_c0'] },
    methods: [app('知乎')] },
  // CSDN 的「微信登录」是页面上的微信小程序码，不跳转到微信的授权页。
  csdn: { name: 'CSDN', url: 'https://passport.csdn.net/login', cookies: { domain: 'csdn.net', names: ['UserName'] }, wechatOnPage: true,
    methods: [wechat({ text: '^微信登录$' }), { ...app('CSDN', { text: '^APP登录$' }), switch: true }] },
  tieba: { name: '百度贴吧', url: 'https://passport.baidu.com/v2/?login&u=https%3A%2F%2Ftieba.baidu.com%2F', cookies: { domain: 'baidu.com', names: ['BDUSS'] },
    methods: [app('百度')] },
  toutiao: { name: '今日头条', url: 'https://www.toutiao.com/', cookies: { domain: 'toutiao.com', names: ['sessionid'] },
    methods: [app('今日头条', { text: '^(立即登录|登录)$' })] },
  yuque: { name: '语雀', url: 'https://www.yuque.com/login', signedIn: `!location.pathname.startsWith('/login')`, methods: [wechat({ attr: '(^| )ant-checkbox( |$)' }, { attr: 'wechat|weixin' }, { text: '^同\\s*意$' })] },
  yinxiang: { name: '印象笔记', url: 'https://app.yinxiang.com/Login.action', signedIn: `!/Login\\.action/i.test(location.href)`, methods: [wechat({ text: '^使用微信登录$' })] },
  youdao: { name: '有道云笔记', url: 'https://note.youdao.com/signIn/index.html', signedIn: `!/signIn/i.test(location.href)`, methods: [app('有道云笔记', { attr: 'login-type-switch' })] },
  qzone: { name: 'QQ空间', cookies: { domain: 'qzone.qq.com', names: ['p_skey'] },
    url: 'https://xui.ptlogin2.qq.com/cgi-bin/xlogin?proxy_url=https%3A//qzs.qq.com/qzone/v6/portal/proxy.html&daid=5&hide_title_bar=1&low_login=0&qlogin_auto_login=1&no_verifyimg=1&link_target=blank&appid=549000912&style=22&target=self&s_url=https%3A%2F%2Fqzs.qzone.qq.com%2Fqzone%2Fv5%2Floginsucc.html%3Fpara%3Dizone&pt_qr_app=%E6%89%8B%E6%9C%BAQQ%E7%A9%BA%E9%97%B4&pt_qr_link=https%3A//z.qzone.com/download.html&self_regurl=https%3A//qzs.qq.com/qzone/v6/reg/index.html&pt_qr_help_link=https%3A//z.qzone.com/download.html&pt_no_auth=0',
    methods: [app('手机QQ', { text: '^(快捷登录|扫码登录)$' })] },
  weibo: { name: '微博', url: 'https://passport.weibo.com/sso/signin', cookies: { domain: 'weibo.com', names: ['SSOLoginState'] },
    methods: [app('微博')] }
};

// 在页面（或 iframe）里找二维码：方形的 img / canvas / svg，附近有「扫码」之类的文字或 class 带 qr。
// 同时判断二维码是否已失效（中心被「已失效 / 刷新」遮住）、是否已扫码待确认、页面是否还像登录页。
const FIND = `(() => {
  const visible = element => {
    const r = element.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) return false;
    for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    }
    return true;
  };
  const attributes = element => [element.className?.baseVal ?? element.className, element.id, element.getAttribute('src'),
    element.getAttribute('alt'), element.getAttribute('title'), element.getAttribute('aria-label')].filter(Boolean).join(' ');
  let best = null;
  for (const element of document.querySelectorAll('img, canvas, svg')) {
    if (!visible(element)) continue;
    const r = element.getBoundingClientRect();
    if (r.width < 64 || r.width > 460 || Math.abs(r.width - r.height) > 10) continue;
    if (element.closest('header, nav, [class*="avatar" i]') || getComputedStyle(element).borderRadius.startsWith('50%')) continue;
    let score = 0, near = element;
    if (/qr|erweima|scan|code/i.test(attributes(element))) score += 3;
    for (let i = 0; i < 4 && near.parentElement; i++) near = near.parentElement;
    const words = (near.innerText || '').slice(0, 400);
    if (/扫码|扫一扫|二维码|扫描|Scan|QR/i.test(words)) score += 2;
    if (element.tagName === 'CANVAS') score += 1;
    if (score < 2) continue;
    if (!best || score > best.score || (score === best.score && r.width > best.w))
      best = { score, x: r.left, y: r.top, w: r.width, h: r.height, element, words };
  }
  const body = (document.body?.innerText || '').slice(0, 5000);
  const result = {
    url: location.href,
    scanned: /扫码成功|扫描成功|已扫码|已扫描|请在手机上(确认|操作|点击)|在手机上确认|手机上完成|Scan(ned)? success|Confirm (it )?on your phone/i.test(body),
    login: /登录|Log ?in|Sign ?in|扫码/i.test(body) || Boolean(document.querySelector('input[type=password], input[type=tel]')),
    qr: null, expired: null
  };
  if (best) {
    const element = best.element;
    let signature = '';
    try { signature = element.tagName === 'IMG' ? element.currentSrc.slice(-160) : element.tagName === 'CANVAS' ? element.toDataURL().slice(-120) : String(element.innerHTML.length); }
    catch { signature = element.tagName + element.width; }
    result.qr = { x: best.x, y: best.y, w: best.w, h: best.h, signature };
    const hit = document.elementFromPoint(best.x + best.w / 2, best.y + best.h / 2);
    const cover = hit && hit !== element && !element.contains(hit) ? (hit.closest('div, a, button, p, span') || hit) : null;
    if ((cover && /失效|过期|刷新|重新获取|expired|refresh|reload/i.test(cover.innerText || '')) || /二维码已失效|二维码已过期|已过期|expired/i.test(best.words))
      result.expired = { x: best.x + best.w / 2, y: best.y + best.h / 2 };
  }
  return result;
})()`;

// 按规则找要点击的元素，返回中心坐标；frame 里找到时直接用脚本点击（跨进程 iframe 不方便算坐标）。
export function locate(rule, clickInPage) {
  return `(() => {
    const rule = ${JSON.stringify(rule)};
    const visible = element => { const r = element.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(element).visibility !== 'hidden'; };
    let candidates;
    if (rule.text) {
      const pattern = new RegExp(rule.text, 'i');
      candidates = [...document.querySelectorAll('button, a, div, span, p, li, label')]
        .filter(element => visible(element) && pattern.test((element.innerText || '').trim()));
    } else {
      const pattern = new RegExp(rule.attr, 'i');
      candidates = [...document.querySelectorAll('a, button, i, span, div, img, svg, li')].filter(element => {
        if (!visible(element)) return false;
        const text = [element.className?.baseVal ?? element.className, element.id, element.getAttribute('src'), element.getAttribute('alt'),
          element.getAttribute('title'), element.getAttribute('aria-label'), element.getAttribute('data-type')].filter(Boolean).join(' ');
        return pattern.test(text);
      });
    }
    candidates.sort((a, b) => a.getBoundingClientRect().width * a.getBoundingClientRect().height - b.getBoundingClientRect().width * b.getBoundingClientRect().height);
    const target = candidates[0];
    if (!target) return null;
    // 先滚到可见处再取坐标，真实鼠标点击要落在视口内。
    const box = target.getBoundingClientRect();
    if (box.top < 0 || box.bottom > innerHeight || box.left < 0 || box.right > innerWidth) target.scrollIntoView({ block: 'center', inline: 'center' });
    const r = target.getBoundingClientRect();
    if (${clickInPage}) target.click();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    // 点击位置上实际是别的元素（弹窗还在淡入、被遮挡）：真实鼠标会点到后面的东西，标记出来。
    const hit = document.elementFromPoint(x, y);
    return { x, y, covered: !hit || !(target.contains(hit) || hit.contains(target)) };
  })()`;
}

const OFFSCREEN = { left: -12000, top: 0, width: 1280, height: 900, windowState: 'normal' };

// 写进机器人对话记录（state\clawbot\chat.log），方便查看浏览器的进度和出错原因。
function log(directory, text) {
  const time = new Date().toLocaleString('zh-CN', { hour12: false });
  try { fs.appendFileSync(path.join(directory, '..', 'chat.log'), time + '  [浏览器] ' + text + '\n'); } catch { /* 忽略 */ }
}

export class LoginRun {
  constructor(session, directory, request) {
    this.session = session;
    this.browser = session.browser;
    this.send = session.send;
    this.listen = session.listen;
    this.children = new Map(); // 登录页及其弹窗里的跨进程 iframe：会话编号 → 所属页面
    this.popups = new Map();   // 弹出窗口：targetId → 会话编号
    this.directory = directory;
    this.request = request;
    this.platform = LOGINS[request.plugin];
    this.sequence = 0;
    this.targets = new Set();
  }

  log(text) { log(this.directory, (this.platform?.name ?? this.request.plugin) + '：' + text); }

  out(type, data = {}) {
    if (type === 'already' || type === 'success') data = { ...data, browser: this.browser, origin: this.loginOrigin };
    this.log('→ ' + type + (data.text ? ' ' + data.text : '') + (data.app ? ' ' + data.app : ''));
    const file = path.join(this.directory, this.request.id + '.out.' + String(++this.sequence).padStart(4, '0') + '.json');
    fs.writeFileSync(file + '.tmp', JSON.stringify({ type, ...data }));
    fs.renameSync(file + '.tmp', file);
  }

  // 用户回复了取消（不删除输入文件，留给后面的 input() 读）。
  cancelled() {
    const file = path.join(this.directory, this.request.id + '.input.json');
    try { return JSON.parse(fs.readFileSync(file, 'utf8')).choice === 'cancel'; } catch { return false; }
  }

  input() {
    const file = path.join(this.directory, this.request.id + '.input.json');
    if (!fs.existsSync(file)) return null;
    try { return JSON.parse(fs.readFileSync(file, 'utf8')).choice; } catch { return null; } finally { fs.rmSync(file, { force: true }); }
  }

  async evaluate(sessionId, expression) {
    // 页面卡住（后台被冻结、还在加载）时不要每次干等 30 秒。
    const { result } = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, timeout: 8000 }, sessionId, 10000);
    return result?.value;
  }

  // 把窗口移到屏幕外：用户不会看到，而且和最小化不同，页面照常绘制，可以截图。
  async hide(targetId) {
    if (this.targets.has(targetId)) return;
    this.targets.add(targetId);
    try {
      // setWindowBounds 移动的是整个窗口。弹窗被浏览器开成普通标签时，不能把用户的页面一起移走。
      const windowFor = id => this.send('Browser.getWindowForTarget', { targetId: id }, undefined, 1500);
      const { windowId } = await windowFor(targetId);
      const { targetInfos } = await this.send('Target.getTargets');
      const others = targetInfos.filter(t => t.type === 'page' && !this.targets.has(t.targetId));
      const windows = await Promise.all(others.map(t => windowFor(t.targetId)));
      if (windows.some(other => other.windowId === windowId)) return;
      await this.send('Browser.setWindowBounds', { windowId, bounds: OFFSCREEN });
    } catch (error) { this.log("没能把登录窗口移到屏幕外：" + error.message); }
  }

  // 让页面按桌面尺寸排版并保持运行：有的浏览器（如 QQ浏览器）不按要求设置窗口大小，窄窗口下网站会换成手机布局、
  // 登录按钮收进菜单；还会冻结后台窗口里的页面。
  async prepare(sessionId) {
    await this.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false }, sessionId, 5000).catch(() => {});
    await this.send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId, 5000).catch(() => {});
    await this.send('Page.setWebLifecycleState', { state: 'active' }, sessionId, 5000).catch(() => {});
  }

  async open() {
    this.initial = new Set((await this.send('Target.getTargets')).targetInfos.map(target => target.targetId));
    this.session.loginTargets = this.targets;
    const { targetId } = await this.send('Target.createTarget', { url: 'about:blank', newWindow: true, background: true });
    this.targetId = targetId;
    await this.hide(targetId);
    this.sessionId = (await this.send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
    // 只跟踪登录页（和它的弹窗）自己的 iframe：自动附加后，子 frame 的会话通过事件告诉我们。
    this.unlisten = this.listen(message => {
      const owner = message.sessionId === this.sessionId ? this.targetId
        : [...this.popups].find(([, sessionId]) => sessionId === message.sessionId)?.[0];
      if (message.method === 'Target.attachedToTarget' && owner && message.params.targetInfo.type === 'iframe')
        this.children.set(message.params.sessionId, owner);
      if (message.method === 'Target.detachedFromTarget') this.children.delete(message.params.sessionId);
    });
    await this.autoAttach(this.sessionId);
    await this.send('Page.enable', {}, this.sessionId).catch(() => {});
    // 有的浏览器（如 QQ浏览器）会冻结后台窗口里的页面：声明页面处于活动、有焦点状态，让它照常运行。
    await this.prepare(this.sessionId);
    this.log('登录窗口已打开');
  }

  autoAttach(sessionId) {
    return this.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, sessionId).catch(() => {});
  }

  async navigate(url) {
    // 网络慢时 Page.navigate 会超时，但页面多半还在加载，继续往下找二维码。
    await this.send('Page.navigate', { url }, this.sessionId).catch(() => {});
    await delay(1500);
    for (let waited = 0; waited < 8000; waited += 500) {
      if (await this.evaluate(this.sessionId, 'document.readyState').catch(() => '') === 'complete') break;
      await delay(500);
    }
  }

  async close() {
    this.unlisten?.();
    try {
      if (!this.targetId) return;
      for (const target of await this.related().catch(() => [])) await this.send('Target.closeTarget', { targetId: target.targetId }).catch(() => {});
      await this.send('Target.closeTarget', { targetId: this.targetId }).catch(() => {});
    } finally {
      if (this.session.loginTargets === this.targets) delete this.session.loginTargets;
    }
  }

  // 没有 opener 的弹窗只匹配微信授权地址，文件传输助手和公众号文章也在 weixin.qq.com 下。
  async related() {
    if (!this.targetId) return [];
    const { targetInfos } = await this.send('Target.getTargets');
    return targetInfos.filter(target => target.type === 'page' && target.targetId !== this.targetId &&
      (target.openerId === this.targetId || (!target.openerId && !this.initial.has(target.targetId) &&
        /^https:\/\/open\.weixin\.qq\.com\/connect\/(?:qrconnect|oauth2\/authorize)(?:[/?#]|$)/i.test(target.url))));
  }

  // 依次在：弹出窗口、主页面、它们的 iframe 中找二维码。返回找到它的会话，以及截图用的页面会话和偏移。
  // prefer 为 'wechat' 时只要微信授权页（weixin.qq.com）上的二维码，为 'app' 时跳过微信授权页的，避免把平台自己的二维码当成微信的。
  async find(prefer) {
    const places = [];
    for (const popup of await this.related()) {
      await this.hide(popup.targetId);
      if (!this.popups.has(popup.targetId)) {
        const { sessionId } = await this.send('Target.attachToTarget', { targetId: popup.targetId, flatten: true });
        this.popups.set(popup.targetId, sessionId);
        await this.autoAttach(sessionId);
        await this.prepare(sessionId);
      }
      places.push({ sessionId: this.popups.get(popup.targetId), page: this.popups.get(popup.targetId) });
    }
    places.push({ sessionId: this.sessionId, page: this.sessionId });
    for (const [sessionId, owner] of this.children)
      places.push({ sessionId, page: owner === this.targetId ? this.sessionId : this.popups.get(owner), frame: true });
    // 后台窗口不刷新画面，二维码（图片解码、canvas 绘制、懒加载）可能一直不出来；截 1 像素强制渲染一帧。
    for (const page of new Set(places.filter(place => !place.frame && place.page).map(place => place.page)))
      await this.send('Page.captureScreenshot', { format: 'jpeg', quality: 1, clip: { x: 0, y: 0, width: 1, height: 1, scale: 1 } }, page).catch(() => {});
    let first = null;
    for (const place of places) {
      if (!place.page) continue;
      try {
        const found = await this.evaluate(place.sessionId, FIND);
        if (!found) continue;
        if (!place.frame) first ??= { ...found, place };
        if (!found.qr) continue;
        const onWeixin = /^https:\/\/[\w.-]*weixin\.qq\.com\//.test(found.url);
        if ((prefer === 'wechat' && !onWeixin && !this.platform.wechatOnPage) || (prefer === 'app' && onWeixin && this.request.plugin !== 'wechat')) {
          first = { ...found, qr: null, place };
          continue;
        }
        if (place.frame) {
          // iframe 里的坐标要加上 iframe 在页面中的位置，才能在页面上截图。
          const offset = await this.evaluate(place.page, `(() => {
            const url = ${JSON.stringify(found.url)};
            const frame = [...document.querySelectorAll('iframe')].find(item => item.src && url.split('#')[0].startsWith(item.src.split('#')[0].slice(0, 50)));
            if (!frame) return null;
            const r = frame.getBoundingClientRect();
            return { x: r.left + frame.clientLeft, y: r.top + frame.clientTop };
          })()`);
          if (!offset) continue;
          found.offset = offset;
        }
        return { ...found, place };
      } catch { /* 页面正在跳转，下次再试 */ }
    }
    return first ?? { qr: null, scanned: false, login: false };
  }

  // 页面状态指纹：地址、弹窗数和页面文字长度。点击后没变化说明点击没生效（页面还没绑定事件等），改用脚本再点一次。
  async fingerprint() {
    const page = await this.evaluate(this.sessionId, 'location.href + "|" + (document.body?.innerText.length ?? 0) + "|" + document.getElementsByTagName("*").length').catch(() => '');
    return page + '|' + (await this.related().catch(() => [])).length;
  }

  async click(rule) {
    const point = await this.evaluate(this.sessionId, locate(rule, false)).catch(() => null);
    const key = JSON.stringify(rule);
    if (point?.covered) {
      // 被遮挡：先等一等（弹窗动画），一直被挡住 6 秒以上就改用脚本点击。
      this.covered ??= new Map();
      if (!this.covered.has(key)) this.covered.set(key, Date.now());
      if (Date.now() - this.covered.get(key) < 6000) return false;
      this.covered.delete(key);
      await this.evaluate(this.sessionId, locate(rule, true)).catch(() => null);
      return true;
    }
    if (point) {
      const before = await this.fingerprint();
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
        await this.send('Input.dispatchMouseEvent', { type, x: point.x, y: point.y, button: 'left', clickCount: 1 }, this.sessionId);
      await delay(1500);
      // 页面 3 秒内完全没变化、要点的元素也还在原处，才用脚本补点一次（页面反应慢时补点会把刚打开的登录框又关掉）。
      if (await this.fingerprint() === before && await delay(1500).then(() => this.fingerprint()) === before) {
        const again = await this.evaluate(this.sessionId, locate(rule, false)).catch(() => null);
        if (again && Math.abs(again.x - point.x) < 2 && Math.abs(again.y - point.y) < 2) await this.evaluate(this.sessionId, locate(rule, true)).catch(() => null);
      }
      return true;
    }
    for (const frame of await this.frames()) {
      if (await this.evaluate(frame, locate(rule, true)).catch(() => null)) return true;
    }
    return false;
  }

  async frames() {
    return [...this.children.keys()];
  }

  async capture(found, name) {
    const pad = 18, { qr } = found;
    const offset = found.offset ?? { x: 0, y: 0 };
    const sessionId = found.place.page;
    const clip = { x: Math.max(0, qr.x + offset.x - pad), y: Math.max(0, qr.y + offset.y - pad), width: qr.w + pad * 2, height: qr.h + pad * 2, scale: 2 };
    const { data } = await this.send('Page.captureScreenshot', { format: 'png', clip }, sessionId);
    const file = path.join(this.directory, this.request.id + '-' + name + '.png');
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    return file;
  }

  // 整个登录页截图：找不到二维码时发给用户看看是什么情况。
  async snapshot() {
    try {
      const { data } = await this.send('Page.captureScreenshot', { format: 'png' }, this.sessionId);
      const file = path.join(this.directory, this.request.id + '-page.png');
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
      return file;
    } catch { return null; }
  }

  async hasCookie() {
    const rule = this.platform.cookies;
    if (!rule) return null;
    const { cookies } = await this.send('Storage.getCookies', {});
    return cookies.some(cookie => rule.names.includes(cookie.name) && cookie.value &&
      (cookie.domain.replace(/^\./, '') === rule.domain || cookie.domain.endsWith('.' + rule.domain)));
  }

  // 点击后等页面稳定：地址连续两次不变且加载完成（最多约 8 秒），避免在跳转途中读到旧页面的二维码。
  async settle() {
    let last = '';
    for (let attempt = 0; attempt < 12; attempt++) {
      await delay(500);
      const state = await this.evaluate(this.sessionId, 'location.href + " " + document.readyState').catch(() => '');
      if (state && state === last && state.endsWith(' complete')) return;
      last = state;
    }
  }

  // 打开登录页，按顺序点开登录框，直到出现二维码。每次从「还没点到的第一步」往后找能点的（有的步骤可能已经是默认状态）；
  // 点过的不再点，免得把刚打开的登录框又关掉。点击没生效（页面还没准备好）就重新打开页面再来一轮。
  // method.switch：页面默认显示的是别的二维码（如 CSDN 默认是微信小程序码），要点完切换步骤才算。总共最多约 90 秒。
  async reveal(method) {
    const rules = [...(method.steps ?? []), ...(method.reveal ?? [])];
    const budget = Date.now() + 90000;
    for (let round = 0; round < 2 && Date.now() < budget; round++) {
      this.log('打开登录页找' + (method.app ?? '') + '二维码' + (round ? '（第 2 轮）' : '') + '：' + this.platform.url);
      await this.navigate(this.platform.url);
      await this.settle();
      if (await this.click({ text: '^(Accept all cookies|Accept all|全部接受|接受全部 ?Cookie|同意并继续)$' })) await this.settle();
      let index = 0, deadline = Date.now() + (rules.length ? 15000 : 25000), since = Date.now(), retried = false;
      while (Date.now() < Math.min(deadline, budget)) {
        if (this.cancelled()) throw new Error('cancelled');
        const found = await this.find(method.key);
        if (found.qr && (!method.switch || index >= rules.length)) return found;
        let hit = -1;
        for (let i = index; i < rules.length && hit < 0; i++) if (await this.click(rules[i])) hit = i;
        if (hit >= 0) this.log('点击 ' + (rules[hit].text ?? rules[hit].attr));
        if (hit >= 0) {
          index = hit + 1;
          since = Date.now();
          retried = false;
          await this.settle();
          deadline = Date.now() + (index < rules.length ? 15000 : 25000); // 最后一步后多给二维码一些加载时间
        } else if (index > 0 && index < rules.length && !retried && Date.now() - since > 5000) {
          // 点了一步、下一步却一直不出现：上一下多半点在了动画途中，用脚本再点一次。
          retried = true;
          await this.evaluate(this.sessionId, locate(rules[index - 1], true)).catch(() => null);
          await this.settle();
        } else await delay(2000);
      }
    }
    return this.find(method.key);
  }

  // 平台的 signedIn 脚本可以返回 null 表示还看不出来：最多等 12 秒，仍看不出来就当作未登录。
  async signedIn() {
    if (!this.platform.signedIn) return null;
    for (let waited = 0; waited < 12000; waited += 1500) {
      const value = await this.evaluate(this.sessionId, this.platform.signedIn).catch(() => null);
      if (this.request.plugin === 'xhs' && typeof value === 'string') {
        this.loginOrigin = value;
        this.log('已确认个人主页入口（' + this.browser + '，' + value + '）');
        return true;
      }
      if (value === true || value === false) return value;
      await delay(1500);
    }
    return false;
  }

  async alreadyLoggedIn() {
    const cookie = await this.hasCookie();
    if (cookie !== null) return cookie;
    if (this.platform.signedIn) {
      await this.navigate(this.platform.url);
      await this.settle();
      const signed = await this.signedIn();
      this.log(signed ? '页面显示已登录' : '页面显示未登录');
      return signed;
    }
    // 没有可靠 Cookie 名的平台：按第一种方法点开登录框，等不到登录二维码就当作已登录
    // （已登录的页面上也常有「登录」字样，不能据此判断）。
    const found = await this.reveal(this.platform.methods.find(method => method.key === 'app') ?? this.platform.methods[0]);
    return !found.qr;
  }

  async waitChoice() {
    const deadline = Date.now() + 3 * 60 * 1000;
    while (Date.now() < deadline) {
      const choice = this.input();
      if (choice) return choice;
      await delay(1000);
    }
    return 'timeout';
  }

  async run() {
    const { platform, request } = this;
    if (!platform) return this.out('end', { text: '这个平台还不支持通过机器人登录。' });
    this.log('开始处理登录请求');
    // 打开页面和检查登录状态可能耗时较长。立即通知机器人，避免触发 150 秒接手超时。
    this.out('started', { name: platform.name });
    await this.open();
    if (await this.alreadyLoggedIn()) return this.out('already', { name: platform.name });
    let method = platform.methods.find(item => item.key === request.method);
    if (!method && platform.methods.length > 1) {
      this.out('choose', { name: platform.name, methods: platform.methods.map(item => ({ key: item.key, app: item.app })) });
      const choice = await this.waitChoice();
      if (choice === 'cancel' || choice === 'timeout') return this.out('end', { text: choice === 'cancel' ? '已取消登录。' : '太久没有选择，已取消登录。' });
      method = platform.methods.find(item => item.key === choice) ?? platform.methods[0];
    }
    method ??= platform.methods[0];
    return this.scan(method);
  }

  async scan(method) {
    const { platform } = this;
    let found = await this.reveal(method);
    this.log(found.qr ? '找到二维码（' + Math.round(found.qr.w) + 'px，' + found.url + '）' : '没找到二维码，当前页面 ' + found.url);
    if (!found.qr) {
      const page = await this.snapshot();
      return this.out('end', { text: '没在' + platform.name + '的登录页找到二维码，请在电脑上登录后再发一次链接。', image: page });
    }
    let sent = 0, signature = found.qr.signature, scanned = false, missing = 0, refreshed = 0;
    this.out('qr', { file: await this.capture(found, 'qr' + ++sent), method: method.key, app: method.app, name: platform.name });
    const deadline = Date.now() + 5 * 60 * 1000;
    while (Date.now() < deadline) {
      await delay(2000);
      if (this.input() === 'cancel') return this.out('end', { text: '已取消登录。' });
      if (await this.hasCookie()) return this.out('success', { name: platform.name });
      found = await this.find(method.key);
      if (found.scanned && !scanned) { scanned = true; this.out('scanned', { app: method.app }); }
      if (found.qr) {
        missing = 0;
        if (found.expired || found.qr.signature !== signature) {
          if (refreshed >= 3) return this.out('end', { text: '二维码已经过期好几次了，先不登录了。需要时发「登录' + platform.name + '」再来。' });
          if (found.expired) {
            await this.click({ text: '^(点击刷新|刷新|刷新二维码|重新获取|二维码已失效.*|.*点击刷新.*|Refresh|Reload)$' }) ||
              await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: found.expired.x, y: found.expired.y, button: 'left', clickCount: 1 }, this.sessionId)
                .then(() => this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: found.expired.x, y: found.expired.y, button: 'left', clickCount: 1 }, this.sessionId));
            await delay(3000);
            found = await this.find(method.key);
            if (!found.qr || found.expired) { found = await this.reveal(method); }
            if (!found.qr) continue;
          }
          refreshed++;
          signature = found.qr.signature;
          scanned = false;
          this.out('qr', { file: await this.capture(found, 'qr' + ++sent), method: method.key, app: method.app, name: platform.name, refreshed: true });
        }
        continue;
      }
      // 二维码不见了、也不在「已扫码待确认」状态：重新打开登录页核实。有登录 Cookie 规则的平台多等几次，
      // 以 Cookie 为准；规则不准时（Cookie 名变了）也能靠这一步判断出来。
      if (found.scanned) continue;
      if (++missing < (this.platform.cookies ? 5 : 2)) continue;
      missing = 0;
      if (platform.signedIn) {
        // 回到平台自己的登录页再判断（微信授权页上判断不了）。
        await this.navigate(platform.url);
        await this.settle();
        if (await this.signedIn()) return this.out('success', { name: platform.name });
      }
      const again = await this.reveal(method);
      if (await this.hasCookie() || (!platform.signedIn && !again.qr)) return this.out('success', { name: platform.name });
      if (again.qr) {
        if (refreshed >= 3) return this.out('end', { text: '二维码已经换了好几次，先不登录了。需要时发「登录' + platform.name + '」再来。' });
        refreshed++;
        signature = again.qr.signature;
        scanned = false;
        this.out('qr', { file: await this.capture(again, 'qr' + ++sent), method: method.key, app: method.app, name: platform.name, refreshed: true });
      }
    }
    return this.out('end', { text: '等了 5 分钟还没登录，先取消了。需要时发「登录' + platform.name + '」再来。' });
  }
}

// edge.mjs 定时调用：有新的登录请求且有可用的 Chromium 浏览器时开始处理，同一时间只处理一个。
export function watchLogins({ directory, session }) {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy || !fs.existsSync(directory)) return;
    const name = fs.readdirSync(directory).find(file => /^[\w-]+\.json$/.test(file) && !/\.(input|out\.\d+)\.json$/.test(file));
    if (!name) return;
    const file = path.join(directory, name);
    let request;
    try { request = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { request = null; }
    const current = session(request?.browser);
    if (current === undefined) return; // 所选浏览器还没打开，等它启动
    busy = true;
    fs.rmSync(file, { force: true });
    if (!request?.id) { busy = false; return; }
    const run = new LoginRun(current ?? {}, directory, request);
    try {
      if (!current?.send) run.out('end', { text: 'Firefox 暂不支持通过机器人登录，请在电脑上登录' + (LOGINS[request.plugin]?.name ?? '') + '后再发一次链接。' });
      else await run.run();
    } catch (error) {
      if (error.message !== 'cancelled') log(directory, (LOGINS[request.plugin]?.name ?? request.plugin) + '：出错 ' + (error.stack ?? error.message));
      run.out('end', { text: error.message === 'cancelled' ? '已取消登录。' : '登录没完成：' + error.message.split('\n')[0] });
    } finally {
      await run.close().catch(() => {});
      busy = false;
    }
  }, 1500);
  return () => clearInterval(timer);
}
