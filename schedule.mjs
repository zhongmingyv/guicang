import crypto from 'node:crypto';
import fs from 'node:fs';

const period = 10 * 60 * 1000;

export function createSchedule(file, openTab) {
  let state = { enabled: false, nextAt: null, last: null };
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    state = {
      enabled: saved.enabled === true,
      nextAt: Number.isFinite(saved.nextAt) ? saved.nextAt : Date.now(),
      last: typeof saved.last?.result === 'string' && Number.isFinite(saved.last?.time) ? saved.last : null
    };
  } catch { /* no schedule has been configured */ }
  let pending, retryAt = 0;

  function persist(update) {
    const next = { ...state, ...update };
    const temporary = file + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(next));
    fs.renameSync(temporary, file);
    state = next;
  }

  function finish(token, result, stats) {
    if (pending?.token !== token || typeof token !== 'string' || typeof result !== 'string') return;
    const once = pending.once;
    pending = null;
    if (once) {
      once({ saved: Number.isSafeInteger(stats?.saved) && stats.saved > 0 ? stats.saved : 0,
        completed: stats?.completed === true, skipped: stats?.skipped === true });
      return;
    }
    persist({ last: { time: Date.now(), result: result.slice(0, 300) } });
  }

  const timer = setInterval(async () => {
    const now = Date.now();
    try {
      if (pending && !pending.claimedAt && now - pending.started > 90000)
        finish(pending.token, '归档页未开始检查，下次到点会重试。');
      if (pending?.claimedAt && now - (pending.progressAt ?? pending.claimedAt) > 30 * 60 * 1000)
        finish(pending.token, '这次检查超时，下次到点会重试。');
      if (!state.enabled || !openTab || pending || now < state.nextAt || now < retryAt) return;
      const token = crypto.randomUUID();
      pending = { token, started: now };
      try {
        // 归档页未打开时保留到点状态，稍后再看。
        if (await openTab(token) === false) { pending = null; retryAt = now + 5000; return; }
        persist({ nextAt: now + period });
      } catch (error) { persist({ nextAt: now + period }); finish(token, '未能启动定时同步。' + error.message); }
    } catch (error) {
      console.error('Archive schedule:', error.message);
    }
  }, 1000);
  timer.unref();

  return {
    // 启动检查与定时检查共用互斥和超时，但不改变定时开关，也不让别的归档页领取启动任务。
    startOnce() {
      if (pending) return null;
      const token = crypto.randomUUID();
      const done = new Promise(once => { pending = { token, started: Date.now(), once }; });
      return { token, done, cancel: () => finish(token, '启动检查已停止。') };
    },
    status: () => ({ ...state, waiting: Boolean(pending && !pending.once && !pending.claimedAt),
      startedAt: pending?.once ? null : pending?.claimedAt ?? null, token: pending?.once ? null : pending?.token ?? null }),
    set(enabled) {
      if (typeof enabled !== 'boolean') throw new Error('自动同步设置无效。');
      if (!openTab) throw new Error('当前归档服务没有连接浏览器。');
      if (state.enabled !== enabled) persist({ enabled, nextAt: enabled ? Date.now() : null });
      return this.status();
    },
    claim(token, startup = false) {
      if (!pending || pending.token !== token || pending.claimedAt || Boolean(pending.once) !== startup ||
          (!pending.once && !state.enabled)) return false;
      pending.claimedAt = Date.now();
      return true;
    },
    // 大批量收藏可能持续很久，只在长时间没有新归档进度时清理启动任务。
    progress() {
      if (pending?.once && pending.claimedAt) pending.progressAt = Date.now();
    },
    finish,
    close() {
      clearInterval(timer);
      if (pending?.once) finish(pending.token, '归档服务已退出。');
    }
  };
}
