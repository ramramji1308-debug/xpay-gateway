package com.famgateway.capture;

import android.content.Context;
import android.util.Log;

import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** Background thread par gateway ko POST karta hai: /api/webhook/sms ya /api/webhook/notification */
public class Sender {

    public static void sendAsync(final Context ctx, final String path, final JSONObject body) {
        final Context appCtx = ctx.getApplicationContext();
        new Thread(() -> {
            String base = Store.serverUrl(appCtx);
            String key = Store.apiKey(appCtx);
            if (base.isEmpty()) {
                Store.log(appCtx, "SKIP " + path + " (Server URL set nahi hai)");
                return;
            }
            HttpURLConnection conn = null;
            try {
                String urlStr = base.endsWith("/") ? base + path.substring(1) : base + path;
                conn = (HttpURLConnection) new URL(urlStr).openConnection();
                conn.setRequestMethod("POST");
                conn.setRequestProperty("Content-Type", "application/json");
                if (!key.isEmpty()) conn.setRequestProperty("x-api-key", key);
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(15000);
                conn.setDoOutput(true);
                byte[] data = body.toString().getBytes(StandardCharsets.UTF_8);
                OutputStream os = conn.getOutputStream();
                os.write(data);
                os.close();
                int code = conn.getResponseCode();
                Store.log(appCtx, (code == 200 ? "OK " : "FAIL(" + code + ") ") + path + " " + body.toString().substring(0, Math.min(90, body.length())));
                Log.i("FamGateway", path + " -> " + code);
            } catch (Exception e) {
                Store.log(appCtx, "ERROR " + path + ": " + e.getMessage());
                Log.e("FamGateway", "send failed", e);
            } finally {
                if (conn != null) conn.disconnect();
            }
        }).start();
    }
}
