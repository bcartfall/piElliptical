package app.pielliptical.tv;

import android.app.Activity;
import android.graphics.Color;
import android.os.Bundle;
import android.text.InputType;
import android.view.View;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.HashSet;
import java.util.Set;

/** Server address, and the server-wide maximum download quality. */
public class SettingsActivity extends Activity {
    private Api api;
    private EditText url;
    private EditText password;
    private TextView info;
    private Button hd;
    private Button uhd;
    private LinearLayout categories;
    private CheckBox normalize;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        api = new Api(this);
        LinearLayout root = Ui.column(this);
        root.setPadding(Ui.dp(this, 48), Ui.dp(this, 27), Ui.dp(this, 48), Ui.dp(this, 27));
        root.addView(Ui.text(this, "Settings", 26, Ui.ACCENT));
        root.addView(Ui.text(this, "piElliptical v" + version(), 14, Ui.MUTED));
        root.addView(Ui.text(this, "piElliptical " + appVersion(), 15, Ui.MUTED));

        root.addView(Ui.text(this, "Server address", 16, Color.WHITE));
        url = field("192.168.1.10:8080", api.server(), InputType.TYPE_TEXT_VARIATION_URI);
        root.addView(url);
        root.addView(Ui.text(this, "Password (only if the server has one)", 16, Color.WHITE));
        password = field("", api.password(), InputType.TYPE_TEXT_VARIATION_PASSWORD);
        root.addView(password);
        Button save = Ui.button(this, "Save and connect");
        save.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                api.save(url.getText().toString(), password.getText().toString());
                url.setText(api.server());
                load();
            }
        });
        root.addView(save, Ui.params(Ui.WRAP, Ui.WRAP));

        root.addView(Ui.text(this, "Maximum quality", 16, Color.WHITE));
        LinearLayout row = Ui.row(this);
        hd = quality("1080p");
        uhd = quality("4k");
        row.addView(hd);
        row.addView(uhd);
        root.addView(row);

        normalize = new CheckBox(this);
        normalize.setText("Normalize volume (same loudness for every video)");
        normalize.setTextColor(Color.WHITE);
        normalize.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                try {
                    api.send("PUT", "/api/settings", new JSONObject().put("normalizeAudio", normalize.isChecked()), show());
                } catch (JSONException ignored) {
                    // putting a boolean cannot fail
                }
            }
        });
        root.addView(normalize);

        root.addView(Ui.text(this, "SponsorBlock: skip these parts (data from sponsor.ajay.app)", 16, Color.WHITE));
        categories = Ui.column(this);
        root.addView(categories);

        info = Ui.text(this, "", 15, Ui.MUTED);
        root.addView(info);

        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(Ui.INK);
        scroll.addView(root);
        setContentView(scroll);
        if (!api.server().isEmpty()) load();
    }

    private String appVersion() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (Exception e) {
            return "";
        }
    }

    private String version() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (android.content.pm.PackageManager.NameNotFoundException e) {
            return "?";
        }
    }

    /** Whether the TV lists the LoudnessEnhancer effect (the player's info panel shows whether it actually worked). */
    private static boolean boostListed() {
        try {
            java.util.UUID wanted = java.util.UUID.fromString("fe3199be-aed0-413f-87bb-11260eb63cf1");
            android.media.audiofx.AudioEffect.Descriptor[] all = android.media.audiofx.AudioEffect.queryEffects();
            if (all != null) for (android.media.audiofx.AudioEffect.Descriptor d : all) if (wanted.equals(d.type)) return true;
        } catch (RuntimeException e) {
            // treated as not listed
        }
        return false;
    }

    private EditText field(String hint, String value, int variation) {
        EditText e = new EditText(this);
        e.setSingleLine();
        e.setHint(hint);
        e.setText(value);
        e.setInputType(InputType.TYPE_CLASS_TEXT | variation);
        return e;
    }

    private Button quality(final String value) {
        Button b = Ui.button(this, value.equals("4k") ? "4K" : value);
        b.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                try {
                    api.send("PUT", "/api/settings", new JSONObject().put("maxQuality", value), show());
                } catch (JSONException ignored) {
                    // putting a string cannot fail
                }
            }
        });
        return b;
    }

    private void load() {
        info.setText("Connecting…");
        api.get("/api/settings", show());
    }

    private Api.Callback show() {
        return new Api.Callback() {
            @Override
            public void done(JSONObject s, String error) {
                if (error != null) {
                    info.setText(error);
                    return;
                }
                String max = s.optString("maxQuality");
                hd.setText(max.equals("1080p") ? "✓ 1080p" : "1080p");
                uhd.setText(max.equals("4k") ? "✓ 4K" : "4K");
                normalize.setChecked(s.optBoolean("normalizeAudio", true));
                showCategories(s.optJSONArray("allSponsorCategories"), s.optJSONArray("sponsorCategories"));
                JSONObject youtube = s.optJSONObject("youtube");
                JSONObject ytdlp = s.optJSONObject("ytdlp");
                JSONObject history = s.optJSONObject("history");
                JSONObject sync = s.optJSONObject("sync");
                String text = "Connected to server" + (s.isNull("version") || !s.has("version") ? " (version unknown, older than 1.3.2)" : " " + s.optString("version"))
                        + ".\nYouTube account: "
                        + (youtube != null && youtube.optBoolean("connected") ? "connected" : "not connected (set up in the web page)")
                        + "\nWatch history sync: " + (history != null && history.optBoolean("connected") ? "connected"
                        : s.optBoolean("cookies") ? "using cookies (connect watch history in the web page)" : "not connected (set up in the web page)")
                        + "\nVolume boost: " + (boostListed() ? "this TV supports it" : "this TV does not list the audio effect, so quiet videos will not be boosted (louder ones are still lowered)")
                        + "\nyt-dlp: " + (ytdlp == null ? "?" : ytdlp.optString("version"));
                if (sync != null && !sync.isNull("error")) text += "\nLast sync failed: " + sync.optString("error");
                info.setText(text);
            }
        };
    }

    /** Built once from the server's list, then only the ticks are updated, so focus stays put. */
    private void showCategories(JSONArray all, JSONArray chosen) {
        if (all == null || chosen == null) return;
        Set<String> on = new HashSet<String>();
        for (int i = 0; i < chosen.length(); i++) on.add(chosen.optString(i));
        if (categories.getChildCount() == 0) {
            for (int i = 0; i < all.length(); i++) {
                CheckBox box = new CheckBox(this);
                box.setText(Ui.categoryLabel(all.optString(i)));
                box.setTextColor(Ui.categoryColor(all.optString(i)));
                box.setTag(all.optString(i));
                box.setOnClickListener(new View.OnClickListener() {
                    @Override
                    public void onClick(View v) {
                        saveCategories();
                    }
                });
                categories.addView(box);
            }
        }
        for (int i = 0; i < categories.getChildCount(); i++) {
            CheckBox box = (CheckBox) categories.getChildAt(i);
            box.setChecked(on.contains((String) box.getTag()));
        }
    }

    private void saveCategories() {
        JSONArray chosen = new JSONArray();
        for (int i = 0; i < categories.getChildCount(); i++) {
            CheckBox box = (CheckBox) categories.getChildAt(i);
            if (box.isChecked()) chosen.put(box.getTag());
        }
        try {
            api.send("PUT", "/api/settings", new JSONObject().put("sponsorCategories", chosen), show());
        } catch (JSONException ignored) {
            // putting an array cannot fail
        }
    }
}
