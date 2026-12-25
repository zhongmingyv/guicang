import { desktop } from './desktop-platform.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);

export async function mergeMp4(state, video, audio, output) {
  const local = path.join(state, 'media-tools', desktop.ffmpeg);
  const binary = await fs.access(local).then(() => local, () => desktop.ffmpeg);
  try {
    await execute(binary, ['-nostdin', '-loglevel', 'error', '-n',
      '-protocol_whitelist', 'file,pipe', '-f', 'mp4', '-i', video,
      '-protocol_whitelist', 'file,pipe', '-f', 'mp4', '-i', audio,
      '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', '-movflags', '+faststart', '-f', 'mp4', output],
    { windowsHide: true, timeout: 120000, maxBuffer: 65536 });
    const { size } = await fs.stat(output);
    if (!size || size > 160 * 1024 * 1024) throw new Error('合并后的视频超出大小限制。');
  } catch (error) {
    await fs.rm(output, { force: true });
    if (error.code === 'ENOENT') throw new Error('找不到用于合并音视频的 FFmpeg。');
    if (typeof error.code === 'number' || error.killed) throw new Error('音视频无法合并为 MP4。');
    throw error;
  }
}
