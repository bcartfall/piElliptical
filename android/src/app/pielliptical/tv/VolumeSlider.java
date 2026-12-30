package app.pielliptical.tv;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.view.View;

/**
 * Volume slider for the remote: focus it, press OK to start adjusting, Left/Right change the level,
 * OK or Back finish. (Left/Right otherwise move focus, so adjusting is a separate mode.)
 */
final class VolumeSlider extends View {
    static final float STEP = 0.05f;
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private float level = 1f;
    private boolean adjusting;

    VolumeSlider(Context context) {
        super(context);
        setFocusable(true);
        setContentDescription("Volume");
        paint.setTextSize(Ui.dp(context, 14));
        paint.setTypeface(android.graphics.Typeface.MONOSPACE);
    }

    float level() {
        return level;
    }

    void setLevel(float value) {
        level = Math.max(0f, Math.min(1f, Math.round(value * 100) / 100f));
        invalidate();
    }

    boolean adjusting() {
        return adjusting;
    }

    void setAdjusting(boolean on) {
        adjusting = on;
        invalidate();
    }

    /** Change by whole steps; returns whether the level moved. */
    boolean nudge(int direction) {
        float before = level;
        setLevel(Math.round(level / STEP) * STEP + direction * STEP);
        return level != before;
    }

    @Override
    protected void onDraw(Canvas canvas) {
        Context c = getContext();
        int accent = adjusting ? Ui.ACCENT : Color.WHITE;
        float pad = Ui.dp(c, 8);
        float labelWidth = Ui.dp(c, 44);
        float left = pad;
        float right = getWidth() - pad - labelWidth;
        float y = getHeight() / 2f;
        float half = Ui.dp(c, isFocused() ? 3 : 2);

        paint.setColor(Color.argb(70, 255, 255, 255));
        canvas.drawRect(left, y - half, right, y + half, paint);
        float x = left + level * (right - left);
        paint.setColor(accent);
        canvas.drawRect(left, y - half, x, y + half, paint);
        canvas.drawCircle(x, y, Ui.dp(c, adjusting ? 9 : isFocused() ? 7 : 5), paint);

        paint.setColor(isFocused() ? accent : Color.LTGRAY);
        String text = Math.round(level * 100) + "%";
        canvas.drawText(text, right + Ui.dp(c, 10), y + paint.getTextSize() / 3f, paint);
    }
}
