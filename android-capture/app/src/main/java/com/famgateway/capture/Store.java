package com.famgateway.capture;

import android.content.Context;
import android.content.SharedPreferences;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/** Server URL + API key + recent event log, sab SharedPreferences me. */
public class Store {
    private static final String PREF = "famgateway_capture";

    public static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREF, Context.MODE_PRIVATE);
    }

    public static String serverUrl(Context ctx) {
        return prefs(ctx).getString("serverUrl", "").trim();
    }

    public static String apiKey(Context ctx) {
        return Crypto.decrypt(prefs(ctx).getString("apiKey", "")).trim();
    }

    public static void save(Context ctx, String url, String key) {
        prefs(ctx).edit().putString("serverUrl", url.trim()).putString("apiKey", Crypto.encrypt(key.trim())).apply();
    }

    /** Register ke baad API key device se hata do — aage sirf device token chalega. */
    public static void clearApiKey(Context ctx) {
        prefs(ctx).edit().remove("apiKey").apply();
    }

    public static synchronized void log(Context ctx, String line) {
        String time = new SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(new Date());
        SharedPreferences p = prefs(ctx);
        String old = p.getString("logs", "");
        String entry = time + "  " + line;
        String updated = old.isEmpty() ? entry : entry + "\n" + old;
        String[] lines = updated.split("\n");
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < Math.min(lines.length, 30); i++) {
            if (i > 0) sb.append("\n");
            sb.append(lines[i]);
        }
        p.edit().putString("logs", sb.toString()).apply();
    }

    public static String deviceId(Context ctx) {
        return prefs(ctx).getString("deviceId", "").trim();
    }

    public static String deviceToken(Context ctx) {
        return Crypto.decrypt(prefs(ctx).getString("deviceToken", "")).trim();
    }

    public static void saveDevice(Context ctx, String id, String token) {
        prefs(ctx).edit().putString("deviceId", id).putString("deviceToken", Crypto.encrypt(token)).apply();
    }

    public static void clearDevice(Context ctx) {
        prefs(ctx).edit().remove("deviceToken").apply();
    }

    /** Error-only log filter ke liye flag */
    public static boolean errorsOnly(Context ctx) {
        return prefs(ctx).getBoolean("errorsOnly", false);
    }

    public static void setErrorsOnly(Context ctx, boolean v) {
        prefs(ctx).edit().putBoolean("errorsOnly", v).apply();
    }

    public static boolean syncEnabled(Context ctx) {
        return prefs(ctx).getBoolean("syncEnabled", true);
    }

    public static void setSyncEnabled(Context ctx, boolean v) {
        prefs(ctx).edit().putBoolean("syncEnabled", v).apply();
    }

    public static int counter(Context ctx, String key) {
        return prefs(ctx).getInt("cnt_" + key, 0);
    }

    public static void bump(Context ctx, String key) {
        SharedPreferences p = prefs(ctx);
        p.edit().putInt("cnt_" + key, p.getInt("cnt_" + key, 0) + 1).apply();
    }

    public static java.util.Set<String> selectedPackages(Context ctx) {
        return prefs(ctx).getStringSet("selectedPackages", null);
    }

    public static void saveSelectedPackages(Context ctx, java.util.Set<String> pkgs) {
        prefs(ctx).edit().putStringSet("selectedPackages", pkgs).apply();
        log(ctx, "Notification apps update ho gaye: " + pkgs.size() + " apps selected");
    }

    public static long lastSyncAt(Context ctx) {
        return prefs(ctx).getLong("lastSyncAt", 0);
    }

    public static void setLastSyncAt(Context ctx, long t) {
        prefs(ctx).edit().putLong("lastSyncAt", t).apply();
    }

    public static String logs(Context ctx) {
        String all = prefs(ctx).getString("logs", "Abhi tak koi event nahi. Pehle Server URL + API Key save karo, SMS/Notification permission do, phir koi payment test karo.");
        if (!errorsOnly(ctx)) return all;
        StringBuilder sb = new StringBuilder();
        for (String line : all.split("\n")) {
            if (line.contains("ERROR") || line.contains("FAIL")) {
                if (sb.length() > 0) sb.append("\n");
                sb.append(line);
            }
        }
        return sb.length() == 0 ? "Koi error log nahi hai ✅" : sb.toString();
    }
}
