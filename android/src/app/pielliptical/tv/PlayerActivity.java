package app.pielliptical.tv;

import android.app.Activity;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.media.audiofx.LoudnessEnhancer;
import android.os.Bundle;
import android.os.Handler;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.SurfaceView;
import android.view.View;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.Tracks;
import androidx.media3.common.VideoSize;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * ExoPlayer with YouTube-style controls.
 * Controls hidden: OK toggles play/pause, Left/Right seek, Up/Down show the controls.
 * Controls shown: the progress bar has focus; Down reaches the buttons; Back hides them.
 */
public class PlayerActivity extends Activity {
    /** Read by the list when we return, to highlight what was watched last. */
    static String lastPlayed;

    private static final int SKIP_MS = 10000;
    private static final int COMMIT_MS = 900;
    private static final int HIDE_MS = 5000;
    private static final int TICK_MS = 200;

    private final Handler handler = new Handler();
    /** dB the server says this video needs to reach the normal loudness (0 = none). */
    private double audioGainDb;
    private LoudnessEnhancer enhancer;
    private JSONObject audioInfo; // the server's `audio` object: enabled, loudness, target
    private Api api;

    private SurfaceView surface;
    private FrameLayout root;
    private LinearLayout overlay;
    private FrameLayout previewRow;
    private ImageView previewView;
    private TextView title;
    private TextView channel;
    private TimelineView timeline;
    private ImageButton playButton;
    private ImageButton nextButton;
    private ImageButton likeButton;
    private VolumeSlider volume;
    private String volumeChannel = ""; // channel the slider's level belongs to
    private boolean volumeDirty;
    private final Runnable saveVolume = new Runnable() {
        @Override
        public void run() {
            flushVolume();
        }
    };
    private TextView likes;
    private TextView times;
    private TextView quality;
    private TextView notice;
    private ScrollView infoPanel;
    private ImageView channelIcon;
    private TextView infoChannel;
    private TextView infoStats;
    private TextView infoAudio;
    private TextView infoText;

    // The current video
    private String id;
    private String url;
    private JSONObject preview;
    private JSONObject details;
    private JSONArray segments;
    private JSONObject ignored; // segment the viewer chose to watch
    private ExoPlayer player;
    private int visibleState; // bumps on each load so late replies are dropped

    private boolean started; // never report before real playback, or we would overwrite the saved place
    private boolean wantPlaying = true;
    private boolean foreground;
    private long position; // ms, last known good
    private long duration; // ms
    private long scrubTarget = -1;
    private long hideAt;
    private long noticeUntil;
    private long nextReportAt;
    private long nextPreviewCheckAt;

