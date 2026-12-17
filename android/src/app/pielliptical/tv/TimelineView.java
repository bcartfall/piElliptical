package app.pielliptical.tv;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.view.View;

import org.json.JSONArray;
import org.json.JSONObject;

/** YouTube-style progress bar: buffered, played, SponsorBlock segments and a knob. */
final class TimelineView extends View {
    private static final int RED = Color.rgb(255, 0, 51);
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private long duration;
    private long position;
    private long buffered;
    private JSONArray segments;

    TimelineView(Context context) {
        super(context);
        setFocusable(true);
    }

    void set(long position, long buffered, long duration, JSONArray segments) {
        this.position = position;
        this.buffered = buffered;
        this.duration = duration;
        this.segments = segments;
        invalidate();
    }

    /** Where `time` falls, in pixels from this view's left edge. */
    float x(long time) {
        float pad = Ui.dp(getContext(), 8);
        float fraction = duration > 0 ? Math.min(1f, Math.max(0f, time / (float) duration)) : 0;
        return pad + fraction * (getWidth() - 2 * pad);
    }

    private void span(Canvas canvas, long from, long to, float half, int color) {
        paint.setColor(color);
        float y = getHeight() / 2f;
        canvas.drawRect(x(from), y - half, x(to), y + half, paint);
    }

    @Override
    protected void onDraw(Canvas canvas) {
        float half = Ui.dp(getContext(), isFocused() ? 3 : 2);
        span(canvas, 0, duration, half, Color.argb(70, 255, 255, 255));
        span(canvas, 0, buffered, half, Color.argb(110, 255, 255, 255));
        span(canvas, 0, position, half, RED);
        for (int i = 0; segments != null && i < segments.length(); i++) {
            JSONObject s = segments.optJSONObject(i);
            span(canvas, (long) (s.optDouble("start") * 1000), (long) (s.optDouble("end") * 1000),
                    half, Ui.categoryColor(s.optString("category")));
        }
        paint.setColor(RED);
        canvas.drawCircle(x(position), getHeight() / 2f, Ui.dp(getContext(), isFocused() ? 8 : 5), paint);
    }
}
