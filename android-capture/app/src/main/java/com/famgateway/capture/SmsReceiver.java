package com.famgateway.capture;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.provider.Telephony;
import android.telephony.SmsMessage;

import org.json.JSONObject;

/** Har incoming SMS padh ke gateway ko bhejta hai. Server khud decide karega credit hai ya nahi. */
public class SmsReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context ctx, Intent intent) {
        if (intent == null || !Telephony.Sms.Intents.SMS_RECEIVED_ACTION.equals(intent.getAction())) return;

        Bundle bundle = intent.getExtras();
        if (bundle == null) return;

        Object[] pdus = (Object[]) bundle.get("pdus");
        if (pdus == null) return;

        StringBuilder body = new StringBuilder();
        String from = "";
        for (Object pdu : pdus) {
            SmsMessage msg = SmsMessage.createFromPdu((byte[]) pdu, bundle.getString("format"));
            if (msg != null) {
                body.append(msg.getMessageBody() == null ? "" : msg.getMessageBody());
                from = msg.getOriginatingAddress() == null ? "" : msg.getOriginatingAddress();
            }
        }
        if (body.length() == 0) return;

        try {
            JSONObject json = new JSONObject();
            json.put("from", from);
            json.put("text", body.toString());
            Sender.sendAsync(ctx, "/api/webhook/sms", json);
        } catch (Exception ignored) {
        }
    }
}
