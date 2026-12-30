import path from 'node:path';

export function loadConfig(env = process.env) {
  const dataDir = path.resolve(env.DATA_DIR || './data');
  return {
    port: Number(env.PORT ?? 8080),
    dataDir,
    videosDir: path.resolve(env.VIDEOS_DIR || './videos'),
    webDir: path.resolve(env.WEB_DIR || new URL('../../web/dist', import.meta.url).pathname),
    password: env.AUTH_PASSWORD || '',
    clientId: env.GOOGLE_CLIENT_ID || '',
    clientSecret: env.GOOGLE_CLIENT_SECRET || '',
    playlistId: env.PLAYLIST_ID || '',
    ytdlp: env.YTDLP_BIN || 'yt-dlp',
    python: env.YTDLP_PYTHON || 'python3',
    ffmpeg: env.FFMPEG_BIN || 'ffmpeg',
    ffprobe: env.FFPROBE_BIN || 'ffprobe',
    syncMs: Number(env.SYNC_INTERVAL_MS || 60_000),
    youtubeBase: env.YOUTUBE_BASE || 'https://www.youtube.com',
    // Moving targets of the YouTube TV app; override if YouTube starts refusing the defaults.
    tvClientVersion: env.TV_CLIENT_VERSION || '7.20260901.15.00',
    tvSignatureTimestamp: Number(env.TV_SIGNATURE_TIMESTAMP || 20760001),
    // Loudness every video is played at (LUFS). -14 is YouTube's own level.
    loudnessTarget: Number(env.LOUDNESS_TARGET ?? -14),
    sponsorBase: env.SPONSORBLOCK_BASE || 'https://sponsor.ajay.app',
    // Overridable so tests can point at a fake YouTube.
    apiBase: env.YOUTUBE_API_BASE || 'https://www.googleapis.com/youtube/v3',
    oauthBase: env.GOOGLE_OAUTH_BASE || 'https://oauth2.googleapis.com',
  };
}
