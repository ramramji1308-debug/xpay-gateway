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
    private String backendStatus = "…check ho raha hai";
    private String emailStatusLine = "…check ho raha hai";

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

        // ---- Notification apps selection ----
        TextView appsTitle = new TextView(this);
        appsTitle.setText("\nNotification ken apps se payment evidence lena hai:");
        appsTitle.setTypeface(appsTitle.getTypeface(), android.graphics.Typeface.BOLD);
        root.addView(appsTitle);

        java.util.Set<String> savedPkgs = Store.selectedPackages(this);
        for (String[] app : NotificationCaptureService.KNOWN_APPS) {
            android.widget.CheckBox cb = new android.widget.CheckBox(this);
            cb.setText(app[1]);
            cb.setTag(app[0]);
            cb.setChecked(savedPkgs == null || savedPkgs.contains(app[0]));
            cb.setOnCheckedChangeListener((btn, checked) -> {
                java.util.Set<String> cur = new java.util.HashSet<>();
                for (int i = 0; i < root.getChildCount(); i++) {
                    android.view.View v = root.getChildAt(i);
                    if (v instanceof android.widget.CheckBox && ((android.widget.CheckBox) v).isChecked() && v.getTag() != null) {
                        cur.add(String.valueOf(v.getTag()));
                    }
                }
                Store.saveSelectedPackages(this, cur);
            });
            root.addView(cb);
        }

        // ---- Email module ----
        TextView emailTitle = new TextView(this);
        emailTitle.setText("\n📧 Email Connection (Gmail IMAP)");
        emailTitle.setTypeface(emailTitle.getTypeface(), android.graphics.Typeface.BOLD);
        root.addView(emailTitle);

        TextView emailDesc = new TextView(this);
        emailDesc.setText("Sirf Google App Password chalega (Google Account → App passwords). Main account password kabhi mat dalna. Server INBOX + Spam check karke payment emails match karega. OAuth login agle version me aayega.");
        emailDesc.setTextSize(12);
        root.addView(emailDesc);

        EditText emUser = new EditText(this);
        emUser.setHint("Gmail ID");
        emUser.setInputType(android.text.InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        root.addView(emUser);

        EditText emPass = new EditText(this);
        emPass.setHint("16-digit App Password");
        emPass.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD);
        root.addView(emPass);

        android.widget.CheckBox emSpam = new android.widget.CheckBox(this);
        emSpam.setText("Spam folder bhi sync karo");
        emSpam.setChecked(true);
        root.addView(emSpam);

        TextView emStatus = new TextView(this);
        emStatus.setTextSize(13);
        root.addView(emStatus);

        Button emConnect = new Button(this);
        emConnect.setText("Email Connect Karo");
        emConnect.setOnClickListener(v -> {
            Store.save(this, urlField.getText().toString(), keyField.getText().toString());
            new Thread(() -> {
                try {
                    org.json.JSONObject body = new org.json.JSONObject();
                    body.put("user", emUser.getText().toString().trim());
                    body.put("appPassword", emPass.getText().toString().trim());
                    body.put("syncSpam", emSpam.isChecked());
                    String resp = Sender.callApi(this, "POST", "/api/email-accounts", body);
                    Store.log(this, "EMAIL CONNECT: " + (resp != null ? resp.substring(0, Math.min(120, resp.length())) : "fail"));
                } catch (Exception e) {
                    Store.log(this, "EMAIL CONNECT ERROR: " + e.getMessage());
                }
                runOnUiThread(() -> { refreshStatus(); Toast.makeText(this, "Email connect request bheji — neeche log dekho", Toast.LENGTH_SHORT).show(); });
            }).start();
        });
        root.addView(emConnect);

        Button emRefresh = new Button(this);
        emRefresh.setText("Email Status Refresh / Disconnect Neeche Log Me");
        emRefresh.setOnClickListener(v -> refreshEmailStatus(emStatus));
        root.addView(emRefresh);

        Button healthBtn = new Button(this);
        healthBtn.setText("Backend Connection Check Karo");
        healthBtn.setOnClickListener(v -> new Thread(() -> {
            String h = Sender.getJson(this, "/health");
            Store.log(this, h != null ? "BACKEND OK: " + h : "BACKEND FAIL — Server URL ya internet check karo");
            runOnUiThread(() -> Toast.makeText(this, h != null ? "✅ Backend connected" : "❌ Backend nahi mila", Toast.LENGTH_LONG).show());
        }).start());
        root.addView(healthBtn);

        Button errToggle = new Button(this);
        errToggle.setText(Store.errorsOnly(this) ? "📋 Poori Log Dikhao" : "🚨 Sirf Error Logs Dikhao");
        errToggle.setOnClickListener(v -> {
            Store.setErrorsOnly(this, !Store.errorsOnly(this));
            errToggle.setText(Store.errorsOnly(this) ? "📋 Poori Log Dikhao" : "🚨 Sirf Error Logs Dikhao");
            refreshStatus();
        });
        root.addView(errToggle);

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
        checkBackendAndEmail();
    }

    private void checkBackendAndEmail() {
        new Thread(() -> {
            String h = Sender.getJson(this, "/health");
            backendStatus = h != null ? "✅ Connected" : "❌ Nahi mila (URL/internet check karo)";
            String em = Sender.getJson(this, "/api/email-accounts");
            try {
                if (em == null) {
                    emailStatusLine = "❌ Server se jawab nahi";
                } else {
                    org.json.JSONArray arr = new org.json.JSONObject(em).optJSONArray("accounts");
                    if (arr == null || arr.length() == 0) {
                        emailStatusLine = "⚪ Koi email connect nahi";
                    } else {
                        org.json.JSONObject a = arr.optJSONObject(0);
                        emailStatusLine = "✅ " + a.optString("user") + " · Inbox sync ON · Spam " + (a.optBoolean("syncSpam") ? "ON" : "OFF")
                                + " · Last sync " + a.optString("lastSyncAt", "—")
                                + " · Emails processed " + a.optInt("scanned", 0);
                    }
                }
            } catch (Exception e) { emailStatusLine = "❌ " + e.getMessage(); }
            runOnUiThread(this::refreshStatus);
        }).start();
    }

    private void refreshEmailStatus(TextView target) {
        new Thread(() -> {
            String resp = Sender.getJson(this, "/api/email-accounts");
            String msg;
            try {
                if (resp == null) {
                    msg = "Email status: server se jawab nahi mila (URL/API key check karo)";
                } else {
                    org.json.JSONArray arr = new org.json.JSONObject(resp).optJSONArray("accounts");
                    if (arr == null || arr.length() == 0) msg = "Email: koi account connect nahi hai";
                    else {
                        org.json.JSONObject a = arr.optJSONObject(0);
                        msg = "Email: " + a.optString("user") + " · " + a.optString("status")
                                + " · Spam " + (a.optBoolean("syncSpam") ? "ON" : "OFF")
                                + " · Last sync " + a.optString("lastSyncAt", "—");
                    }
                }
            } catch (Exception e) { msg = "Email status error: " + e.getMessage(); }
            String finalMsg = msg;
            runOnUiThread(() -> { if (target != null) target.setText(finalMsg); });
        }).start();
    }

    private void refreshStatus() {
        if (logView != null) logView.setText(Store.logs(this));
        boolean smsOk = checkSelfPermission(Manifest.permission.RECEIVE_SMS) == PackageManager.PERMISSION_GRANTED;
        String notif = Settings.Secure.getString(getContentResolver(), "enabled_notification_listeners");
        boolean notifOk = notif != null && notif.contains(getPackageName());
        String url = Store.serverUrl(this);
        String devId = Store.deviceId(this);
        statusView.setText(
                "Device Connection: " + (devId.isEmpty() ? "❌ register nahi hua" : "✅ " + devId) + "\n" +
                "Backend Connection: " + backendStatus + "\n" +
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
                "Last sync: " + (Store.lastSyncAt(this) == 0 ? "kabhi nahi" : new java.util.Date(Store.lastSyncAt(this)).toString()) + "\n" +
                "Email Connection: " + emailStatusLine + "\n" +
                "Unmatched Evidence: " + Store.counter(this, "unmatched"));
    }
}
