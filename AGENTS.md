# AGENTS.md: piElliptical

Self-hosted YouTube playlist downloader and player ("SmartTube-like"), for watching while exercising.

## Requirements (from the owner)
- Node server, native features where possible, SQLite. Dockerised; videos on `/videos`
  (host: `/mnt/user/media/yt-dlp/elliptical-workout`).
- Private YouTube playlist: add, remove, drag to reorder; check every minute; removal deletes files.
- yt-dlp downloads with progress; yt-dlp updated daily at 02:00.
- Max quality setting 1080p or 4K, visible in clients.
- Web client: Vue + Tailwind; list with progress; play/pause; seek previews.
- Android TV client targeting Android 11, driven by the remote.
- Watch position is server-wide and pushed to YouTube on pause/stop/close and every 5 minutes.

## Layout
| Path | Role |
| --- | --- |
| `server/src/index.js` | wiring, timers, shutdown |
| `server/src/app.js` | routes, `publicVideo()` (the JSON both clients read), static and media files |
| `server/src/library.js` | playlist sync, add/remove/move (all under one lock) |
| `server/src/youtube.js` | Data API v3, OAuth device flow, ID parsing |
| `server/src/downloader.js` | yt-dlp queue, thumbnails, preview sprite sheets |
| `server/src/progress.js` | watch position and when to push it |
| `server/scripts/push_progress.py` | sends a position to YouTube through yt-dlp internals |
| `web/src/` | Vue app, hash routing, no store |
| `android/src/` | Java, framework APIs only |

## Commands
- `cd server && npm test` (node:test with a fake YouTube and fake yt-dlp; needs ffmpeg)
- `cd web && npm run build`
- `android/build.sh` or `docker build -o out android/`
- `docker compose up -d --build`

## Rules
- The server has no runtime npm dependencies. Keep it that way unless there is a strong reason.
- Database changes: append to `MIGRATIONS` in `db.js`; never edit an existing entry.
- Never delete videos from a partial or failed playlist listing. Keep the two-miss rule,
  the add grace period and the removal tombstones (YouTube listings lag behind writes).
- API changes are additive: an installed TV app may be older than the server.
- Android: **no lambdas or method references** (`dalvik-exchange` cannot translate them), no APIs
  above level 23 at compile time, no third-party libraries. Moving to Gradle, Kotlin and Media3
  is reasonable once Google's Maven repository is reachable; keep the application ID and keystore.
- Secrets (refresh token in the DB, `cookies.txt`) are never returned by the API or logged.
- Bump `versionCode` in `AndroidManifest.xml` for each released APK.

## API
All JSON. Optional Basic auth (`AUTH_PASSWORD`). Writes must be `application/json`.
- `GET/POST /api/videos` (`{url}`), `GET/DELETE /api/videos/:id`
- `POST /api/videos/:id/move {index}`, `/redownload`, `/progress {position, state: playing|paused|stopped|closed}`
- `POST /api/sync`, `GET/PUT /api/settings {maxQuality, playlistId, confirm}`, `PUT /api/cookies {cookies}`
- `POST /api/youtube/connect|disconnect`, `POST /api/ytdlp/update`
- `GET /media/:id/video.mp4|thumb.jpg|sheet_NNN.jpg` (ranges supported)

Clients report `playing` every 10 s. Silence for 45 s counts as closed.

## Environment
`PORT DATA_DIR VIDEOS_DIR WEB_DIR AUTH_PASSWORD GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET PLAYLIST_ID
SYNC_INTERVAL_MS YTDLP_BIN YTDLP_PYTHON FFMPEG_BIN FFPROBE_BIN SKIP_STARTUP_UPDATE`
(`YOUTUBE_API_BASE`, `GOOGLE_OAUTH_BASE` are for tests.)

## Status at first delivery (December 2026)
Tested: server tests; web list, drag reorder, playback, seek, previews in headless Chromium,
against fakes. APK compiles and verifies.
**Not yet tested:** Docker image build, real Google sign-in and playlist calls, real yt-dlp
downloads, `push_progress.py` against a real account, the APK on a TV or emulator.
Check these first when something misbehaves, and update this section as they are confirmed.

## Likely breakage
- Downloads fail: yt-dlp is out of date (Settings, Update now), needs fresh cookies, or YouTube changed.
  It needs a JavaScript runtime; we pass `--js-runtimes node`.
- Progress stops syncing: `push_progress.py` overrides `YoutubeIE._mark_watched`; compare with upstream.

## Ideas not built
Reading resume points from YouTube, parallel downloads, subtitles, SponsorBlock.
