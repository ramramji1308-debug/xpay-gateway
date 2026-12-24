package com.famgateway.admin;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

/** Admin app: pehle server URL dalo, phir gateway ka /admin panel WebView me khulta hai.
 *  File upload (QR/logo) ke liye onShowFileChooser implement hai — Gallery khulegi. */
public class MainActivity extends Activity {

    private WebView web;
    private SharedPreferences prefs;
    private ValueCallback<Uri[]> filePathCallback;
    private static final int FILE_CHOOSER_REQUEST = 1001;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences("famgateway_admin", MODE_PRIVATE);
        String url = prefs.getString("serverUrl", "").trim();

        if (url.isEmpty()) {
            showUrlForm();
        } else {
            openAdmin(url);
        }
    }

    private void showUrlForm() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        int pad = (int) (20 * getResources().getDisplayMetrics().density);
        root.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(this);
        title.setText("XPAY Admin");
        title.setTextSize(22);
        title.setTypeface(title.getTypeface(), android.graphics.Typeface.BOLD);
        root.addView(title);

        TextView desc = new TextView(this);
        desc.setText("\nApne gateway server ka URL dalo. Jaise:\n• https://xpay-gateway.onrender.com\n• http://192.168.1.5:3000 (ek hi WiFi par test ke liye)");
        root.addView(desc);

        EditText field = new EditText(this);
        field.setHint("https://xpay-gateway.onrender.com");
        field.setInputType(android.text.InputType.TYPE_TEXT_VARIATION_URI);
        root.addView(field);

        Button btn = new Button(this);
        btn.setText("Admin Panel Kholo");
        btn.setOnClickListener(v -> {
            String url = field.getText().toString().trim();
            if (url.isEmpty()) {
                Toast.makeText(this, "Pehle server URL dalo", Toast.LENGTH_SHORT).show();
                return;
            }
            prefs.edit().putString("serverUrl", url).apply();
            openAdmin(url);
        });
        root.addView(btn);

        TextView tip = new TextView(this);
        tip.setText("\nTip: URL badalne ke liye app ka data clear karo (Settings → Apps → XPAY Admin → Clear storage), ya browser me seedha /admin kholo.");
        tip.setTextSize(13);
        root.addView(tip);

        setContentView(root);
    }

    private void openAdmin(String baseUrl) {
        String base = baseUrl.endsWith("/") ? baseUrl.substring(0, baseUrl.length() - 1) : baseUrl;
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setTextZoom(100);
        web.setWebViewClient(new WebViewClient());
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> filePathCallback, FileChooserParams params) {
                MainActivity.this.filePathCallback = filePathCallback;
                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("image/*");
                try {
                    startActivityForResult(Intent.createChooser(intent, "QR Photo Chuno"), FILE_CHOOSER_REQUEST);
                } catch (Exception e) {
                    // Gallery app na ho to camera fallback
                    Intent cam = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                    try { startActivityForResult(cam, FILE_CHOOSER_REQUEST); }
                    catch (Exception ex) { MainActivity.this.filePathCallback = null; return false; }
                }
                return true;
            }
        });
        web.loadUrl(base + "/admin");
        setContentView(web);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_REQUEST && filePathCallback != null) {
            Uri[] results = null;
            if (resultCode == Activity.RESULT_OK && data != null) {
                if (data.getDataString() != null) {
                    results = new Uri[]{Uri.parse(data.getDataString())};
                } else if (data.getClipData() != null) {
                    int count = data.getClipData().getItemCount();
                    results = new Uri[count];
                    for (int i = 0; i < count; i++) results[i] = data.getClipData().getItemAt(i).getUri();
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        }
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }
}
