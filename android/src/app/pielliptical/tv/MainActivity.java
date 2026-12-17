package app.pielliptical.tv;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.text.InputType;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.widget.AdapterView;
import android.widget.BaseAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/** The video list. OK plays; hold OK (or press Menu) to reorder, remove or re-download. */
public class MainActivity extends Activity {
    private final List<JSONObject> videos = new ArrayList<JSONObject>();
    private final Handler handler = new Handler();
    private final Adapter adapter = new Adapter();
    private Api api;
    private ListView list;
    private TextView status;
    private boolean visible;
    private String highlight; // video to select once the list is on screen
    private boolean chooseStart = true; // only once per launch
    private int generation; // drops replies from before the latest change

    private final Runnable poll = new Runnable() {
        @Override
        public void run() {
            refresh();
        }
    };

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        api = new Api(this);

        LinearLayout root = Ui.column(this);
        root.setBackgroundColor(Ui.INK);
        root.setPadding(Ui.dp(this, 48), Ui.dp(this, 27), Ui.dp(this, 48), Ui.dp(this, 16));

        LinearLayout header = Ui.row(this);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.addView(Ui.text(this, "piElliptical", 26, Ui.ACCENT), new LinearLayout.LayoutParams(0, Ui.WRAP, 1));
        Button add = Ui.button(this, "Add video");
        add.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                addVideo();
            }
        });
        Button settings = Ui.button(this, "Settings");
        settings.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startActivity(new Intent(MainActivity.this, SettingsActivity.class));
            }
        });
        header.addView(add);
        header.addView(settings);
        root.addView(header);

        status = Ui.text(this, "Loading…", 14, Ui.MUTED);
        status.setPadding(0, Ui.dp(this, 4), 0, Ui.dp(this, 8));
        root.addView(status);

        list = new ListView(this);
        list.setDivider(new ColorDrawable(Color.TRANSPARENT));
        list.setDividerHeight(Ui.dp(this, 8));
        list.setSelector(focusRing());
        list.setDrawSelectorOnTop(true);
        list.setAdapter(adapter);
        list.setOnItemClickListener(new AdapterView.OnItemClickListener() {
            @Override
            public void onItemClick(AdapterView<?> parent, View view, int position, long id) {
                JSONObject video = videos.get(position);
                if ("ready".equals(video.optString("status"))) play(video);
                else options(video, position);
            }
        });
        list.setOnItemLongClickListener(new AdapterView.OnItemLongClickListener() {
            @Override
            public boolean onItemLongClick(AdapterView<?> parent, View view, int position, long id) {
                options(videos.get(position), position);
                return true;
            }
        });
        root.addView(list, new LinearLayout.LayoutParams(Ui.MATCH, 0, 1));
        setContentView(root);

        if (api.server().isEmpty()) startActivity(new Intent(this, SettingsActivity.class));
    }

    private StateListDrawable focusRing() {
        GradientDrawable ring = new GradientDrawable();
        ring.setStroke(Ui.dp(this, 3), Ui.ACCENT);
        ring.setCornerRadius(Ui.dp(this, 8));
        StateListDrawable states = new StateListDrawable();
        states.addState(new int[]{android.R.attr.state_focused}, ring);
        states.addState(new int[]{}, new ColorDrawable(Color.TRANSPARENT));
        return states;
    }

    @Override
    protected void onResume() {
        super.onResume();
        visible = true;
        // Coming back from the player: follow it, since it may have moved on to later videos.
        if (PlayerActivity.lastPlayed != null) {
            highlight = PlayerActivity.lastPlayed;
            PlayerActivity.lastPlayed = null;
            select();
        }
        refresh();
    }

    @Override
    protected void onPause() {
        visible = false;
        handler.removeCallbacks(poll);
        super.onPause();
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        int selected = list.getSelectedItemPosition();
        if (keyCode == KeyEvent.KEYCODE_MENU && list.hasFocus() && selected >= 0) {
            options(videos.get(selected), selected);
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    private void refresh() {
        handler.removeCallbacks(poll);
        if (api.server().isEmpty()) {
            status.setText("Open Settings and enter your server address.");
            return;
        }
        final int mine = ++generation;
        api.get("/api/videos", new Api.Callback() {
            @Override
            public void done(JSONObject result, String error) {
                if (mine != generation) return;
                boolean busy = false;
                if (error != null) {
                    status.setText(error);
                } else {
                    String keep = selectedId();
                    boolean wasEmpty = videos.isEmpty();
                    if (chooseStart) {
                        highlight = result.isNull("lastPlayed") ? "" : result.optString("lastPlayed");
                    }
                    videos.clear();
                    JSONArray array = result.optJSONArray("videos");
                    for (int i = 0; array != null && i < array.length(); i++) {
                        JSONObject video = array.optJSONObject(i);
                        videos.add(video);
                        String s = video.optString("status");
                        busy |= s.equals("queued") || s.equals("downloading") || s.equals("processing")
                                || video.optBoolean("previewPending");
                    }
                    adapter.notifyDataSetChanged();
                    if (chooseStart && !videos.isEmpty()) {
                        chooseStart = false;
                        select();
                    } else {
                        keepSelection(keep);
                        if (wasEmpty && !videos.isEmpty()) list.requestFocus();
                    }
                    JSONObject sync = result.optJSONObject("sync");
                    String failed = sync == null || sync.isNull("error") ? "" : "  ·  Sync failed: " + sync.optString("error");
                    String downloading = downloadSummary();
                    status.setText((downloading.isEmpty() ? videos.size() + " videos  ·  Hold OK for options" : downloading) + failed);
                }
                if (visible) handler.postDelayed(poll, busy ? 2000 : 10000);
            }
        });
    }

    /** Selects `highlight`; if that video is gone, the first one. */
    private void select() {
        if (highlight == null || videos.isEmpty()) return;
        int found = 0;
        for (int n = 0; n < videos.size(); n++) {
            if (highlight.equals(videos.get(n).optString("id"))) found = n;
        }
        highlight = null;
        final int target = found;
        list.post(new Runnable() {
            @Override
            public void run() {
                list.requestFocus();
                list.setSelectionFromTop(target, list.getHeight() / 3);
            }
        });
    }

    private String downloadSummary() {
        String active = "";
        int waiting = 0;
        for (JSONObject video : videos) {
            String s = video.optString("status");
            if (s.equals("queued")) waiting++;
            else if (s.equals("downloading") || s.equals("processing")) active = downloadText(video) + "  ·  " + video.optString("title");
        }
        if (active.isEmpty()) return "";
        return waiting > 0 ? waiting + " waiting  ·  " + active : active;
    }

    private static String downloadText(JSONObject video) {
        if (video.optString("status").equals("processing")) return "Finishing download";
        String text = "Downloading " + (int) (video.optDouble("progress", 0) * 100) + "%";
        double speed = video.optDouble("speed", 0);
        if (speed > 0) text += String.format(java.util.Locale.US, "  ·  %.1f MB/s", speed / 1e6);
        int eta = (int) video.optDouble("eta", 0);
        if (eta > 0) text += "  ·  " + Ui.time(eta) + " left";
        return text;
    }

    private String selectedId() {
        int i = list.getSelectedItemPosition();
        return i >= 0 && i < videos.size() ? videos.get(i).optString("id") : null;
    }

    /** After a reorder the highlight follows the video, not the row number. */
    private void keepSelection(String id) {
        int i = list.getSelectedItemPosition();
        if (id == null || !list.hasFocus() || (i >= 0 && i < videos.size() && id.equals(videos.get(i).optString("id")))) return;
        for (int n = 0; n < videos.size(); n++) {
            if (id.equals(videos.get(n).optString("id"))) {
                list.setSelectionFromTop(n, list.getHeight() / 3);
                return;
            }
        }
    }

    private void play(JSONObject video) {
        startActivity(new Intent(this, PlayerActivity.class).putExtra("id", video.optString("id")));
    }

    private void change(String method, String path, JSONObject body) {
        generation++;
        status.setText("Working…");
        api.send(method, path, body, new Api.Callback() {
            @Override
            public void done(JSONObject result, String error) {
                if (error != null) Toast.makeText(MainActivity.this, error, Toast.LENGTH_LONG).show();
                refresh();
            }
        });
    }

    private void options(final JSONObject video, final int position) {
        final String path = "/api/videos/" + video.optString("id");
        String state = video.optString("status");
        final List<String> items = new ArrayList<String>();
        if (state.equals("ready")) items.add("Play");
        if (position > 0) items.add("Move up");
        if (position < videos.size() - 1) items.add("Move down");
        if (state.equals("error")) items.add("Retry download");
        if (state.equals("ready")) items.add("Download again");
        items.add("Remove from playlist");

        String title = video.optString("title");
        if (state.equals("error")) title += "\n" + video.optString("error");
        TextView heading = Ui.text(this, title, 18, Color.WHITE);
        heading.setPadding(Ui.dp(this, 24), Ui.dp(this, 16), Ui.dp(this, 24), Ui.dp(this, 8));
        new AlertDialog.Builder(this)
                .setCustomTitle(heading)
                .setItems(items.toArray(new String[0]), new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        String choice = items.get(which);
                        if (choice.equals("Play")) play(video);
                        else if (choice.startsWith("Move")) {
                            try {
                                int target = position + (choice.equals("Move up") ? -1 : 1);
                                change("POST", path + "/move", new JSONObject().put("index", target));
                            } catch (JSONException ignored) {
                                // putting an int cannot fail
                            }
                        } else if (choice.startsWith("Remove")) confirmRemove(video, path);
                        else change("POST", path + "/redownload", null);
                    }
                })
                .show();
    }

    private void confirmRemove(JSONObject video, final String path) {
        new AlertDialog.Builder(this)
                .setMessage("Remove \"" + video.optString("title") + "\" from the YouTube playlist and delete its files?")
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Remove", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        change("DELETE", path, null);
                    }
                })
                .show();
    }

    private void addVideo() {
        final EditText input = new EditText(this);
        input.setHint("YouTube link or video ID");
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setSingleLine();
        new AlertDialog.Builder(this)
                .setTitle("Add video to playlist")
                .setView(input)
                .setNegativeButton("Cancel", null)
                .setPositiveButton("Add", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        try {
                            change("POST", "/api/videos", new JSONObject().put("url", input.getText().toString()));
                        } catch (JSONException ignored) {
                            // putting a string cannot fail
                        }
                    }
                })
                .show();
    }

    private static final class Row {
        ImageView thumbnail;
        TextView title;
        TextView detail;
        ProgressBar progress; // download
        ProgressBar watched; // along the bottom of the thumbnail
    }

    private static ProgressBar bar(MainActivity c) {
        ProgressBar bar = new ProgressBar(c, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(1000);
        bar.setProgressTintList(ColorStateList.valueOf(Ui.ACCENT));
        return bar;
    }

    private class Adapter extends BaseAdapter {
        @Override
        public int getCount() {
            return videos.size();
        }

        @Override
        public Object getItem(int position) {
            return videos.get(position);
        }

        @Override
        public long getItemId(int position) {
            return videos.get(position).optString("id").hashCode();
        }

        @Override
        public boolean hasStableIds() {
            return true;
        }

        @Override
        public View getView(int position, View view, ViewGroup parent) {
            MainActivity c = MainActivity.this;
            if (view == null) {
                Row row = new Row();
                LinearLayout layout = Ui.row(c);
                layout.setBackgroundColor(Ui.PANEL);
                layout.setPadding(Ui.dp(c, 10), Ui.dp(c, 8), Ui.dp(c, 10), Ui.dp(c, 8));
                row.thumbnail = new ImageView(c);
                row.thumbnail.setScaleType(ImageView.ScaleType.CENTER_CROP);
                row.thumbnail.setBackgroundColor(Ui.INK);
                FrameLayout picture = new FrameLayout(c);
                picture.addView(row.thumbnail, new FrameLayout.LayoutParams(Ui.MATCH, Ui.MATCH));
                row.watched = bar(c);
                // The stock bar has padding above and below, so nudge it down to sit on the edge.
                FrameLayout.LayoutParams edge = new FrameLayout.LayoutParams(Ui.MATCH, Ui.dp(c, 12), Gravity.BOTTOM);
                edge.bottomMargin = -Ui.dp(c, 4);
                picture.addView(row.watched, edge);
                layout.addView(picture, Ui.params(Ui.dp(c, 144), Ui.dp(c, 81)));
                LinearLayout text = Ui.column(c);
                text.setPadding(Ui.dp(c, 16), 0, 0, 0);
                row.title = Ui.text(c, "", 18, Color.WHITE);
                row.title.setMaxLines(2);
                row.title.setEllipsize(TextUtils.TruncateAt.END);
                row.detail = Ui.text(c, "", 14, Ui.MUTED);
                row.detail.setMaxLines(1);
                row.detail.setEllipsize(TextUtils.TruncateAt.END);
                row.progress = bar(c);
                text.addView(row.title);
                text.addView(row.detail);
                text.addView(row.progress, Ui.params(Ui.MATCH, Ui.dp(c, 12)));
                layout.addView(text, new LinearLayout.LayoutParams(0, Ui.WRAP, 1));
                layout.setTag(row);
                view = layout;
            }
            Row row = (Row) view.getTag();
            JSONObject video = videos.get(position);
            String state = video.optString("status");
            double duration = video.optDouble("duration", 0);
            double progress = video.optDouble("progress", 0);
            double watched = video.optDouble("position", 0);
            api.into(row.thumbnail, video.isNull("thumbnail") ? "" : video.optString("thumbnail"));
            row.title.setText(video.optString("title"));

            String detail = video.optString("channel") + "  ·  " + Ui.time((int) duration);
            if (state.equals("downloading") || state.equals("processing")) detail = downloadText(video);
            else if (state.equals("queued")) detail = "Waiting to download";
            else if (state.equals("unavailable")) detail = "Unavailable on YouTube";
            else if (state.equals("error")) detail = "Download failed: " + video.optString("error");
            else if (video.optBoolean("watched")) detail += "  ·  Watched";
            if (video.optBoolean("previewPending")) detail += "  ·  Making seek previews";
            if (!video.isNull("youtubeError")) detail += "  ·  Not synced to YouTube";
            row.detail.setText(detail);

            boolean downloading = state.equals("downloading") || state.equals("processing");
            row.progress.setProgress((int) (progress * 1000));
            row.progress.setVisibility(downloading ? View.VISIBLE : View.GONE);
            // Part way through shows how far; finished shows a full bar.
            double fraction = watched > 0 && duration > 0 ? watched / duration : video.optBoolean("watched") ? 1 : 0;
            row.watched.setProgress((int) (fraction * 1000));
            row.watched.setVisibility(fraction > 0 ? View.VISIBLE : View.GONE);
            return view;
        }
    }
}
