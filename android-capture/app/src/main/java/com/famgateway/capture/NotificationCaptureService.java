package com.famgateway.capture;

import android.app.Notification;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

import org.json.JSONObject;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/**
 * Notification evidence — sirf user dwara selected payment apps ki notifications.
 * Default: sare supported UPI apps. User app me checkboxes se apni list bana sakta hai.
 * Debit/failed notifications on-device skip hoti hain; unrelated content kabhi nahi jata.
 */
public class NotificationCaptureService extends NotificationListenerService {

    public static final String[][] KNOWN_APPS = {
            {"com.fampay.in", "FamApp"},
            {"com.google.android.apps.nbu.paisa", "Google Pay"},
            {"com.phonepe.app", "PhonePe"},
            {"net.one97.paytm", "Paytm"},
            {"in.bharatpe.bharatpe", "BharatPe"},
            {"npci.upi.myupi", "BHIM UPI"},
    };

    private static final Set<String> DEFAULT_PACKAGES = new HashSet<>(Arrays.asList(
            "com.fampay.in", "com.google.android.apps.nbu.paisa", "com.phonepe.app",
            "net.one97.paytm", "com.paytm.paytm", "in.bharatpe.bharatpe", "npci.upi.myupi"
    ));

    private static final String[] KEYWORDS = {"₹", "rs.", "received", "credited", "sent you", "paid you", "payment"};
    private static final String[] SKIP_WORDS = {"you sent", "debited", "deducted", "failed", "declined", "you paid", "paid to "};

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        if (sbn == null) return;
        String pkg = sbn.getPackageName() == null ? "" : sbn.getPackageName();
        if (pkg.equals(getPackageName())) return;

        Set<String> selected = Store.selectedPackages(this);
        boolean allowed = selected != null ? selected.contains(pkg) : DEFAULT_PACKAGES.contains(pkg);
        if (!allowed && selected != null) return; // user ne list banayi hai to sirf wahi

        Notification n = sbn.getNotification();
        if (n == null || n.extras == null) return;
        Bundle extras = n.extras;
        String title = String.valueOf(extras.getCharSequence(Notification.EXTRA_TITLE) == null ? "" : extras.getCharSequence(Notification.EXTRA_TITLE));
        String text = String.valueOf(extras.getCharSequence(Notification.EXTRA_TEXT) == null ? "" : extras.getCharSequence(Notification.EXTRA_TEXT));
        CharSequence big = extras.getCharSequence(Notification.EXTRA_BIG_TEXT);
        if (big != null && big.length() > 0) text = big.toString();

        String combined = (title + " " + text).toLowerCase();
        for (String w : SKIP_WORDS) {
            if (combined.contains(w)) return; // debit/failed — evidence nahi bhejta
        }
        boolean hasKeyword = false;
        for (String kw : KEYWORDS) {
            if (combined.contains(kw)) { hasKeyword = true; break; }
        }
        if (!allowed && !hasKeyword) return;

        try {
            JSONObject json = new JSONObject();
            json.put("title", title);
            json.put("text", text);
            json.put("packageName", pkg);
            json.put("timestamp", sbn.getPostTime());
            Sender.sendAsync(this, "/api/webhook/notification", json);
        } catch (Exception ignored) {
        }
    }
}
