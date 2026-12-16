# piElliptical

Downloads a private YouTube playlist to your NAS and plays it in a browser or on Android TV.

- `server/` Node server (no npm dependencies, SQLite built in)
- `web/` Vue + Tailwind web app, served by the server
- `android/` Android TV app
- `AGENTS.md` notes for whoever changes the code next

## 1. Google credentials (once)

The official YouTube API reads and edits your playlist.

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project and enable **YouTube Data API v3**.
2. Set up the OAuth consent screen, then **publish the app to "In production"**.
   In "Testing" mode Google expires the sign-in after 7 days.
3. Create an OAuth client of type **TVs and Limited Input devices**. Note the client ID and secret.

Use a normal playlist. **Watch Later is not available through the API.** For reordering,
set the playlist's sort order to **Manual** on YouTube.

## 2. Run the server

```sh
cp .env.example .env    # fill in the client ID and secret
mkdir -p /mnt/user/media/yt-dlp/elliptical-workout /mnt/user/appdata/pielliptical
chown 99:100 /mnt/user/media/yt-dlp/elliptical-workout /mnt/user/appdata/pielliptical
docker compose up -d --build
```

Open `http://<nas-ip>:8080`, go to **Settings**, then:

1. **Connect YouTube** and enter the code at the address shown.
2. Paste your playlist URL and save.
3. Upload a `cookies.txt` (next section).

Videos appear and start downloading within a minute.

## 3. Cookies

Needed to send watch progress to YouTube and to download videos that are private.
Export a Netscape-format `cookies.txt` for youtube.com the way the
[yt-dlp guide](https://github.com/yt-dlp/yt-dlp/wiki/Extractors#exporting-youtube-cookies)
describes (private window, sign in, export, close the window), so the browser does not rotate them.
They stop working from time to time; the web page shows a warning on videos when that happens.
yt-dlp warns that heavy use of an account can get it restricted.

## 4. Android TV

Copy `piElliptical.apk` to the TV (USB stick, or `adb connect <tv-ip> && adb install piElliptical.apk`),
open it, and enter `<nas-ip>:8080` in Settings.

To rebuild: `docker build -o out android/`, or run `android/build.sh` on Ubuntu 24.04
(packages are listed at the top of the script). Keep `android/debug.keystore`; updates must be
signed with the same key.

| Remote | In the list | In the player |
| --- | --- | --- |
| OK | Play | Play / pause |
| Hold OK or Menu | Move, remove, download again | |
| Left / Right | | Pick a time with preview, jumps after a moment |
| Back | Leave | Cancel the seek, or leave |

## Behaviour worth knowing

- **Removing is destructive.** A video removed from the playlist (here or on YouTube) is deleted
  from disk. It takes two complete syncs in a row without it, so one odd reply from YouTube
  does not delete anything. Videos that become private or deleted on YouTube but stay in the
  playlist are kept.
- **Watch progress is one-way.** piElliptical sends your position to YouTube; it does not read
  positions from YouTube. It uses YouTube's unofficial playback tracking, which can change.
  YouTube ignores it if watch history is paused.
- **API quota.** Checking every minute costs about 1,440 of the 10,000 daily units per 50 videos.
  Each add, remove or move costs about 50. For more than about 250 videos, raise `SYNC_INTERVAL_MS`.
- **Quality.** The setting is a ceiling. YouTube's 4K is VP9 or AV1; VP9 is preferred because more
  devices decode it.
- **Security.** There is no HTTPS. Keep it on your home network or behind a VPN or HTTPS proxy,
  and set `AUTH_PASSWORD` if others share the network (any username works).

## Development

```sh
cd server && npm test                       # needs ffmpeg
cd server && SKIP_STARTUP_UPDATE=1 npm start
cd web && npm install && npm run dev        # proxies to localhost:8080
```