    private final Runnable commit = new Runnable() {
        @Override
        public void run() {
            commitScrub();
        }
    };

    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            update();
            handler.postDelayed(this, TICK_MS);
        }
    };

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        api = new Api(this);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        buildViews();
        timeline.requestFocus();
        load(getIntent().getStringExtra("id"));
    }

    // ---- Views ----

    private void buildViews() {
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        surface = new SurfaceView(this);
        root.addView(surface, new FrameLayout.LayoutParams(Ui.MATCH, Ui.MATCH, Gravity.CENTER));

        overlay = Ui.column(this);
        overlay.setBackground(new GradientDrawable(GradientDrawable.Orientation.BOTTOM_TOP,
                new int[]{Color.argb(235, 0, 0, 0), Color.argb(170, 0, 0, 0), Color.TRANSPARENT}));
        overlay.setPadding(Ui.dp(this, 40), Ui.dp(this, 24), Ui.dp(this, 40), Ui.dp(this, 20));

        previewRow = new FrameLayout(this);
        previewView = new ImageView(this);
        previewView.setScaleType(ImageView.ScaleType.FIT_XY);
        previewView.setPadding(Ui.dp(this, 2), Ui.dp(this, 2), Ui.dp(this, 2), Ui.dp(this, 2));
        previewView.setBackgroundColor(Color.WHITE);
        previewView.setVisibility(View.INVISIBLE);
        previewRow.addView(previewView, new FrameLayout.LayoutParams(Ui.dp(this, 256), Ui.dp(this, 144)));
        overlay.addView(previewRow, Ui.params(Ui.MATCH, Ui.WRAP));

        title = line(20, Color.WHITE);
        channel = line(14, Ui.MUTED);
        overlay.addView(title);
        overlay.addView(channel);
        timeline = new TimelineView(this);
        overlay.addView(timeline, Ui.params(Ui.MATCH, Ui.dp(this, 24)));

        LinearLayout row = Ui.row(this);
        row.setGravity(Gravity.CENTER_VERTICAL);
        playButton = control(R.drawable.ic_pause, "Play or pause", new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                setPlaying(!wantPlaying);
            }
        });
        nextButton = control(R.drawable.ic_next, "Next video", new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                playNext(false);
            }
        });
        likeButton = control(R.drawable.ic_like, "Like", new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                toggleLike();
            }
        });
        likes = Ui.text(this, "", 14, Color.WHITE);
        ImageButton infoButton = control(R.drawable.ic_info, "Video information", new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                showInfo(true);
            }
        });
        volume = new VolumeSlider(this);
        times = Ui.text(this, "", 15, Color.WHITE);
        times.setPadding(Ui.dp(this, 16), 0, 0, 0);
        row.addView(playButton);
        row.addView(nextButton);
        row.addView(likeButton);
        row.addView(likes);
        row.addView(infoButton);
        row.addView(volume, Ui.params(Ui.dp(this, 150), Ui.dp(this, 40)));
        row.addView(times);
        row.addView(new View(this), new LinearLayout.LayoutParams(0, 1, 1));
        quality = Ui.text(this, "", 13, Color.LTGRAY);
        quality.setTypeface(android.graphics.Typeface.MONOSPACE);
        row.addView(quality);
        overlay.addView(row);
        root.addView(overlay, new FrameLayout.LayoutParams(Ui.MATCH, Ui.WRAP, Gravity.BOTTOM));

        notice = Ui.text(this, "", 16, Color.WHITE);
        notice.setBackgroundColor(Color.argb(210, 0, 0, 0));
        notice.setPadding(Ui.dp(this, 16), Ui.dp(this, 8), Ui.dp(this, 16), Ui.dp(this, 8));
        notice.setVisibility(View.GONE);
        FrameLayout.LayoutParams corner = new FrameLayout.LayoutParams(Ui.WRAP, Ui.WRAP, Gravity.TOP | Gravity.END);
        corner.setMargins(0, Ui.dp(this, 27), Ui.dp(this, 40), 0);
        root.addView(notice, corner);

        LinearLayout info = Ui.column(this);
        info.setPadding(Ui.dp(this, 24), Ui.dp(this, 27), Ui.dp(this, 32), Ui.dp(this, 27));
        LinearLayout owner = Ui.row(this);
        owner.setGravity(Gravity.CENTER_VERTICAL);
        channelIcon = new ImageView(this);
        owner.addView(channelIcon, Ui.params(Ui.dp(this, 48), Ui.dp(this, 48)));
        infoChannel = Ui.text(this, "", 18, Color.WHITE);
        infoChannel.setPadding(Ui.dp(this, 12), 0, 0, 0);
        owner.addView(infoChannel);
        info.addView(owner);
        infoStats = Ui.text(this, "", 15, Color.WHITE);
        infoStats.setPadding(0, Ui.dp(this, 12), 0, Ui.dp(this, 12));
        info.addView(infoStats);
        infoAudio = Ui.text(this, "", 15, Ui.MUTED);
        infoAudio.setPadding(0, 0, 0, Ui.dp(this, 12));
        info.addView(infoAudio);
        infoText = Ui.text(this, "", 15, Color.LTGRAY);
        info.addView(infoText);
        infoPanel = new ScrollView(this);
        infoPanel.setBackgroundColor(Color.argb(240, 13, 16, 20));
        infoPanel.addView(info);
        infoPanel.setVisibility(View.GONE);
        root.addView(infoPanel, new FrameLayout.LayoutParams(Ui.dp(this, 420), Ui.MATCH, Gravity.END));
        setContentView(root);
    }

    private TextView line(float size, int color) {
        TextView v = Ui.text(this, "", size, color);
        v.setMaxLines(1);
        v.setEllipsize(TextUtils.TruncateAt.END);
        return v;
    }

    private ImageButton control(int icon, String label, View.OnClickListener action) {
        ImageButton b = new ImageButton(this);
        b.setImageResource(icon);
        b.setContentDescription(label);
        b.setBackgroundResource(R.drawable.control);
        b.setPadding(Ui.dp(this, 10), Ui.dp(this, 10), Ui.dp(this, 10), Ui.dp(this, 10));
        b.setOnClickListener(action);
        return b;
    }

    // ---- Loading ----

    private void load(String videoId) {
        flushVolume();
        if (started) report("stopped"); // the video we are leaving
        releasePlayer();
        id = videoId;
        lastPlayed = videoId;
        url = null;
        preview = null;
        details = null;
        segments = null;
        ignored = null;
        audioGainDb = 0;
        audioInfo = null;
        infoAudio.setText("");
        started = false;
        wantPlaying = true;
        position = 0;
        duration = 0;
        cancelScrub();
        title.setText("");
        channel.setText("");
        quality.setText("");
        notice.setVisibility(View.GONE);
        showInfo(false);
        showDetails();
        final int mine = ++visibleState;

        api.get("/api/videos/" + id, new Api.Callback() {
            @Override
            public void done(JSONObject video, String error) {
                if (mine != visibleState || isFinishing() || isDestroyed()) return;
                if (error != null || video.isNull("stream")) {
                    fail(error != null ? error : "Not downloaded yet");
                    return;
                }
                title.setText(video.optString("title"));
                channel.setText(video.optString("channel"));
                quality.setText(Ui.quality(video.optJSONObject("media")));
                audioGainDb = video.optDouble("audioGain", 0);
                audioInfo = video.optJSONObject("audio");
                // The level is remembered per channel: the first video of a channel after a different one picks it up.
                volumeChannel = video.optString("channel");
                volume.setLevel(video.isNull("volume") ? 1f : (float) video.optDouble("volume", 1));
                applyPlayerVolume();
                preview = video.optJSONObject("preview");
                nextPreviewCheckAt = video.optBoolean("previewPending") ? now() + 10000 : 0;
                position = (long) (video.optDouble("position", 0) * 1000);
                duration = (long) (video.optDouble("duration", 0) * 1000);
                url = api.absolute(video.optString("stream"));
                if (foreground) preparePlayer();
                showControls();
            }
        });
        api.get("/api/videos/" + id + "/segments", new Api.Callback() {
            @Override
            public void done(JSONObject result, String error) {
                if (mine == visibleState && error == null) segments = result.optJSONArray("segments");
            }
        });
        api.get("/api/videos/" + id + "/details", new Api.Callback() {
            @Override
            public void done(JSONObject result, String error) {
                if (mine != visibleState || error != null) return;
                details = result;
                showDetails();
            }
        });
    }

    private void preparePlayer() {
        if (player != null || url == null) return;
        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory()
                .setDefaultRequestProperties(api.headers(url));
        player = new ExoPlayer.Builder(this,
                // If the preferred decoder fails to start, try the device's others.
                new DefaultRenderersFactory(this).setEnableDecoderFallback(true))
                .setMediaSourceFactory(new DefaultMediaSourceFactory(this).setDataSourceFactory(http))
                .build();
        player.setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(C.USAGE_MEDIA)
                .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
                .build(), true);
        player.setVideoSurfaceView(surface);
        applyAudioGain();
        player.addListener(new Player.Listener() {
            @Override
            public void onAudioSessionIdChanged(int audioSessionId) {
                applyAudioGain();
            }

            @Override
            public void onIsPlayingChanged(boolean isPlaying) {
                if (!isPlaying) return;
                started = true;
                report("playing");
            }

            @Override
            public void onPlayWhenReadyChanged(boolean playWhenReady, int reason) {
                // Also covers pauses we did not ask for, such as another app taking audio focus.
                wantPlaying = playWhenReady;
                playButton.setImageResource(playWhenReady ? R.drawable.ic_pause : R.drawable.ic_play);
                if (!playWhenReady && started && foreground) {
                    position = player.getCurrentPosition();
                    report("paused");
                    showControls();
                }
            }

            @Override
            public void onPlaybackStateChanged(int state) {
                if (state == Player.STATE_READY && player.getDuration() > 0) duration = player.getDuration();
                if (state == Player.STATE_ENDED) ended();
            }

            @Override
            public void onVideoSizeChanged(VideoSize size) {
                fit(size);
            }

            @Override
            public void onTracksChanged(Tracks tracks) {
                for (Tracks.Group group : tracks.getGroups()) {
                    if (group.getType() == C.TRACK_TYPE_VIDEO && !group.isSupported()) {
                        Toast.makeText(PlayerActivity.this, "This TV reports it cannot decode "
                                + quality.getText() + ". Try the 1080p setting and download again.",
                                Toast.LENGTH_LONG).show();
                    }
                }
            }

            @Override
            public void onPlayerError(PlaybackException error) {
                fail("Playback failed (" + error.getErrorCodeName() + ") for " + quality.getText());
            }
        });
        player.setMediaItem(MediaItem.fromUri(url), position);
        player.setPlayWhenReady(wantPlaying);
        playButton.setImageResource(wantPlaying ? R.drawable.ic_pause : R.drawable.ic_play);
        player.prepare();
    }

    /**
     * Normalises loudness so the headphone volume never needs touching between videos.
     * Cuts scale the player's own volume; boosts go through the platform's LoudnessEnhancer,
     * which raises the level without clipping.
     */
    private void applyAudioGain() {
        if (player == null) return;
        releaseEnhancer();
        applyPlayerVolume();
        if (audioGainDb <= 0) {
            showAudioStatus(audioGainDb < 0 ? "lowered by " + db(-audioGainDb) : null);
            return;
        }
        String problem = null;
        try {
            int session = player.getAudioSessionId();
            if (session == C.AUDIO_SESSION_ID_UNSET) {
                problem = "waiting for the audio output";
            } else {
                int millibels = (int) Math.round(audioGainDb * 100);
                enhancer = new LoudnessEnhancer(session);
                enhancer.setTargetGain(millibels);
                enhancer.setEnabled(true);
                if (!enhancer.getEnabled() || Math.abs(enhancer.getTargetGain() - millibels) > 1) {
                    problem = "the TV did not accept the boost";
                }
            }
        } catch (RuntimeException e) {
            problem = "this TV has no usable LoudnessEnhancer effect";
        }
        if (problem == null) {
            showAudioStatus("boosted by " + db(audioGainDb) + " (working)");
        } else {
            releaseEnhancer(); // the video then plays unboosted
            showAudioStatus("NOT boosted, " + problem + ". Wanted +" + db(audioGainDb));
        }
    }

    /** Player volume = the viewer's level x the normalisation cut (boosts are applied by the enhancer). */
    private void applyPlayerVolume() {
        if (player == null) return;
        double cut = audioGainDb < 0 ? Math.pow(10, audioGainDb / 20.0) : 1;
        player.setVolume((float) (volume.level() * cut));
    }

    /** Called when the slider moves: apply now, save shortly after the last change. */
    private void volumeChanged() {
        applyPlayerVolume();
        volumeDirty = true;
        handler.removeCallbacks(saveVolume);
        handler.postDelayed(saveVolume, 800);
    }

    private void flushVolume() {
        handler.removeCallbacks(saveVolume);
        if (!volumeDirty || volumeChannel.isEmpty()) return;
        volumeDirty = false;
        try {
            api.send("PUT", "/api/channel-volume",
                    new JSONObject().put("channel", volumeChannel).put("volume", volume.level()), null);
        } catch (JSONException ignored) {
            // putting a string and a number cannot fail
        }
    }

    private static String db(double value) {
        return String.format(java.util.Locale.US, "%.1f dB", value);
    }

    /** One line in the info panel saying what normalisation is doing to this video. */
    private void showAudioStatus(String action) {
        String text;
        if (audioInfo == null) {
            // Not an error to hide: an older server does not send the audio details.
            text = "Volume normalization: the server did not report it (update the server to 1.3.2 or later)";
        } else if (!audioInfo.optBoolean("enabled")) {
            text = "Volume normalization: off (Settings)";
        } else if (audioInfo.isNull("loudness")) {
            text = "Volume normalization: no loudness measured for this video, played as is";
        } else {
            String level = String.format(java.util.Locale.US, "%.1f LUFS", audioInfo.optDouble("loudness"));
            text = action == null
                    ? "Volume normalization: already at the target level (" + level + ")"
                    : "Volume normalization: " + action + " (video is " + level
                            + ", target " + String.format(java.util.Locale.US, "%.0f", audioInfo.optDouble("target")) + ")";
        }
        infoAudio.setText(text);
    }

    private void releaseEnhancer() {
        if (enhancer == null) return;
        try { enhancer.release(); } catch (RuntimeException ignored) { /* already gone */ }
        enhancer = null;
    }

    private void releasePlayer() {
        if (player == null) return;
        releaseEnhancer();
        player.release();
        player = null;
    }

    /** Letterbox the surface to the video's shape. */
    private void fit(VideoSize size) {
        if (size.width == 0 || size.height == 0 || root.getWidth() == 0) return;
        float aspect = size.width * size.pixelWidthHeightRatio / size.height;
        int width = root.getWidth();
        int height = Math.round(width / aspect);
        if (height > root.getHeight()) {
            height = root.getHeight();
            width = Math.round(height * aspect);
        }
        surface.setLayoutParams(new FrameLayout.LayoutParams(width, height, Gravity.CENTER));
    }

    private void fail(String message) {
        Toast.makeText(this, message, Toast.LENGTH_LONG).show();
        finish();
    }

    private void ended() {
        position = duration;
        if (started) report("stopped");
        started = false; // already reported; onStop or load must not do it again
        playNext(true);
    }

    /** The next downloaded video down the list; after the last one, back to the list. */
    private void playNext(final boolean leaveIfNone) {
        final int mine = visibleState;
        api.get("/api/videos", new Api.Callback() {
            @Override
            public void done(JSONObject result, String error) {
                if (mine != visibleState || isFinishing() || isDestroyed()) return;
                JSONArray videos = result == null ? null : result.optJSONArray("videos");
                boolean passed = false;
                for (int i = 0; videos != null && i < videos.length(); i++) {
                    JSONObject video = videos.optJSONObject(i);
                    if (passed && !video.isNull("stream")) {
                        load(video.optString("id"));
                        return;
                    }
                    passed |= video.optString("id").equals(id);
                }
                if (leaveIfNone) finish();
                else Toast.makeText(PlayerActivity.this, "This is the last video", Toast.LENGTH_SHORT).show();
            }
        });
    }

    // ---- Lifecycle ----

    @Override
    protected void onStart() {
        super.onStart();
        foreground = true;
        preparePlayer();
        handler.post(tick);
    }

    @Override
    protected void onStop() {
        foreground = false;
        handler.removeCallbacks(tick);
        cancelScrub();
        flushVolume();
        if (player != null && started) {
            if (player.getPlaybackState() == Player.STATE_READY) position = player.getCurrentPosition();
            report("stopped");
        }
        wantPlaying = false; // come back paused
        releasePlayer();
        super.onStop();
    }

    // ---- Playback ----

    private static long now() {
        return android.os.SystemClock.uptimeMillis();
    }

    private void report(String state) {
        nextReportAt = now() + 10000;
        api.report(id, (int) position, state);
    }

    private void setPlaying(boolean play) {
        if (player == null) return;
        player.setPlayWhenReady(play); // the listener reports it
        showControls();
    }

    private JSONObject segmentAt(long time) {
        for (int i = 0; segments != null && i < segments.length(); i++) {
            JSONObject s = segments.optJSONObject(i);
            if (time >= s.optDouble("start") * 1000 && time < s.optDouble("end") * 1000 - 300) return s;
        }
        return null;
    }

    private void seek(long target) {
        if (player == null) return;
        ignored = segmentAt(target); // deliberately seeking into a segment means "show me"
        position = target;
        player.seekTo(target);
        started = true;
        report(wantPlaying ? "playing" : "paused");
    }

    private void skipSegments() {
        JSONObject segment = segmentAt(position);
        if (segment == null) {
            ignored = null;
        } else if (player.isPlaying() && (ignored == null || ignored.optDouble("start") != segment.optDouble("start"))) {
            position = Math.min((long) (segment.optDouble("end") * 1000), duration);
            player.seekTo(position);
            notice.setText("Skipped: " + Ui.categoryLabel(segment.optString("category")));
            notice.setVisibility(View.VISIBLE);
            noticeUntil = now() + 4000;
        }
    }

    private void update() {
        long buffered = 0;
        if (player != null && player.getPlaybackState() == Player.STATE_READY) {
            position = player.getCurrentPosition();
            buffered = player.getBufferedPosition();
            skipSegments();
            if (player.isPlaying() && now() >= nextReportAt) report("playing");
        }
        if (now() > noticeUntil) notice.setVisibility(View.GONE);
        if (nextPreviewCheckAt > 0 && now() >= nextPreviewCheckAt) checkPreview();

        if (overlay.getVisibility() != View.VISIBLE) return;
        if (wantPlaying && scrubTarget < 0 && now() >= hideAt) {
            overlay.setVisibility(View.INVISIBLE);
            return;
        }
        draw(buffered);
    }

    private void draw(long buffered) {
        long shown = scrubTarget >= 0 ? scrubTarget : position;
        timeline.set(shown, buffered, duration, segments);
        times.setText(Ui.time((int) (shown / 1000)) + " / " + Ui.time((int) (duration / 1000)));
        if (scrubTarget >= 0) {
            // Keep the preview centred over the knob, without leaving the screen.
            float left = timeline.x(shown) - previewView.getWidth() / 2f;
            previewView.setTranslationX(Math.max(0, Math.min(left, previewRow.getWidth() - previewView.getWidth())));
        }
    }

    // ---- Seeking with preview ----

    private void scrub(int direction, int repeats) {
        if (player == null || duration <= 0) return;
        // Holding the button moves faster the longer it is held.
        long step = SKIP_MS * (repeats > 20 ? 6 : repeats > 8 ? 3 : 1);
        long from = scrubTarget >= 0 ? scrubTarget : position;
        scrubTarget = Math.max(0, Math.min(duration - 1000, from + direction * step));
        handler.removeCallbacks(commit);
        handler.postDelayed(commit, COMMIT_MS);
        showControls();
        timeline.requestFocus();
        updatePreview();
        draw(player.getBufferedPosition());
    }

    private void commitScrub() {
        handler.removeCallbacks(commit);
        if (scrubTarget < 0) return;
        long target = scrubTarget;
        cancelScrub();
        seek(target);
        showControls();
    }

    private void cancelScrub() {
        handler.removeCallbacks(commit);
        scrubTarget = -1;
        previewView.setVisibility(View.INVISIBLE);
    }

    /** Cuts one frame out of the server's sprite sheets, whatever layout they were made with. */
    private void updatePreview() {
        if (preview == null) return;
        JSONArray urls = preview.optJSONArray("urls");
        if (urls == null || urls.length() == 0) return;
        final int cols = preview.optInt("cols");
        final int per = cols * preview.optInt("rows");
        final int width = preview.optInt("width");
        final int height = preview.optInt("height");
        int interval = preview.optInt("interval");
        if (per <= 0 || interval <= 0) return;
        int count = preview.optInt("count", per * urls.length());
        final int index = (int) Math.max(0, Math.min(scrubTarget / 1000 / interval, count - 1));
        final long wanted = scrubTarget;
        api.bitmap(urls.optString(index / per), new Api.BitmapCallback() {
            @Override
            public void done(Bitmap sheet) {
                if (scrubTarget != wanted) return;
                int x = index % per % cols * width;
                int y = index % per / cols * height;
                if (x + width > sheet.getWidth() || y + height > sheet.getHeight()) return;
                previewView.setImageBitmap(Bitmap.createBitmap(sheet, x, y, width, height));
                previewView.setVisibility(View.VISIBLE);
            }
        });
    }

    /** Previews may still be in the making when playback starts. */
    private void checkPreview() {
        nextPreviewCheckAt = now() + 10000;
        final int mine = visibleState;
        api.get("/api/videos/" + id, new Api.Callback() {
            @Override
            public void done(JSONObject video, String error) {
                if (mine != visibleState || error != null) return;
                preview = video.optJSONObject("preview");
                if (!video.optBoolean("previewPending")) nextPreviewCheckAt = 0;
            }
        });
    }

    // ---- Information and likes ----

    private void showDetails() {
        boolean known = details != null && details.has("liked");
        boolean liked = known && details.optBoolean("liked");
        likeButton.setImageTintList(ColorStateList.valueOf(liked ? Ui.ACCENT : Color.WHITE));
        likeButton.setContentDescription(liked ? "Remove like" : "Like");
        String count = "";
        if (known && !details.isNull("likes")) count = compact(details.optLong("likes"));
        likes.setText(count);

        infoChannel.setText(details == null ? "" : details.optString("channelName"));
        api.into(channelIcon, details == null || details.isNull("channelIcon") ? "" : details.optString("channelIcon"));
        String stats = "";
        if (details != null) {
            if (!details.isNull("views")) {
                stats = java.text.NumberFormat.getInstance().format(details.optLong("views")) + " views";
            }
            if (!count.isEmpty()) stats += "  ·  " + count + " likes";
            String date = details.isNull("publishedAt") ? "" : details.optString("publishedAt");
            if (date.length() >= 10) stats += "  ·  " + date.substring(0, 10);
            if (details.has("error")) stats = details.optString("error");
        }
        infoStats.setText(stats);
        infoText.setText(details == null ? "Loading…" : details.optString("description"));
    }

    private static String compact(long n) {
        if (n >= 1000000) return new java.text.DecimalFormat("0.#").format(n / 1e6) + "M";
        if (n >= 1000) return new java.text.DecimalFormat("0.#").format(n / 1e3) + "K";
        return String.valueOf(n);
    }

    private void toggleLike() {
        if (details == null || !details.has("liked")) {
            Toast.makeText(this, "Like is not available right now", Toast.LENGTH_SHORT).show();
            return;
        }
        final int mine = visibleState;
        likeButton.setEnabled(false);
        try {
            api.send("POST", "/api/videos/" + id + "/like",
                    new JSONObject().put("liked", !details.optBoolean("liked")), new Api.Callback() {
                        @Override
                        public void done(JSONObject result, String error) {
                            likeButton.setEnabled(true);
                            if (error != null) {
                                Toast.makeText(PlayerActivity.this, error, Toast.LENGTH_LONG).show();
                            } else if (mine == visibleState) {
                                details = result;
                                showDetails();
                            }
                        }
                    });
        } catch (JSONException ignoredError) {
            likeButton.setEnabled(true);
        }
    }

    private void showInfo(boolean show) {
        infoPanel.setVisibility(show ? View.VISIBLE : View.GONE);
        if (show) {
            infoPanel.scrollTo(0, 0);
            infoPanel.requestFocus();
        }
    }

    // ---- Remote control ----

    private void showControls() {
        hideAt = now() + HIDE_MS;
        if (overlay.getVisibility() != View.VISIBLE) {
            overlay.setVisibility(View.VISIBLE);
            timeline.requestFocus();
        }
        draw(player == null ? 0 : player.getBufferedPosition());
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int code = event.getKeyCode();
        boolean down = event.getAction() == KeyEvent.ACTION_DOWN;
        boolean first = down && event.getRepeatCount() == 0;

        // Dedicated media keys work whatever is on screen.
        switch (code) {
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
                if (first) setPlaying(!wantPlaying);
                return true;
            case KeyEvent.KEYCODE_MEDIA_PLAY:
                if (first) setPlaying(true);
                return true;
            case KeyEvent.KEYCODE_MEDIA_PAUSE:
                if (first) setPlaying(false);
                return true;
            case KeyEvent.KEYCODE_MEDIA_STOP:
                if (first) finish();
                return true;
            case KeyEvent.KEYCODE_MEDIA_NEXT:
                if (first) playNext(false);
                return true;
            case KeyEvent.KEYCODE_MEDIA_REWIND:
                if (down) scrub(-1, event.getRepeatCount());
                return true;
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD:
                if (down) scrub(1, event.getRepeatCount());
                return true;
            default:
                break;
        }

        boolean dpad = code == KeyEvent.KEYCODE_DPAD_LEFT || code == KeyEvent.KEYCODE_DPAD_RIGHT
                || code == KeyEvent.KEYCODE_DPAD_UP || code == KeyEvent.KEYCODE_DPAD_DOWN
                || code == KeyEvent.KEYCODE_DPAD_CENTER || code == KeyEvent.KEYCODE_ENTER;

        if (infoPanel.getVisibility() == View.VISIBLE) {
            if (code == KeyEvent.KEYCODE_BACK) {
                if (!down) {
                    showInfo(false);
                    showControls();
                    timeline.requestFocus();
                }
                return true;
            }
            if (down && code == KeyEvent.KEYCODE_DPAD_UP) infoPanel.smoothScrollBy(0, -Ui.dp(this, 120));
            if (down && code == KeyEvent.KEYCODE_DPAD_DOWN) infoPanel.smoothScrollBy(0, Ui.dp(this, 120));
            return dpad || super.dispatchKeyEvent(event);
        }

        if (code == KeyEvent.KEYCODE_BACK && volume.adjusting()) {
            if (!down) volume.setAdjusting(false); // Back first ends adjusting
            return true;
        }
        if (code == KeyEvent.KEYCODE_BACK) {
            // Act on release, so the same press cannot both close the controls and leave.
            if (scrubTarget >= 0) {
                if (!down) cancelScrub();
                return true;
            }
            if (overlay.getVisibility() == View.VISIBLE) {
                if (!down) overlay.setVisibility(View.INVISIBLE);
                return true;
            }
            return super.dispatchKeyEvent(event);
        }
        if (!dpad) return super.dispatchKeyEvent(event);

        boolean hidden = overlay.getVisibility() != View.VISIBLE;
        if (down) hideAt = now() + HIDE_MS;
        if (hidden || timeline.isFocused()) {
            if (code == KeyEvent.KEYCODE_DPAD_LEFT || code == KeyEvent.KEYCODE_DPAD_RIGHT) {
                if (down) scrub(code == KeyEvent.KEYCODE_DPAD_LEFT ? -1 : 1, event.getRepeatCount());
            } else if (code == KeyEvent.KEYCODE_DPAD_CENTER || code == KeyEvent.KEYCODE_ENTER) {
                if (first) {
                    if (scrubTarget >= 0) commitScrub();
                    else setPlaying(!wantPlaying);
                }
            } else if (first) {
                if (!hidden && code == KeyEvent.KEYCODE_DPAD_DOWN) playButton.requestFocus();
                showControls();
            }
            return true;
        }
        if (volume.isFocused()) {
            if (volume.adjusting()) {
                if (code == KeyEvent.KEYCODE_DPAD_LEFT || code == KeyEvent.KEYCODE_DPAD_RIGHT) {
                    if (down && volume.nudge(code == KeyEvent.KEYCODE_DPAD_LEFT ? -1 : 1)) volumeChanged();
                } else if (first) {
                    volume.setAdjusting(false); // OK, Up or Down finish adjusting
                }
                return true;
            }
            if (code == KeyEvent.KEYCODE_DPAD_CENTER || code == KeyEvent.KEYCODE_ENTER) {
                if (first) volume.setAdjusting(true);
                return true;
            }
        }
        if (code == KeyEvent.KEYCODE_DPAD_UP) {
            if (first) timeline.requestFocus();
            return true;
        }
        return super.dispatchKeyEvent(event); // move between, and press, the buttons
    }
}
