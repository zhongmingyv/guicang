// 平台适配器。Windows 使用 Windows.Media.Ocr，macOS 可在 ocr-macos 中接入 Vision。
// 标准输入依次为 uint32LE 长度和原始图片字节，长度 0 查询语言；每次返回一行 UTF-8 JSON
// {text,language} 或 {error:'image'|'unavailable'}。识别进程无需知道笔记库路径。
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { desktop, createDesktopPlatform } from './desktop-platform.mjs';

export const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const unavailable = () => Object.assign(new Error('本机文字识别引擎不可用'), { code: 'OCR_UNAVAILABLE' });

// 调用者逐张提交，一批图片共用一个进程。也可向归档模块传入实现相同接口的其他本地引擎。
export function createOcrEngine(platform) {
  const host = platform === undefined ? desktop : createDesktopPlatform({ platform });
  let child, pending;
  function close() {
    const current = child;
    child = null;
    current?.kill();
    pending?.reject(unavailable());
  }
  function start() {
    const name = host.ocrBinary;
    if (!name) throw unavailable();
    const process = spawn(path.join(host.resourceRoot, name), [], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
    });
    child = process;
    const stop = () => { if (child === process) close(); };
    process.on('error', stop);
    process.stdin.on('error', stop);
    process.stdout.on('error', stop);
    process.on('close', stop);
    const lines = createInterface({ input: process.stdout });
    lines.on('error', stop);
    lines.on('line', line => {
      if (child !== process || !pending) return;
      let reply;
      try { reply = JSON.parse(line); } catch { return stop(); }
      if (reply?.error === 'image') pending.reject(new Error('无法识别该图片'));
      else if (typeof reply?.text === 'string' && reply.language) pending.resolve(reply);
      else stop();
    });
  }
  async function request(bytes) {
    if (pending) throw new Error('请逐张识别');
    if (bytes.length > MAX_IMAGE_BYTES) throw new RangeError('图片过大');
    if (!child) start();
    const length = Buffer.alloc(4);
    length.writeUInt32LE(bytes.length);
    const timer = setTimeout(close, 120000);
    try {
      return await new Promise((resolve, reject) => {
        pending = { resolve, reject };
        child.stdin.write(length);
        if (bytes.length) child.stdin.write(bytes);
      });
    } finally {
      clearTimeout(timer);
      pending = null;
    }
  }
  return {
    probe: async () => (await request(Buffer.alloc(0))).language,
    recognize: async bytes => (await request(bytes)).text,
    close
  };
}
