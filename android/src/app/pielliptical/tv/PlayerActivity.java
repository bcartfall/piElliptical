package app.pielliptical.tv;

import android.app.Activity;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;
import android.widget.VideoView;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Remote: OK or Play/Pause toggles, Left/Right (or Rewind/Fast-forward) picks a new time with a
 * preview and jumps after a short pause, Up/Down shows the controls, Back cancels or leaves.
 */
public class PlayerActivity extends Activity {
    private static final int SKIP_MS = 10000;
    private static final int COMMIT_MS = 900;
    private static final int REPORT_EVERY_TICKS = 40; // 40 x 250 ms = 10 s

    private final Handler handler = new Handler();
    private Api api;
    private String id;
    private VideoView video;
    private LinearLayout overlay;
    private ImageView previewView;
    private ProgressBar bar;
    private TextView times;
    private TextView title;
    private JSONObject preview;

    private boolean prepared;
    private boolean started; // never report before real playback, or we would overwrite the saved place
    private boolean wantPlaying = true;
    private int position; // ms, last known good
    private int duration; // ms
    private int scrubTarget = -1;
    private int ticks;
    private long overlayUntil;

    private final Runnable commit = new Runnable() {
        @Override
        public void run() {
            commitScrub();
        }
    };

    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            if (prepared && video.isPlaying()) {
                position = video.getCurrentPosition();
                started = true;
                if (++ticks >= REPORT_EVERY_TICKS) report("playing");
            }
            boolean show = !wantPlaying || scrubTarget >= 0 || System.currentTimeMillis() < overlayUntil;
            overlay.setVisibility(show ? View.VISIBLE : View.GONE);
            if (show) draw();
            handler.postDelayed(this, 250);
        }
    };

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        api = new Api(this);
        id = getIntent().getStringExtra("id");
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        video = new VideoView(this);
        video.setFocusable(false);
        video.setFocusableInTouchMode(false);
        root.addView(video, new FrameLayout.LayoutParams(Ui.MATCH, Ui.MATCH, Gravity.CENTER));

        overlay = Ui.column(this);
        overlay.setBackgroundColor(Color.argb(200, 13, 16, 20));
        overlay.setPadding(Ui.dp(this, 48), Ui.dp(this, 12), Ui.dp(this, 48), Ui.dp(this, 27));
        previewView = new ImageView(this);
        previewView.setScaleType(ImageView.ScaleType.FIT_CENTER);
        previewView.setVisibility(View.GONE);
        overlay.addView(previewView, Ui.params(Ui.dp(this, 240), Ui.dp(this, 135)));
        title = Ui.text(this, "", 20, Color.WHITE);
        title.setMaxLines(1);
        overlay.addView(title);
        bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(1000);
        bar.setProgressTintList(ColorStateList.valueOf(Ui.ACCENT));
        overlay.addView(bar, Ui.params(Ui.MATCH, Ui.dp(this, 16)));
        times = Ui.text(this, "", 16, Ui.MUTED);
        overlay.addView(times);
        root.addView(overlay, new FrameLayout.LayoutParams(Ui.MATCH, Ui.WRAP, Gravity.BOTTOM));
        setContentView(root);

        video.setOnPreparedListener(new MediaPlayer.OnPreparedListener() {
            @Override
            public void onPrepared(MediaPlayer mp) {
                prepared = true;
                duration = video.getDuration();
                if (position > 0) video.seekTo(position);
                if (wantPlaying) video.start();
                showOverlay();
            }
        });
        video.setOnCompletionListener(new MediaPlayer.OnCompletionListener() {
            @Override
            public void onCompletion(MediaPlayer mp) {
                if (!prepared) return;
                position = duration;
                finish(); // onStop reports the end position
            }
        });
        video.setOnErrorListener(new MediaPlayer.OnErrorListener() {
            @Override
            public boolean onError(MediaPlayer mp, int what, int extra) {
                prepared = false;
                Toast.makeText(PlayerActivity.this,
                        "Cannot play this video. If it is 4K, try the 1080p setting and download it again.",
                        Toast.LENGTH_LONG).show();
                finish();
                return true;
            }
        });

        api.get("/api/videos/" + id, new Api.Callback() {
            @Override
            public void done(JSONObject result, String error) {
                if (isFinishing() || isDestroyed()) return;
                if (error != null || result.isNull("stream")) {
                    Toast.makeText(PlayerActivity.this, error != null ? error : "Not downloaded yet", Toast.LENGTH_LONG).show();
                    finish();
                    return;
                }
                title.setText(result.optString("title"));
                preview = result.optJSONObject("preview");
                position = (int) (result.optDouble("position", 0) * 1000);
                duration = (int) (result.optDouble("duration", 0) * 1000);
                String url = api.absolute(result.optString("stream"));
                video.setVideoURI(Uri.parse(url), api.headers(url));
            }
        });
    }

    @Override
    protected void onStart() {
        super.onStart();
        // Coming back from Home: the surface is recreated and onPrepared seeks to `position`.
        video.resume();
        handler.post(tick);
    }

    @Override
    protected void onStop() {
        handler.removeCallbacks(tick);
        handler.removeCallbacks(commit);
        scrubTarget = -1;
        wantPlaying = false;
        if (started) report("stopped");
        prepared = false;
        video.suspend();
        super.onStop();
    }

    @Override
    protected void onPause() {
        if (prepared && video.isPlaying()) {
            position = video.getCurrentPosition();
            video.pause();
            wantPlaying = false;
        }
        super.onPause();
    }

    private void report(String state) {
        ticks = 0;
        api.report(id, position, state);
    }

    private void showOverlay() {
        overlayUntil = System.currentTimeMillis() + 4000;
    }

    private void setPlaying(boolean play) {
        if (!prepared) return;
        wantPlaying = play;
        if (play) {
            video.start();
            started = true;
            report("playing");
        } else {
            position = video.getCurrentPosition();
            video.pause();
            report("paused");
        }
        showOverlay();
    }

    private void scrub(int direction, int repeats) {
        if (!prepared) return;
        // Holding the button moves faster the longer it is held.
        int step = SKIP_MS * (repeats > 20 ? 6 : repeats > 8 ? 3 : 1);
        int from = scrubTarget >= 0 ? scrubTarget : video.getCurrentPosition();
        scrubTarget = Math.max(0, Math.min(duration - 1000, from + direction * step));
        handler.removeCallbacks(commit);
        handler.postDelayed(commit, COMMIT_MS);
        showOverlay();
        updatePreview();
        draw();
        overlay.setVisibility(View.VISIBLE);
    }

    private void commitScrub() {
        handler.removeCallbacks(commit);
        if (scrubTarget < 0 || !prepared) return;
        position = scrubTarget;
        scrubTarget = -1;
        previewView.setVisibility(View.GONE);
        video.seekTo(position);
        started = true;
        report(wantPlaying ? "playing" : "paused");
        showOverlay();
    }

    private void cancelScrub() {
        handler.removeCallbacks(commit);
        scrubTarget = -1;
        previewView.setVisibility(View.GONE);
    }

    private void draw() {
        int shown = scrubTarget >= 0 ? scrubTarget : position;
        bar.setProgress(duration > 0 ? (int) (shown * 1000L / duration) : 0);
        String state = scrubTarget >= 0 ? "Go to " : wantPlaying ? "" : "Paused  ";
        times.setText(state + Ui.time(shown / 1000) + " / " + Ui.time(duration / 1000));
    }

    /** Cuts one frame out of the server's thumbnail sprite sheets. */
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
        final int index = Math.min(scrubTarget / 1000 / interval, per * urls.length() - 1);
        final int wanted = scrubTarget;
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

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int code = event.getKeyCode();
        boolean down = event.getAction() == KeyEvent.ACTION_DOWN;
        boolean first = down && event.getRepeatCount() == 0;
        switch (code) {
            case KeyEvent.KEYCODE_DPAD_LEFT:
            case KeyEvent.KEYCODE_MEDIA_REWIND:
                if (down) scrub(-1, event.getRepeatCount());
                return true;
            case KeyEvent.KEYCODE_DPAD_RIGHT:
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD:
                if (down) scrub(1, event.getRepeatCount());
                return true;
            case KeyEvent.KEYCODE_DPAD_CENTER:
            case KeyEvent.KEYCODE_ENTER:
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
                if (first) {
                    if (scrubTarget >= 0) commitScrub();
                    else setPlaying(!wantPlaying);
                }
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
            case KeyEvent.KEYCODE_DPAD_UP:
            case KeyEvent.KEYCODE_DPAD_DOWN:
                if (first) showOverlay();
                return true;
            case KeyEvent.KEYCODE_BACK:
                if (scrubTarget >= 0) {
                    if (first) cancelScrub();
                    return true;
                }
                return super.dispatchKeyEvent(event);
            default:
                return super.dispatchKeyEvent(event);
        }
    }
}
