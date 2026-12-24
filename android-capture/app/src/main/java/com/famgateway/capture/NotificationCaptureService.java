package com.famgateway.capture;

import android.app.Notification;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

import org.json.JSONObject;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/** UPI apps ki notifications padh ke gateway ko bhejta hai.
 *  Sirf payment wali apps / payment keywords wali notifications bheji jati hain. */
public class NotificationCaptureService extends NotificationListenerService {

    private static final Set<String> UPI_PACKAGES = new HashSet<>(Arrays.asList(
            "com.fampay.in",                          // FamApp
            "com.google.android.apps.nbu.paisa",     // Google Pay
            "com.phonepe.app",                       // PhonePe
            "net.one97.paytm",                       // Paytm
            "com.paytm.paytm",
            "in.bharatpe.bharatpe",                  // BharatPe
            "npci.upi.myupi"                         // BHIM
    ));

    private static final String[] KEYWORDS = {
            "₹", "rs.", "received", "credited", "sent you", "paid you", "payment"
    };

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        if (sbn == null) return;
        String pkg = sbn.getPackageName() == null ? "" : sbn.getPackageName();
        if (pkg.equals(getPackageName())) return; // apni notifications ignore

        Notification n = sbn.getNotification();
        if (n == null || n.extras == null) return;
        Bundle extras = n.extras;
        String title = String.valueOf(extras.getCharSequence(Notification.EXTRA_TITLE) == null ? "" : extras.getCharSequence(Notification.EXTRA_TITLE));
        String text = String.valueOf(extras.getCharSequence(Notification.EXTRA_TEXT) == null ? "" : extras.getCharSequence(Notification.EXTRA_TEXT));
        CharSequence big = extras.getCharSequence(Notification.EXTRA_BIG_TEXT);
        if (big != null && big.length() > 0) text = big.toString();

        String combined = (title + " " + text).toLowerCase();
        boolean isUpiApp = UPI_PACKAGES.contains(pkg);
        boolean hasKeyword = false;
        for (String kw : KEYWORDS) {
            if (combined.contains(kw)) { hasKeyword = true; break; }
        }
        if (!isUpiApp && !hasKeyword) return;

        try {
            JSONObject json = new JSONObject();
            json.put("title", title);
            json.put("text", text);
            json.put("packageName", pkg);
            Sender.sendAsync(this, "/api/webhook/notification", json);
        } catch (Exception ignored) {
        }
    }
}
