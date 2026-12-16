import { profilePlatform } from './profile.js';
import { crawl } from './capture.js';

export const platform = await profilePlatform({
  name: 'QQ空间',
  site: 'https://user.qzone.qq.com',
  account: 'QQ 号',
  pattern: /^[1-9]\d{4,11}$/,
  link: /^(?:https?:\/\/)?user\.qzone\.qq\.com\/(\d+)(?:[/?#]|$)/i,
  intro: '登录 QQ 空间后，按 QQ 号保存公开的说说、日志和相册照片，也可以同步自己的收藏或发布内容。',
  crawl
});
