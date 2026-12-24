package com.famgateway.capture;

import android.content.Context;
import android.util.Log;

import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** Background thread par gateway ko POST karta hai: /api/webhook/sms ya /api/webhook/notification.
 *  Device token (agar register kiya hai) header me jata hai — API key APK me rakhna zaroori nahi. */
public class Sender {

    public static void sendAsync(final Context ctx, final String path, final JSONObject body) {
        final Context appCtx = ctx.getApplicationContext();
        new Thread(() -> {
            String base = Store.serverUrl(appCtx);
            String key = Store.apiKey(appCtx);
            String deviceToken = Store.deviceToken(appCtx);
            if (!Store.syncEnabled(appCtx)) {
                Store.log(appCtx, "STOPPED " + path + " (sync band hai — Start dabao)");
                return;
            }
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
                if (!deviceToken.isEmpty()) conn.setRequestProperty("x-device-token", deviceToken);
                else if (!key.isEmpty()) conn.setRequestProperty("x-api-key", key);
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(15000);
                conn.setDoOutput(true);
                byte[] data = body.toString().getBytes(StandardCharsets.UTF_8);
                OutputStream os = conn.getOutputStream();
                os.write(data);
                os.close();
                int code = conn.getResponseCode();
                if (code == 200) {
                    Store.setLastSyncAt(appCtx, System.currentTimeMillis());
                    if (path.contains("sms")) Store.bump(appCtx, "smsProcessed");
                    else if (path.contains("notification")) Store.bump(appCtx, "notificationsProcessed");
                    // Server response se matched/duplicate gino
                    try {
                        java.io.InputStream in = conn.getInputStream();
                        StringBuilder sb = new StringBuilder();
                        byte[] buf = new byte[2048]; int n;
                        while ((n = in.read(buf)) > 0) sb.append(new String(buf, 0, n, StandardCharsets.UTF_8));
                        JSONObject resp = new JSONObject(sb.toString());
                        if (resp.optBoolean("matched")) Store.bump(appCtx, "matched");
                        else if (resp.optBoolean("duplicate")) Store.bump(appCtx, "duplicates");
                        else if (resp.has("transaction")) Store.bump(appCtx, "unmatched"); // credit mila par order nahi mila
                    } catch (Exception ignored) { }
                } else {
                    Store.bump(appCtx, "errors");
                    if (code == 401 || code == 403) {
                        Store.log(appCtx, "DEVICE DISCONNECTED: server ne mana kar diya (revoked ya galat token). Admin se naya register karo.");
                        Store.clearDevice(appCtx);
                    }
                }
                Store.log(appCtx, (code == 200 ? "OK " : "FAIL(" + code + ") ") + path + " " + body.toString().substring(0, Math.min(90, body.length())));
                Log.i("XPAYCapture", path + " -> " + code);
            } catch (Exception e) {
                Store.log(appCtx, "ERROR " + path + ": " + e.getMessage());
                Log.e("XPAYCapture", "send failed", e);
            } finally {
                if (conn != null) conn.disconnect();
            }
        }).start();
    }

    /** Device register karo: server device token dega, wo is phone me save hoga. */
    public static void registerDevice(final Context ctx, final Runnable onDone) {
        final Context appCtx = ctx.getApplicationContext();
        new Thread(() -> {
            try {
                JSONObject body = new JSONObject();
                body.put("deviceName", android.os.Build.MODEL == null ? "Android Phone" : android.os.Build.MODEL);
                String resp = postJson(appCtx, "/api/devices/register", body, Store.apiKey(appCtx), "");
                JSONObject j = new JSONObject(resp);
                if (j.optBoolean("ok")) {
                    Store.saveDevice(appCtx, j.optString("deviceId"), j.optString("deviceToken"));
                    Store.clearApiKey(appCtx); // ab sirf device token chalega — API key APK me nahi rakhenge
                    Store.log(appCtx, "DEVICE REGISTERED " + j.optString("deviceId") + " (API key hata di gayi, device token active)");
                } else {
                    Store.log(appCtx, "DEVICE REGISTER FAIL: " + resp);
                }
            } catch (Exception e) {
                Store.log(appCtx, "DEVICE REGISTER ERROR: " + e.getMessage());
            }
            if (onDone != null) onDone.run();
        }).start();
    }

    /** Apne counters server ko bhejo (device dashboard ke liye). */
    public static void syncStats(final Context ctx) {
        final Context appCtx = ctx.getApplicationContext();
        String deviceId = Store.deviceId(appCtx);
        if (deviceId.isEmpty()) {
            Store.log(appCtx, "SYNC SKIP: pehle Device Register karo");
            return;
        }
        new Thread(() -> {
            try {
                JSONObject body = new JSONObject();
                body.put("smsProcessed", Store.counter(appCtx, "smsProcessed"));
                body.put("notificationsProcessed", Store.counter(appCtx, "notificationsProcessed"));
                body.put("matched", Store.counter(appCtx, "matched"));
                body.put("duplicates", Store.counter(appCtx, "duplicates"));
                body.put("errors", Store.counter(appCtx, "errors"));
                String resp = postJson(appCtx, "/api/devices/" + deviceId + "/sync", body, "", Store.deviceToken(appCtx));
                Store.log(appCtx, "STATS SYNCED " + resp.substring(0, Math.min(60, resp.length())));
            } catch (Exception e) {
                Store.log(appCtx, "STATS SYNC ERROR: " + e.getMessage());
            }
        }).start();
    }

    /** GET request — email status / health check ke liye. Exception par null. */
    public static String getJson(final Context ctx, final String path) {
        final Context appCtx = ctx.getApplicationContext();
        final String[] result = new String[1];
        final Object lock = new Object();
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                String base = Store.serverUrl(appCtx);
                if (base.isEmpty()) throw new Exception("Server URL set nahi hai");
                String urlStr = base.endsWith("/") ? base + path.substring(1) : base + path;
                conn = (HttpURLConnection) new URL(urlStr).openConnection();
                conn.setRequestMethod("GET");
                String dt = Store.deviceToken(appCtx);
                if (!dt.isEmpty()) conn.setRequestProperty("x-device-token", dt);
                else if (!Store.apiKey(appCtx).isEmpty()) conn.setRequestProperty("x-api-key", Store.apiKey(appCtx));
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(10000);
                int code = conn.getResponseCode();
                java.io.InputStream in = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
                StringBuilder sb = new StringBuilder();
                if (in != null) {
                    byte[] buf = new byte[4096]; int n;
                    while ((n = in.read(buf)) > 0) sb.append(new String(buf, 0, n, StandardCharsets.UTF_8));
                }
                result[0] = code >= 200 && code < 300 ? sb.toString() : null;
            } catch (Exception e) {
                result[0] = null;
            } finally {
                if (conn != null) conn.disconnect();
                synchronized (lock) { lock.notifyAll(); }
            }
        }).start();
        synchronized (lock) {
            try { lock.wait(12000); } catch (InterruptedException ignored) {}
        }
        return result[0];
    }

    /** Email account server par connect/disconnect ke liye generic POST/DELETE. */
    public static String callApi(final Context ctx, final String method, final String path, final JSONObject body) {
        final Context appCtx = ctx.getApplicationContext();
        final String[] result = new String[1];
        final Object lock = new Object();
        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                String base = Store.serverUrl(appCtx);
                if (base.isEmpty()) throw new Exception("Server URL set nahi hai");
                String urlStr = base.endsWith("/") ? base + path.substring(1) : base + path;
                conn = (HttpURLConnection) new URL(urlStr).openConnection();
                conn.setRequestMethod(method);
                conn.setRequestProperty("Content-Type", "application/json");
                String dt = Store.deviceToken(appCtx);
                if (!dt.isEmpty()) conn.setRequestProperty("x-device-token", dt);
                else if (!Store.apiKey(appCtx).isEmpty()) conn.setRequestProperty("x-api-key", Store.apiKey(appCtx));
                conn.setConnectTimeout(8000);
                conn.setReadTimeout(12000);
                if (body != null) {
                    conn.setDoOutput(true);
                    OutputStream os = conn.getOutputStream();
                    os.write(body.toString().getBytes(StandardCharsets.UTF_8));
                    os.close();
                }
                int code = conn.getResponseCode();
                java.io.InputStream in = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
                StringBuilder sb = new StringBuilder();
                if (in != null) {
                    byte[] buf = new byte[4096]; int n;
                    while ((n = in.read(buf)) > 0) sb.append(new String(buf, 0, n, StandardCharsets.UTF_8));
                }
                result[0] = sb.toString();
            } catch (Exception e) {
                result[0] = "{\"ok\":false,\"error\":\"" + e.getMessage() + "\"}";
            } finally {
                if (conn != null) conn.disconnect();
                synchronized (lock) { lock.notifyAll(); }
            }
        }).start();
        synchronized (lock) {
            try { lock.wait(15000); } catch (InterruptedException ignored) {}
        }
        return result[0];
    }

    private static String postJson(Context ctx, String path, JSONObject body, String apiKey, String deviceToken) throws Exception {
        String base = Store.serverUrl(ctx);
        if (base.isEmpty()) throw new Exception("Server URL set nahi hai");
        String urlStr = base.endsWith("/") ? base + path.substring(1) : base + path;
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        conn.setRequestMethod("POST");
        conn.setRequestProperty("Content-Type", "application/json");
        if (!deviceToken.isEmpty()) conn.setRequestProperty("x-device-token", deviceToken);
        else if (!apiKey.isEmpty()) conn.setRequestProperty("x-api-key", apiKey);
        conn.setConnectTimeout(10000);
        conn.setReadTimeout(15000);
        conn.setDoOutput(true);
        OutputStream os = conn.getOutputStream();
        os.write(body.toString().getBytes(StandardCharsets.UTF_8));
        os.close();
        int code = conn.getResponseCode();
        java.io.InputStream in = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
        StringBuilder sb = new StringBuilder();
        if (in != null) {
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) > 0) sb.append(new String(buf, 0, n, StandardCharsets.UTF_8));
        }
        conn.disconnect();
        if (code < 200 || code >= 300) throw new Exception("HTTP " + code + ": " + sb);
        return sb.toString();
    }
}
