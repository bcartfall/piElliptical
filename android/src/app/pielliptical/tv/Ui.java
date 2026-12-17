package app.pielliptical.tv;

import android.content.Context;
import android.graphics.Color;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/** Views are built in code; these keep that short. */
final class Ui {
    static final int INK = Color.rgb(13, 16, 20);
    static final int PANEL = Color.rgb(23, 28, 35);
    static final int MUTED = Color.rgb(147, 160, 176);
    static final int ACCENT = Color.rgb(198, 244, 50);

    static int dp(Context c, int value) {
        return Math.round(value * c.getResources().getDisplayMetrics().density);
    }

    static TextView text(Context c, String value, float size, int color) {
        TextView v = new TextView(c);
        v.setText(value);
        v.setTextSize(size);
        v.setTextColor(color);
        return v;
    }

    static Button button(Context c, String label) {
        Button b = new Button(c);
        b.setText(label);
        b.setAllCaps(false);
        return b;
    }

    static LinearLayout column(Context c) {
        LinearLayout l = new LinearLayout(c);
        l.setOrientation(LinearLayout.VERTICAL);
        return l;
    }

    static LinearLayout row(Context c) {
        return new LinearLayout(c);
    }

    static LinearLayout.LayoutParams params(int width, int height) {
        return new LinearLayout.LayoutParams(width, height);
    }

    private static final String[][] CATEGORIES = {
            {"sponsor", "Sponsor", "#00d400"},
            {"selfpromo", "Self-promotion", "#ffff00"},
            {"interaction", "Like and subscribe reminder", "#cc00ff"},
            {"intro", "Intro", "#00ffff"},
            {"outro", "Outro", "#0202ed"},
            {"preview", "Preview or recap", "#008fd6"},
            {"music_offtopic", "Non-music part of a music video", "#ff9900"},
            {"filler", "Filler tangent", "#7300ff"},
    };

    static String categoryLabel(String id) {
        for (String[] c : CATEGORIES) if (c[0].equals(id)) return c[1];
        return id;
    }

    static int categoryColor(String id) {
        for (String[] c : CATEGORIES) if (c[0].equals(id)) return Color.parseColor(c[2]);
        return ACCENT;
    }

    /** Height/fps/codec/bitrate, e.g. 1080p/60/AV01.0.09M.08/3M */
    static String quality(org.json.JSONObject media) {
        if (media == null) return "";
        java.util.List<String> parts = new java.util.ArrayList<String>();
        if (media.optInt("height") > 0) parts.add(media.optInt("height") + "p");
        if (media.optInt("fps") > 0) parts.add(String.valueOf(media.optInt("fps")));
        String codec = media.isNull("codec") ? "" : media.optString("codec");
        if (!codec.isEmpty()) parts.add(codec.toUpperCase(java.util.Locale.US));
        double rate = media.optDouble("bitrate", 0);
        if (rate >= 1e6) {
            parts.add(new java.text.DecimalFormat("0.#").format(rate / 1e6) + "M");
        } else if (rate > 0) {
            parts.add(Math.round(rate / 1000) + "K");
        }
        return android.text.TextUtils.join("/", parts);
    }

    static final int MATCH = ViewGroup.LayoutParams.MATCH_PARENT;
    static final int WRAP = ViewGroup.LayoutParams.WRAP_CONTENT;

    static String time(int seconds) {
        int s = Math.max(0, seconds);
        return s >= 3600
                ? String.format(java.util.Locale.US, "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60)
                : String.format(java.util.Locale.US, "%d:%02d", s / 60, s % 60);
    }
}
