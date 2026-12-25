// 只采集本人收藏。文件传输助手和整库文档同步需要用户另行操作。
const favorites = new Set(['xhs', 'douyin', 'bilibili', 'zhihu', 'csdn', 'tieba', 'toutiao', 'qzone', 'weibo']);

// 启动参数未必生效，只最小化归仓为这一轮创建的空白窗口，不移动用户的其他窗口。
export async function minimizeInitialWindow(session) {
  const { contexts } = await session.command('browsingContext.getTree', { maxDepth: 0 });
  const blank = contexts.find(tab => tab.url === 'about:blank');
  if (!blank) return;
  if (session.send) {
    const { windowId, bounds } = await session.send('Browser.getWindowForTarget', { targetId: blank.context });
    if (bounds.windowState !== 'minimized')
      await session.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
  } else if (blank.clientWindow) {
    await session.command('browser.setClientWindowState', { clientWindow: blank.clientWindow, state: 'minimized' });
  }
}

export async function collectOnStartup(session, archive, report) {
  if (session.startupTasks) return;
  const tasks = session.startupTasks = new Map();
  const plugins = session.plugins.filter(plugin => favorites.has(plugin.key));
  const total = plugins.length;
  let saved = 0, completed = 0, skipped = 0, finished = 0;
  const tree = async () => (await session.command('browsingContext.getTree', { maxDepth: 0 })).contexts;
  const initial = await tree();
  const blank = initial.length === 1 && initial[0].url === 'about:blank' ? initial[0] : null;

  async function closeIfUnchanged(context, url) {
    if ((await tree()).some(tab => tab.context === context && tab.url === url))
      await session.command('browsingContext.close', { context });
  }

  async function worker() {
    while (plugins.length && !session.closing) {
      const plugin = plugins.shift();
      const task = archive.startOnce(plugin.key);
      if (!task) { skipped++; finished++; continue; }
      let context;
      const url = plugin.queue + '?browser=' + session.browser + '&startup=' + task.token;
      try {
        report('正在采集' + plugin.name + '收藏 · 已检查 ' + finished + ' / ' + total);
        context = (await session.command('browsingContext.create', { type: 'tab', background: true })).context;
        tasks.set(context, task);
        await session.command('browsingContext.navigate', { context, url, wait: 'none' });
        const result = await task.done;
        saved += result.saved;
        if (result.completed) completed++;
        else if (result.skipped) skipped++;
      } catch { /* 这个平台打不开时继续检查下一个。 */ }
      finally {
        finished++;
        task.cancel();
        tasks.delete(context);
        if (context) await closeIfUnchanged(context, url).catch(() => {});
      }
    }
  }

  // 同时至多处理两个平台。手动打开平台、机器人收件不需要等这一轮完成。
  await Promise.all([worker(), worker()]);
  if (blank && !session.opened && !session.loginTargets)
    await closeIfUnchanged(blank.context, 'about:blank').catch(() => {});
  const other = total - completed - skipped;
  report('启动采集 · 新增 ' + saved + ' 条，已检查 ' + completed + ' 个平台，跳过 ' + skipped + ' 个' +
    (other ? '，未完成 ' + other + ' 个。' : '。'));
}
