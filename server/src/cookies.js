// yt-dlp rewrites the cookie file it is given, so it lives in the data volume.
import fs from 'node:fs';
import path from 'node:path';

export const cookiePath = (config) => path.join(config.dataDir, 'cookies.txt');
export const hasCookies = (config) => fs.existsSync(cookiePath(config));
export const cookieArgs = (config) => (hasCookies(config) ? ['--cookies', cookiePath(config)] : []);

export function saveCookies(config, text) {
  const ok = typeof text === 'string' && text.split('\n').some((l) => l.includes('youtube.com') && l.split('\t').length >= 7);
  if (!ok) return false;
  fs.writeFileSync(cookiePath(config), text.replace(/\r\n/g, '\n'), { mode: 0o600 });
  return true;
}
