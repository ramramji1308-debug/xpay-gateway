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
        return prefs(ctx).getString("apiKey", "").trim();
    }

    public static void save(Context ctx, String url, String key) {
        prefs(ctx).edit().putString("serverUrl", url.trim()).putString("apiKey", key.trim()).apply();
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

    public static String logs(Context ctx) {
        return prefs(ctx).getString("logs", "Abhi tak koi event nahi. Pehle Server URL + API Key save karo, SMS/Notification permission do, phir koi payment test karo.");
    }
}
