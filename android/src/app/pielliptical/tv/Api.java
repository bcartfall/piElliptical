package app.pielliptical.tv;

import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.LruCache;
import android.widget.ImageView;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** HTTP access to the piElliptical server. No third-party libraries. */
// Note: no lambdas anywhere in this app; the dx tool used by build.sh cannot translate them.
final class Api {
    interface Callback {
        void done(JSONObject result, String error);
    }

    interface BitmapCallback {
        void done(Bitmap bitmap);
    }

    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final ExecutorService IO = Executors.newFixedThreadPool(3);
    /** Single thread so progress reports arrive in the order they happened. */
    private static final ExecutorService ORDERED = Executors.newSingleThreadExecutor();
    private static final LruCache<String, Bitmap> IMAGES = new LruCache<String, Bitmap>(24 * 1024 * 1024) {
        @Override
        protected int sizeOf(String key, Bitmap value) {
            return value.getByteCount();
        }
    };

    private final SharedPreferences prefs;

    Api(Context context) {
        prefs = context.getSharedPreferences("server", Context.MODE_PRIVATE);
    }

    String server() {
        return prefs.getString("url", "");
    }

    String password() {
        return prefs.getString("password", "");
    }

    void save(String url, String password) {
        url = url.trim();
        while (url.endsWith("/")) url = url.substring(0, url.length() - 1);
        if (!url.isEmpty() && !url.contains("://")) url = "http://" + url;
        prefs.edit().putString("url", url).putString("password", password).apply();
        IMAGES.evictAll();
    }

    String absolute(String path) {
        return path.startsWith("/") ? server() + path : path;
    }

    /** Headers for our own server only; never send the password to YouTube's image hosts. */
    Map<String, String> headers(String url) {
        Map<String, String> headers = new HashMap<String, String>();
        if (!password().isEmpty() && url.startsWith(server() + "/")) {
            byte[] raw = ("tv:" + password()).getBytes(StandardCharsets.UTF_8);
            headers.put("Authorization", "Basic " + Base64.encodeToString(raw, Base64.NO_WRAP));
        }
        return headers;
    }

    private HttpURLConnection open(String url) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(8000);
        c.setReadTimeout(90000); // adding or reordering waits on YouTube
        for (Map.Entry<String, String> h : headers(url).entrySet()) {
            c.setRequestProperty(h.getKey(), h.getValue());
        }
        return c;
    }

    private static byte[] read(InputStream in) throws IOException {
        if (in == null) return new byte[0];
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[16384];
            int n;
            while ((n = in.read(buffer)) > 0) out.write(buffer, 0, n);
            return out.toByteArray();
        } finally {
            in.close();
        }
    }

    void get(String path, Callback callback) {
        send(IO, "GET", path, null, callback);
    }

    void send(String method, String path, JSONObject body, Callback callback) {
        send(IO, method, path, body, callback);
    }

    void report(String videoId, int positionMs, String state) {
        JSONObject body = new JSONObject();
        try {
            body.put("position", positionMs / 1000.0).put("state", state);
        } catch (org.json.JSONException e) {
            return;
        }
        send(ORDERED, "POST", "/api/videos/" + videoId + "/progress", body, null);
    }

    private void send(ExecutorService executor, final String method, final String path,
                      final JSONObject body, final Callback callback) {
        final String url = server() + path;
        executor.execute(new Runnable() {
            @Override
            public void run() {
                JSONObject result = null;
                String error = null;
                HttpURLConnection c = null;
                try {
                    c = open(url);
                    c.setRequestMethod(method);
                    if (!"GET".equals(method)) {
                        c.setRequestProperty("Content-Type", "application/json");
                        if (body != null) {
                            c.setDoOutput(true);
                            OutputStream out = c.getOutputStream();
                            out.write(body.toString().getBytes(StandardCharsets.UTF_8));
                            out.close();
                        }
                    }
                    int status = c.getResponseCode();
                    String text = new String(read(status < 400 ? c.getInputStream() : c.getErrorStream()),
                            StandardCharsets.UTF_8);
                    if (status == 401) error = "Wrong password. Check Settings.";
                    else {
                        result = new JSONObject(text);
                        if (status >= 400) error = result.optString("error", "Server error " + status);
                    }
                } catch (Exception e) {
                    error = "Cannot reach the server: " + e.getMessage();
                } finally {
                    if (c != null) c.disconnect();
                }
                if (callback == null) return;
                final JSONObject r = result;
                final String err = error;
                MAIN.post(new Runnable() {
                    @Override
                    public void run() {
                        callback.done(r, err);
                    }
                });
            }
        });
    }

    void bitmap(String path, final BitmapCallback callback) {
        final String url = absolute(path);
        Bitmap cached = IMAGES.get(url);
        if (cached != null) {
            callback.done(cached);
            return;
        }
        IO.execute(new Runnable() {
            @Override
            public void run() {
                Bitmap loaded = null;
                try {
                    HttpURLConnection c = open(url);
                    byte[] data = read(c.getInputStream());
                    loaded = BitmapFactory.decodeByteArray(data, 0, data.length);
                } catch (Exception ignored) {
                    // A missing image is not worth interrupting the viewer for.
                }
                final Bitmap result = loaded;
                if (result != null) IMAGES.put(url, result);
                MAIN.post(new Runnable() {
                    @Override
                    public void run() {
                        if (result != null) callback.done(result);
                    }
                });
            }
        });
    }

    void into(final ImageView view, final String path) {
        if (path.equals(view.getTag())) return;
        view.setTag(path);
        view.setImageDrawable(null);
        if (path.isEmpty()) return;
        bitmap(path, new BitmapCallback() {
            @Override
            public void done(Bitmap b) {
                if (path.equals(view.getTag())) view.setImageBitmap(b); // rows are recycled
            }
        });
    }
}
