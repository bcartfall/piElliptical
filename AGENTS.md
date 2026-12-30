# AGENTS.md: piElliptical

Self-hosted YouTube playlist downloader and player, for watching while exercising.

## Requirements (from the owner)
- Node server, native features where possible, SQLite. Dockerised; videos on `/videos`
  (host: `/mnt/user/media/yt-dlp/elliptical-workout`).
- Private YouTube playlist: add, remove, drag to reorder; check every minute; removal deletes files.
- yt-dlp downloads with progress; yt-dlp updated daily at 02:00.
- Max quality setting 1080p or 4K, visible in clients.
- Web client: Vue + Tailwind; list with progress; play/pause; seek previews.
- Android TV client targeting Android 11, driven by the remote.
- Watch position is server-wide and pushed to YouTube on pause/stop/close and every 5 minutes.
- 320x180 high-quality previews, made without blocking playback.
- Android: volume normalisation. Server measures integrated loudness per video; API sends `audioGain` (dB) against a fixed target (`LOUDNESS_TARGET`, default -14 LUFS).
- Both players: YouTube-like controls (no +-10 s buttons), SponsorBlock, like/unlike, quality line
  `1080p/60/AV01.0.09M.08/3M`, channel/views/likes/description, auto-advance when watched,
  full bar on watched thumbnails. Web: double-click fullscreen.
- TV: ExoPlayer, preview follows the knob, download progress, first video selected at launch
  (returning from the player highlights the last one played).
- Removed videos keep files 14 days. Watch progress uses a YouTube TV sign-in, not cookies.

## Layout
| Path | Role |
| --- | --- |
| `server/src/index.js` | wiring, timers, shutdown |
| `server/src/app.js` | routes, `publicVideo()` (the JSON both clients read), static and media files |
| `server/src/library.js` | playlist sync, add/remove/move (all under one lock) |
| `server/src/youtube.js` | Data API v3, OAuth device flow, ID parsing |
| `server/src/downloader.js` | yt-dlp queue, media info, and a separate preview worker |
| `server/src/loudness.js` | ffmpeg ebur128 measurement, `audioGain()` (fixed target, clamp -20..+12 dB, peak-guarded boosts) |
| `server/src/extras.js` | cached video details, likes, SponsorBlock |
| `server/src/progress.js` | watch position and when to push it; `chooseBackend` |
| `server/src/tvauth.js` | YouTube TV device sign-in and progress reporting |
| `server/scripts/push_progress.py` | cookie fallback: sends a position through yt-dlp internals |
| `web/src/` | Vue app, hash routing, no store |
| `android/src/` | Java; Media3 ExoPlayer is the only library |
| `android/build.gradle`, `Dockerfile` | Gradle build (non-standard source layout, see `sourceSets`) |

## Commands
- `cd server && npm test` (node:test with a fake YouTube and fake yt-dlp; needs ffmpeg)
- `cd web && npm run build`
- `docker build -o out android/` (or Gradle 9.1+ / JDK 17 / SDK 36: `gradle assembleRelease`)
- `docker compose up -d --build`

## Rules
- The server has no runtime npm dependencies. Keep it that way unless there is a strong reason.
- Database changes: append to `MIGRATIONS` in `db.js`; never edit an existing entry.
- Videos leaving the playlist are hidden (`missing_since`) and their files kept for 14 days
  (`RETENTION_MS`); re-adding restores them. Never delete from a partial or failed listing; keep the add
  grace period and removal tombstones (YouTube listings lag behind writes). `db.all()` is visible
  videos only; use `db.every()` when hidden ones matter.
- API changes are additive: an installed TV app may be older than the server.
- Android: targetSdk 30, minSdk 26. Keep the application ID and `debug.keystore`.
  Media3 version, compileSdk, AGP and Gradle move together: check Media3's `gradle/libs.versions.toml`.
- Preview layout lives in `PREVIEW` (`downloader.js`). Bump `version` when changing how sheets are made.
  Clients must read size, grid, interval and count from each video's `preview`, never assume them.
- Loudness is stored per video as JSON in `videos.loudness` (`v`, `integrated`, `peak`, `range`, and `error` when ffmpeg failed; the server log also says why). `integrated: null` with no `error` means silence. Measured in `download()` before
  `ready`; older or unmeasured rows are filled in by the preview worker. Bump `LOUDNESS_VERSION` to re-measure everything.
  The gain is computed at request time (`publicVideo`), so changing `LOUDNESS_TARGET` or the `normalizeAudio` setting needs no re-measure.
  The API also returns `audio {enabled, loudness, target}`; the TV player's info panel (Info button) shows what normalisation did and whether the boost actually took effect, and Settings shows whether the TV lists the effect.
  Android applies cuts with `player.setVolume` and boosts with `LoudnessEnhancer`. The web client does not use `audioGain` yet.
