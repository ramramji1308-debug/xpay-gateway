package com.famgateway.capture;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

/** Capture app ki screen: server URL + API key set karo, permissions do, events dekho. */
public class MainActivity extends Activity {

    private EditText urlField, keyField;
    private TextView logView, statusView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        int pad = (int) (16 * getResources().getDisplayMetrics().density);
        root.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(this);
        title.setText("XPAY Capture");
        title.setTextSize(22);
        title.setTypeface(title.getTypeface(), android.graphics.Typeface.BOLD);
        root.addView(title);

        TextView desc = new TextView(this);
        desc.setText("Ye app SMS + UPI notifications (GPay/PhonePe/Paytm/FamApp/BharatPe/bank SMS) padh ke tumhare payment gateway server par bhejti hai. Payment aate hi server order ko PAID kar dega.");
        root.addView(desc);

        statusView = new TextView(this);
        statusView.setPadding(0, pad / 2, 0, pad / 2);
        root.addView(statusView);

        urlField = new EditText(this);
        urlField.setHint("Server URL — jaise https://your-domain.com ya http://192.168.1.5:3000");
        urlField.setText(Store.serverUrl(this));
        root.addView(urlField);

        keyField = new EditText(this);
        keyField.setHint("API Key (x-api-key)");
        keyField.setText(Store.apiKey(this));
        root.addView(keyField);

        Button save = new Button(this);
        save.setText("Save Karo");
        save.setOnClickListener(v -> {
            Store.save(this, urlField.getText().toString(), keyField.getText().toString());
            Toast.makeText(this, "Save ho gaya", Toast.LENGTH_SHORT).show();
            refreshStatus();
        });
        root.addView(save);

        Button test = new Button(this);
        test.setText("Test SMS Bhejo (server check)");
        test.setOnClickListener(v -> {
            Store.save(this, urlField.getText().toString(), keyField.getText().toString());
            try {
                JSONObject json = new JSONObject();
                json.put("from", "TEST");
                json.put("text", "Test SMS from Capture App — koi payment nahi, sirf connection check hai.");
                Sender.sendAsync(this, "/api/webhook/sms", json);
                Toast.makeText(this, "Test bheja! Neeche log me OK dikhe to connection sahi hai.", Toast.LENGTH_LONG).show();
            } catch (Exception e) {
                Toast.makeText(this, "Error: " + e.getMessage(), Toast.LENGTH_LONG).show();
            }
        });
        root.addView(test);

        Button smsPerm = new Button(this);
        smsPerm.setText("1) SMS Permission Do");
        smsPerm.setOnClickListener(v ->
                requestPermissions(new String[]{Manifest.permission.RECEIVE_SMS, Manifest.permission.READ_SMS}, 1));
        root.addView(smsPerm);

        Button notifPerm = new Button(this);
        notifPerm.setText("2) Notification Access Do (settings khulegi)");
        notifPerm.setOnClickListener(v -> {
            Intent i = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
            startActivity(i);
        });
        root.addView(notifPerm);

        Button registerBtn = new Button(this);
        registerBtn.setText("3) Device Register Karo (secure token milega)");
        registerBtn.setOnClickListener(v -> {
            Store.save(this, urlField.getText().toString(), keyField.getText().toString());
            if (Store.apiKey(this).isEmpty()) {
                Toast.makeText(this, "Pehle upar API Key dal ke Save karo", Toast.LENGTH_LONG).show();
                return;
            }
            Sender.registerDevice(this, () -> runOnUiThread(() -> {
                refreshStatus();
                Toast.makeText(this, "Device register ho gaya!", Toast.LENGTH_LONG).show();
            }));
        });
        root.addView(registerBtn);

        Button toggleSync = new Button(this);
        toggleSync.setText(Store.syncEnabled(this) ? "⏸ Sync STOP Karo" : "▶ Sync START Karo");
        toggleSync.setOnClickListener(v -> {
            boolean now = !Store.syncEnabled(this);
            Store.setSyncEnabled(this, now);
            toggleSync.setText(now ? "⏸ Sync STOP Karo" : "▶ Sync START Karo");
            Store.log(this, now ? "SYNC START ho gaya" : "SYNC STOP kar diya gaya");
            refreshStatus();
        });
        root.addView(toggleSync);

        Button syncStatsBtn = new Button(this);
        syncStatsBtn.setText("Stats Server Par Bhejo");
        syncStatsBtn.setOnClickListener(v -> {
            Sender.syncStats(this);
            Toast.makeText(this, "Stats bheje ja rahe hain… neeche log dekho", Toast.LENGTH_SHORT).show();
        });
        root.addView(syncStatsBtn);

        TextView logTitle = new TextView(this);
        logTitle.setText("\nRecent Events:");
        logTitle.setTypeface(logTitle.getTypeface(), android.graphics.Typeface.BOLD);
        root.addView(logTitle);

        ScrollView scroll = new ScrollView(this);
        logView = new TextView(this);
        logView.setTextSize(12);
        scroll.addView(logView);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f);
        scroll.setLayoutParams(lp);
        root.addView(scroll);

        setContentView(root);
        refreshStatus();
    }

    @Override
    protected void onResume() {
        super.onResume();
        refreshStatus();
    }

    private void refreshStatus() {
        if (logView != null) logView.setText(Store.logs(this));
        boolean smsOk = checkSelfPermission(Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED;
        String notif = Settings.Secure.getString(getContentResolver(), "enabled_notification_listeners");
        boolean notifOk = notif != null && notif.contains(getPackageName());
        String url = Store.serverUrl(this);
        String devId = Store.deviceId(this);
        statusView.setText(
                "Server: " + (url.isEmpty() ? "❌ set nahi hai" : "✅ " + url) + "\n" +
                "SMS permission: " + (smsOk ? "✅" : "❌ nahi di") + "\n" +
                "Notification access: " + (notifOk ? "✅" : "❌ nahi di") + "\n" +
                "Sync: " + (Store.syncEnabled(this) ? "▶ CHALU" : "⏸ BAND") + "\n" +
                "Device: " + (devId.isEmpty() ? "❌ register nahi hua" : "✅ " + devId) + "\n" +
                "SMS bheje: " + Store.counter(this, "smsProcessed") +
                " · Notifications bheje: " + Store.counter(this, "notificationsProcessed") + "\n" +
                "Matched payments: " + Store.counter(this, "matched") +
                " · Duplicates: " + Store.counter(this, "duplicates") +
                " · Errors: " + Store.counter(this, "errors") + "\n" +
                "Email: server Gmail poller (INBOX + Spam) — merchant panel se connect karo");
    }
}
