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
3. **Connect watch history** and enter the code at the address shown (see below).

Videos appear and start downloading within a minute.

## 3. Watch history

Settings, **Connect watch history**, then enter the code at youtube.com/activate. This signs in as a
YouTube TV device so progress is sent to your account. It does not use cookies, so it
does not expire after a day. Use the same Google account as step 2.

Cookies are now optional: a `cookies.txt` is only used for private videos, or as a fallback for progress when
history is not connected. Browser cookies rotate within days, which is why they kept signing out.

## 4. Android TV

Build the APK on any x86-64 machine with Docker (your NAS works). It downloads the Android SDK and
ExoPlayer from Google, so the first build takes a while, and running it accepts Google's SDK licences.

```sh
docker build -o out android/      # -> out/piElliptical.apk
```

Keep `android/debug.keystore` in place: an update must be signed with the same key as the app on the TV.
Then `adb connect <tv-ip> && adb install -r out/piElliptical.apk` (or use a USB stick),
open the app and enter `<nas-ip>:8080` in Settings.

| Remote | In the list | In the player, controls hidden | Controls shown |
| --- | --- | --- | --- |
| OK | Play | Play / pause | Play / pause on the bar; press a button |
| Hold OK or Menu | Move, remove, download again | | |
| Left / Right | | Seek with preview | Seek with preview; move between buttons |
| Up / Down | Move | Show controls | Bar / buttons (play, next, like, information) |
| Back | Leave | Leave | Cancel the seek, or hide controls |

In the web player: click to pause, double-click for fullscreen, arrows seek 5 s,
`k`/space pause, `f` fullscreen, `m` mute, `n` next.

## Behaviour worth knowing

- **Removed videos are kept for 14 days.** A video that leaves the playlist (removed here or on YouTube)
  disappears from the list, but its files and watch progress stay. If you add it back within 14 days it
  returns instantly; after that its files are deleted. Changing playlists works the same way. Videos that become private or deleted on YouTube but stay in the
  playlist are kept.
- **Watch progress is one-way.** piElliptical sends your position to YouTube; it does not read
  positions from YouTube. It uses YouTube's unofficial TV playback tracking, which can change.
  If it stops working, check for a newer version of this project or set `TV_CLIENT_VERSION`.
  YouTube ignores it if watch history is paused.
- **API quota.** Checking every minute costs about 1,440 of the 10,000 daily units per 50 videos.
  Each add, remove or move costs about 50. For more than about 250 videos, raise `SYNC_INTERVAL_MS`.
- **Quality.** The setting is a ceiling. YouTube's 4K is VP9 or AV1; VP9 is preferred because more
  devices decode it.
- **Likes** use the official API and are applied to the connected account.
- **SponsorBlock** segments are skipped automatically; choose categories in Settings. Data from
  [SponsorBlock](https://sponsor.ajay.app/), licensed CC BY-NC-SA 4.0. Only a hash prefix of the video ID is sent.
- **Previews** are made after a video is already playable. After an upgrade that changes preview
  quality, existing videos are redone in the background, keeping the old previews until then.
- **Volume normalisation.** When a video downloads, the server measures its average loudness
  (EBU R128 integrated LUFS, via ffmpeg) and the API returns an `audioGain` in dB. The TV app applies it
  (quieter videos are boosted, louder ones cut) so everything plays at one fixed level, -14 LUFS (YouTube's own),
  not merely matched to the rest of your library. Set your headphones once. Change the level with `LOUDNESS_TARGET`
  (e.g. `-16` for quieter), or turn it off with the Settings checkbox. Videos already downloaded are measured in
  the background. Boosts never push the loudest peak past -1 dBTP. The web player does not apply it yet. To check it on your TV, open a video's Info panel: it says whether the volume was lowered, boosted (working) or NOT boosted because the TV lacks the audio effect. The Settings screen also says whether the TV lists the effect.
- **Volume slider (TV).** In the player controls, move to the volume slider, press OK, then Left/Right to adjust (OK or Back to finish). The level is remembered for every video of that channel. It stacks on top of volume normalization.
- **Watched** means within the last 5% (or 15 seconds). The player then moves to the next video down the list.
- **Security.** There is no HTTPS. Keep it on your home network or behind a VPN or HTTPS proxy,
  and set `AUTH_PASSWORD` if others share the network (any username works).

## Upgrading

Copy the new files over the old ones, then `docker compose up -d --build`. The database upgrades
itself. Version 1.1 replaces `android/build.sh` with a Gradle build: delete the old script.

## Development

```sh
cd server && npm test                       # needs ffmpeg
cd server && SKIP_STARTUP_UPDATE=1 npm start
cd web && npm install && npm run dev        # proxies to localhost:8080
```
