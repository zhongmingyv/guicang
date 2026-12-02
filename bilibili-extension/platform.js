import { readMedia, readPlayback } from './capture.js';

export const platform = {
  name: '哔哩哔哩',
  site: 'https://www.bilibili.com',
  pageOrigins: ['https://www.bilibili.com', 'https://space.bilibili.com'],
  homePath: '/',
  profilePath: /^\/\d+\/favlist\/?$/,
  label: '个人空间 → 收藏',
  paged: true,
  readPlayback,
  readMedia
};
