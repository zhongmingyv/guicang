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

  function finish(token, result) {
    if (pending?.token !== token || typeof token !== 'string' || typeof result !== 'string') return;
    pending = null;
    persist({ last: { time: Date.now(), result: result.slice(0, 300) } });
  }

  const timer = setInterval(async () => {
    const now = Date.now();
    try {
      if (pending && !pending.claimedAt && now - pending.started > 90000)
        finish(pending.token, '归档页未开始检查，下次到点会重试。');
      if (pending?.claimedAt && now - pending.claimedAt > 30 * 60 * 1000)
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
    status: () => ({ ...state, waiting: Boolean(pending && !pending.claimedAt),
      startedAt: pending?.claimedAt ?? null, token: pending?.token ?? null }),
    set(enabled) {
      if (typeof enabled !== 'boolean') throw new Error('自动同步设置无效。');
      if (!openTab) throw new Error('当前归档服务没有连接 Edge。');
      if (state.enabled !== enabled) persist({ enabled, nextAt: enabled ? Date.now() : null });
      return this.status();
    },
    claim(token) {
      if (!state.enabled || !pending || pending.token !== token) return false;
      pending.claimedAt ??= Date.now();
      return true;
    },
    finish,
    close: () => clearInterval(timer)
  };
}
