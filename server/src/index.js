import fs from 'node:fs';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createYouTube } from './youtube.js';
import { createDownloader } from './downloader.js';
import { createLibrary } from './library.js';
import { PUSH_EVERY_MS, TV_PUSH_EVERY_MS, chooseBackend, createProgress, ytdlpPusher } from './progress.js';
import { createTvAuth } from './tvauth.js';
import { createUpdater, daily } from './scheduler.js';
import { createApp } from './app.js';
import { createExtras } from './extras.js';

const config = loadConfig();
fs.mkdirSync(config.videosDir, { recursive: true });
const db = openDb(config.dataDir);
const youtube = createYouTube(config, db);
const downloader = createDownloader({ config, db });
const library = createLibrary({ config, db, youtube, downloader });
const tvauth = createTvAuth(config, db);
const progress = createProgress({
  db, every: () => (tvauth.connected() ? TV_PUSH_EVERY_MS : PUSH_EVERY_MS), push: chooseBackend({ tvauth, cookiePush: ytdlpPusher(config), db }) });
const updater = createUpdater({ config, db, downloader });

const extras = createExtras({ config, db, youtube });
const server = createApp({ config, db, youtube, library, downloader, progress, updater, extras, tvauth });
server.listen(config.port, () => console.log(`piElliptical listening on :${server.address().port}`));

downloader.recover();
if (process.env.SKIP_STARTUP_UPDATE !== '1') updater.update().catch((e) => console.warn(e.message));
else downloader.kick();
daily(2, () => updater.update());

const sync = () => {
  if (youtube.connected() && library.playlistId()) library.sync().catch((e) => console.warn(`sync: ${e.message}`));
};
sync();
setInterval(sync, config.syncMs);
setInterval(() => downloader.kick(), 30_000); // picks up timed retries
setInterval(() => progress.sweep(), 15_000);

let closing = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    if (closing) return;
    closing = true;
    server.close();
    // Docker allows 10 s before killing the container.
    await Promise.race([
      Promise.all([progress.flush(), downloader.stop()]),
      new Promise((r) => setTimeout(r, 8000)),
    ]);
    process.exit(0);
  });
}
