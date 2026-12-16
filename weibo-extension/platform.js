import { profilePlatform } from './profile.js';
import { crawl } from './capture.js';
import { expand } from './media.js';

export const platform = await profilePlatform({
  name: '微博',
  site: 'https://weibo.com',
  account: '微博号（数字 UID）',
  pattern: /^[1-9]\d{4,19}$/,
  link: /^(?:https?:\/\/)?(?:(?:www\.)?weibo\.com|m\.weibo\.cn)\/(?:u\/|profile\/)?(\d+)\/?(?:[?#]|$)/i,
  intro: '登录网页版微博后，按 UID 保存公开微博、头条文章和图片，也可以同步自己的收藏或发布内容。',
  crawl
});
platform.expand = expand;
