export function isQueue(tab, plugin) {
  return tab.url === plugin.queue || (tab.url.startsWith(plugin.queue + '?') && !new URL(tab.url).searchParams.has('startup'));
}

// 只在手动打开思源时检查本机服务。无需令牌，不读取文档，也不跟随重定向。
async function platformHome(plugin) {
  if (plugin.key !== 'siyuan') return plugin.home;
  try {
    const res = await fetch(new URL('api/system/version', plugin.home), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      redirect: 'manual', signal: AbortSignal.timeout(1200)
    });
    if (res.status === 401 || res.status === 403) return plugin.home;
    if (res.ok && typeof (await res.json()).data === 'string') return plugin.home;
  } catch { /* 本机思源未启动时打开官网，避免用户看到浏览器连接失败页面。 */ }
  return plugin.website;
}

function isPlatformPage(tab, plugin, home) {
  let url;
  try { url = new URL(tab.url); } catch { return false; }
  if (plugin.key === 'notion') {
    // 登录前可能跳转到 notion.com。连接管理页留给归档页中的「管理 Notion 连接」。
    return /^https:\/\/(?:www\.)?notion\.(?:so|com)$/.test(url.origin) &&
      !/^\/my-integrations(?:\/|$)/.test(url.pathname);
  }
  // 本机可能同时有其他服务运行在 127.0.0.1，必须连端口一起匹配。
  if (url.origin !== home.origin) return false;
  return plugin.key !== 'siyuan' || url.pathname.startsWith(home.pathname);
}

// 副屏可以在主屏左侧或上方，不能用负坐标判断窗口是否在屏幕外。
// 允许贴边时的不可见边框，标题栏和至少一半的窗口应当仍可用。
export function recoveryBounds({ left, top, width, height }, workAreas) {
  if (!workAreas?.length || ![left, top, width, height].every(Number.isFinite)) return;
  const visible = width > 0 && height > 0 && workAreas.some(area => {
    const overlap = Math.min(left + width, area.left + area.width) - Math.max(left, area.left);
    return top >= area.top - 8 && top + Math.min(height, area.height) / 2 <= area.top + area.height &&
      overlap >= Math.min(width, area.width) / 2;
  });
  if (visible) return;
  const area = workAreas[0];
  width = Math.min(width > 0 ? width : 1280, area.width);
  height = Math.min(height > 0 ? height : 900, area.height);
  return { left: area.left + Math.floor((area.width - width) / 2),
    top: area.top + Math.floor((area.height - height) / 2), width, height };
}

// 在加载所有扩展前先修正浏览器记住的屏幕外位置，避免启动时空白窗口在屏幕边上停留。
export async function restoreInitialWindow(session, workAreas) {
  if (!workAreas?.length) return;
  const { contexts } = await session.command('browsingContext.getTree', { maxDepth: 0 });
  const blank = contexts.find(tab => tab.url === 'about:blank');
  if (blank) await restoreWindow(session, blank.context, workAreas);
}

// 只处理用户请求的那个窗口。旧浏览器若不支持窗口管理命令，仍然可以正常激活标签页。
async function restoreWindow(session, context, workAreas) {
  if (session.send) {
    const send = (method, params) => session.send(method, params, undefined, 1500);
    const { windowId, bounds } = await send('Browser.getWindowForTarget', { targetId: context });
    if (bounds.windowState === 'maximized' || bounds.windowState === 'fullscreen') return;
    if (bounds.windowState === 'minimized')
      await send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
    const position = recoveryBounds(bounds, workAreas);
    if (position) await send('Browser.setWindowBounds', { windowId, bounds: position });
  } else {
    const { contexts } = await session.command('browsingContext.getTree', { maxDepth: 0 });
    const clientWindow = contexts.find(tab => tab.context === context)?.clientWindow;
    if (!clientWindow) return;
    const { clientWindows } = await session.command('browser.getClientWindows');
    const win = clientWindows.find(w => w.clientWindow === clientWindow);
    if (!win || win.state === 'maximized' || win.state === 'fullscreen') return;
    const position = recoveryBounds({ left: win.x, top: win.y, width: win.width, height: win.height }, workAreas);
    if (position || win.state === 'minimized')
      await session.command('browser.setClientWindowState', { clientWindow, state: 'normal',
        ...(position && { x: position.left, y: position.top, width: position.width, height: position.height }) });
  }
}

export async function showPlatform(browser, session, key, background = false, workAreas) {
  const { command, plugins } = session;
  const tree = await command('browsingContext.getTree', { maxDepth: 0 });
  const contexts = tree.contexts.filter(tab => !session.loginTargets?.has(tab.context) &&
    !session.loginTargets?.has(tab.openerId));
  let first = !session.opened ? contexts.find(tab => tab.url === 'about:blank')?.context : undefined;
  async function activate(context) {
    if (workAreas?.length) await restoreWindow(session, context, workAreas).catch(() => {});
    await command('browsingContext.activate', { context });
  }
  // Chromium 新标签默认归到最近使用的窗口。扫码期间不要把归档页开进隐藏的登录窗口。
  function createTab(background) {
    return command('browsingContext.create', { type: session.loginTargets ? 'window' : 'tab', background });
  }
  function navigate(context, url) {
    if (plugins.some(plugin => plugin.queue === url)) url += '?browser=' + browser;
    return command('browsingContext.navigate', { context, url, wait: 'none' });
  }
  if (!key) {
    let dashboard;
    for (const plugin of plugins) {
      if (contexts.some(tab => isQueue(tab, plugin))) continue;
      const context = first ?? (await createTab(true)).context;
      dashboard ??= context;
      first = undefined;
      await navigate(context, plugin.queue);
    }
    if (dashboard && !background) await activate(dashboard);
    session.opened = true;
    return;
  }

  const plugin = plugins.find(candidate => candidate.key === key);
  const queue = contexts.find(tab => isQueue(tab, plugin));
  // 机器人转来链接时在后台准备归档页，已打开就通知它领取任务，否则在后台标签页打开。
  if (background) {
    if (queue) {
      await command('script.evaluate', { target: { context: queue.context },
        expression: `window.dispatchEvent(new CustomEvent('archive-clip-due', { detail: ${JSON.stringify(browser)} }))`, awaitPromise: false }).catch(() => {});
    } else {
      const context = first ?? (await createTab(true)).context;
      await navigate(context, plugin.queue);
    }
    session.opened = true;
    return;
  }
  const home = new URL(await platformHome(plugin));
  const page = contexts.find(tab => isPlatformPage(tab, plugin, home));
  if (page) {
    await activate(page.context);
    if (!queue) {
      const tab = await command('browsingContext.create', { type: 'tab', referenceContext: page.context, background: true });
      await navigate(tab.context, plugin.queue);
    }
  } else {
    // 已有归档页时只补开平台页，保留归档进度和内存里的连接令牌。
    const dashboard = queue?.context ?? first ?? (await command('browsingContext.create', { type: 'window' })).context;
    if (!queue) await navigate(dashboard, plugin.queue);
    // Chromium 会在当前窗口创建新标签，先选中归档页所在窗口，最后统一恢复平台窗口位置。
    if (queue || session.loginTargets) await command('browsingContext.activate', { context: dashboard });
    const tab = await command('browsingContext.create', { type: 'tab', referenceContext: dashboard });
    await navigate(tab.context, home.href);
    await activate(tab.context);
  }
  session.opened = true;
  if (plugin.key === 'siyuan' && home.href === plugin.website)
    return '未连接本机思源，已打开思源官网。启动思源后，再点「思源笔记」即可。';
}