- Android player volume slider (`VolumeSlider`): focus it, OK starts adjusting, Left/Right change by 5%, OK/Back/Up/Down finish. Player volume = slider x normalisation cut; saved 0.8 s after the last change and when leaving the video.
- Secrets (refresh token in the DB, `cookies.txt`) are never returned by the API or logged.
- Bump `versionCode` in `android/build.gradle` for each released APK.

## API
All JSON. Optional Basic auth (`AUTH_PASSWORD`). Writes must be `application/json`.
- `GET/POST /api/videos` (`{url}`), `GET/DELETE /api/videos/:id`
- `POST /api/videos/:id/move {index}`, `/redownload`, `/progress {position, state: playing|paused|stopped|closed}`
- `POST /api/sync`, `GET/PUT /api/settings {maxQuality, playlistId, confirm}`, `PUT /api/cookies {cookies}`, `POST /api/history/connect|disconnect`
- `POST /api/youtube/connect|disconnect`, `POST /api/ytdlp/update`
- `GET /api/videos/:id/details`, `POST /api/videos/:id/like {liked}`, `GET /api/videos/:id/segments`
- `PUT /api/channel-volume {channel, volume 0..1}`: viewer volume remembered per channel name (setting `channelVolumes`); videos carry `volume` (null = 100%)
- `PUT /api/settings {sponsorCategories, normalizeAudio}`; the video list includes `lastPlayed`
- Videos carry `audioGain` (dB, 0 = none), `media {height,fps,codec,bitrate}`, `preview`, `previewPending`
- `GET /media/:id/p<version>_<stamp>_NNN.jpg` preview sheets (`sheet_NNN.jpg` for 1.0 files)
- `GET /media/:id/video.mp4|thumb.jpg` (ranges supported)

Clients report `playing` every 10 s. Silence for 45 s counts as closed.

## Environment
`PORT DATA_DIR VIDEOS_DIR WEB_DIR AUTH_PASSWORD GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET PLAYLIST_ID
SYNC_INTERVAL_MS LOUDNESS_TARGET TV_CLIENT_VERSION TV_SIGNATURE_TIMESTAMP YOUTUBE_BASE YTDLP_BIN YTDLP_PYTHON FFMPEG_BIN FFPROBE_BIN SKIP_STARTUP_UPDATE`
(`YOUTUBE_API_BASE`, `GOOGLE_OAUTH_BASE`, `SPONSORBLOCK_BASE` are for tests.)

## Status at 1.1 (December 2026)
Tested: server tests; web player in headless Chromium against fakes; real yt-dlp options against a
local file. Android source type-checks against Media3 1.11.1 sources.
**Not yet tested:** the TV sign-in and progress calls against real YouTube (tested only against a fake that
follows the open-source MediaServiceCore client), the Gradle/Docker APK build, the server Docker image, the 1.1 app on a TV,
real Google, SponsorBlock and yt-dlp traffic. The owner reported 1.0 could not play VP9 4K;
confirm ExoPlayer fixes it (if not, the TV's decoder is the limit).

## Likely breakage
- Downloads fail: yt-dlp is out of date (Settings, Update now), needs fresh cookies, or YouTube changed.
  It needs a JavaScript runtime; we pass `--js-runtimes node`.
- Progress stops syncing: `tvauth.js` mirrors the open-source `yuliskov/MediaServiceCore` client (client id and secret
  read from youtube.com/tv's script, TVHTML5 player call, `videostatsPlaybackUrl`/`videostatsWatchtimeUrl` with a Bearer
  token). Compare with `yuliskov/MediaServiceCore` (`TrackingService`, `AuthApiHelper`, `ClientData`).
  Pings are built by hand (host, `ns=yt`, `ver=2`, docid, len, cmt, cpn, ei, vm, of, st, et, final) exactly like MediaServiceCore's `TrackingApi`; only ei/vm/of are read from YouTube's address. Requests also carry the visitor id read from youtube.com/tv (header `X-Goog-Visitor-Id` and body). The `cpn` nonce must be sent in the `player` request AND on every ping (without it YouTube returns 204 but records nothing). Tunables: `TV_CLIENT_VERSION`, `TV_SIGNATURE_TIMESTAMP`. The cookie fallback (`push_progress.py`) overrides `YoutubeIE._mark_watched`.

- Volume jumps between videos on the TV: check `audioGain` in `GET /api/videos/:id`. Boost needs the platform
  `LoudnessEnhancer`; on a TV that lacks it the app silently plays unboosted (cuts still work). Not yet tested on a device.

## Ideas not built
Reading resume points from YouTube, parallel downloads, subtitles, applying `audioGain` in the web player (Web Audio gain node).
