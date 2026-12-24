package com.famgateway.capture;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.provider.Telephony;
import android.telephony.SmsMessage;

import org.json.JSONObject;

import java.util.regex.Pattern;

/**
 * Har incoming SMS padhta hai — lekin sirf payment-related bank/UPI SMS hi aage bhejta hai.
 * Filter on-device hai (privacy): OTP/PIN/password wale SMS kabhi server par nahi jate,
 * aur aam personal SMS bhi nahi jate. Sirf bank-format sender + payment keywords wale chunte hain.
 */
public class SmsReceiver extends BroadcastReceiver {

    private static final Pattern BANK_SENDER = Pattern.compile("(?i)^[A-Z]{2}[-_]?[A-Z0-9]{4,6}$");
    private static final String[] BANK_HINTS = {
            "HDFC", "SBIBNK", "SBI", "ICICI", "AXIS", "KOTAK", "BOB", "PNB", "CANARA",
            "PAYTM", "PHONEPE", "GPAY", "FAMPAY", "BHARATPE", "UPI", "BANK", "YESBANK", "IDFC"
    };
    private static final String[] SKIP_WORDS = {
            "otp", "one time password", "verification code", "pin", "password", "cvv"
    };
    private static final String[] PAYMENT_WORDS = {
            "credited", "received", "₹", "rs.", "inr", "upi", "sent you", "paid you"
    };
    private static final String[] DEBIT_WORDS = {
            "you sent", "debited", "deducted", "paid to ", "you have paid"
    };

    static boolean isPaymentSms(String from, String body) {
        return decide(from, body) == 1;
    }

    /** @return 1 = payment credit bhej do, 0 = skip */
    static int decide(String from, String body) {
        if (body == null || body.isEmpty()) return 0;
        String lower = body.toLowerCase();
        for (String w : SKIP_WORDS) {
            if (lower.contains(w)) return 0; // OTP/PIN kabhi nahi
        }
        boolean bankSender = false;
        if (from != null) {
            String f = from.toUpperCase();
            if (BANK_SENDER.matcher(f).matches()) bankSender = true;
            for (String h : BANK_HINTS) if (f.contains(h)) { bankSender = true; break; }
        }
        boolean hasPaymentWord = false;
        for (String w : PAYMENT_WORDS) if (lower.contains(w)) { hasPaymentWord = true; break; }
        if (!bankSender && !hasPaymentWord) return 0;
        if (!hasPaymentWord) return 0;
        for (String w : DEBIT_WORDS) if (lower.contains(w)) return 0;
        return 1;
    }

    @Override
    public void onReceive(Context ctx, Intent intent) {
        if (intent == null || !Telephony.Sms.Intents.SMS_RECEIVED_ACTION.equals(intent.getAction())) return;

        Bundle bundle = intent.getExtras();
        if (bundle == null) return;

        Object[] pdus = (Object[]) bundle.get("pdus");
        if (pdus == null) return;

        StringBuilder body = new StringBuilder();
        String from = "";
        long ts = 0;
        for (Object pdu : pdus) {
            SmsMessage msg = SmsMessage.createFromPdu((byte[]) pdu, bundle.getString("format"));
            if (msg != null) {
                body.append(msg.getMessageBody() == null ? "" : msg.getMessageBody());
                from = msg.getOriginatingAddress() == null ? "" : msg.getOriginatingAddress();
                if (msg.getTimestampMillis() > ts) ts = msg.getTimestampMillis();
            }
        }
        if (body.length() == 0) return;

        // Privacy filter: sirf payment-related bank SMS aage jayenge
        if (decide(from, body.toString()) != 1) {
            Store.log(ctx.getApplicationContext(), "SMS SKIP (payment-related nahi hai)");
            return;
        }

        try {
            JSONObject json = new JSONObject();
            json.put("from", from);
            json.put("text", body.toString());
            if (ts > 0) json.put("timestamp", ts);
            Sender.sendAsync(ctx, "/api/webhook/sms", json);
        } catch (Exception ignored) {
        }
    }
}
