package app.digitalmemory.archive;

import android.Manifest;
import android.app.Activity;
import android.app.DownloadManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.os.Message;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.PermissionRequest;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

/**
 * Thin, signed wrapper around the deployed Digital Memory web app.
 * No credentials are embedded: the app opens the real site, which shows the locked
 * screen until the owner enrolls this device once. The session cookie then persists
 * in the WebView, so later launches open straight into the app with no password.
 */
public class MainActivity extends Activity {

    private static final String APP_URL = "https://digital-memory.elsayedabosama1.workers.dev/";
    private static final int FILE_CHOOSER_REQUEST = 4242;
    private static final int MICROPHONE_REQUEST = 4343;

    private WebView webView;
    private WebView pickerView;
    private FrameLayout pickerLayer;
    private ValueCallback<Uri[]> fileCallback;
    private PermissionRequest pendingMicrophoneRequest;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);

        webView = new WebView(this);
        // Google's Photos picker needs its own cross-site cookies to confirm a selection;
        // the previous call set this on a throwaway WebView, so the real one kept the default.
        cookies.setAcceptThirdPartyCookies(webView, true);
        webView.setLayoutParams(new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        webView.setBackgroundColor(0xFF0B1220);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setGeolocationEnabled(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setUserAgentString(settings.getUserAgentString() + " DigitalMemoryApp/1.0");
        // The Photos picker opens in a popup window (window.open). Without this the
        // WebView has nowhere to put it and the link escapes to the system browser,
        // which has no Google session and lands on the "get the app" page.
        settings.setSupportMultipleWindows(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String host = uri.getHost() == null ? "" : uri.getHost();
                // Google's sign-in and picker pages must stay inside the app: the app's
                // WebView is where the Google session lives, the system browser has none.
                if (host.endsWith("elsayedabosama1.workers.dev")
                        || host.endsWith("google.com")
                        || host.endsWith("googleusercontent.com")
                        || host.endsWith("gstatic.com")) {
                    return false;
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) {
                    // no handler installed for this scheme; keep the user in the app
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                CookieManager.getInstance().flush();
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) {
                    fileCallback.onReceiveValue(null);
                }
                fileCallback = callback;
                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                String[] accept = params.getAcceptTypes();
                if (accept != null && accept.length > 0 && accept[0] != null && accept[0].contains("/")) {
                    intent.setType(accept[0].split(",")[0].trim());
                }
                try {
                    startActivityForResult(Intent.createChooser(intent, "اختيار ملف"), FILE_CHOOSER_REQUEST);
                    return true;
                } catch (Exception error) {
                    fileCallback = null;
                    return false;
                }
            }

            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                openPickerWindow(resultMsg);
                return true;
            }

            @Override
            public void onPermissionRequest(PermissionRequest request) {
                // In-app recording uses getUserMedia; grant only audio capture, and only
                // after the Android runtime permission is actually held.
                boolean wantsAudio = false;
                for (String resource : request.getResources()) {
                    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
                        wantsAudio = true;
                        break;
                    }
                }
                if (!wantsAudio) {
                    request.deny();
                    return;
                }
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                    return;
                }
                pendingMicrophoneRequest = request;
                requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, MICROPHONE_REQUEST);
            }
        });

        webView.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition, String mimeType, long contentLength) {
                try {
                    DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
                    String cookie = CookieManager.getInstance().getCookie(url);
                    if (cookie != null) {
                        request.addRequestHeader("Cookie", cookie);
                    }
                    request.addRequestHeader("User-Agent", userAgent);
                    if (mimeType != null) {
                        request.setMimeType(mimeType);
                    }
                    request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                    request.setDestinationInExternalFilesDir(MainActivity.this, Environment.DIRECTORY_DOWNLOADS,
                            URLUtil.guessFileName(url, contentDisposition, mimeType));
                    DownloadManager manager = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
                    if (manager != null) {
                        manager.enqueue(request);
                        Toast.makeText(MainActivity.this, "جارٍ تنزيل الملف", Toast.LENGTH_SHORT).show();
                    }
                } catch (Exception error) {
                    Toast.makeText(MainActivity.this, "تعذر بدء التنزيل", Toast.LENGTH_SHORT).show();
                }
            }
        });

        setContentView(webView);
        webView.loadUrl(APP_URL);
    }

    /**
     * Shows Google's picker (or its sign-in) in a full-screen WebView on top of the app.
     * It shares the app's cookie jar, so the account that was connected here is the one
     * the picker sees, and the page underneath keeps polling the picker session.
     */
    private void openPickerWindow(Message resultMsg) {
        closePickerWindow();
        pickerLayer = new FrameLayout(this);
        pickerLayer.setBackgroundColor(0xFF0B1220);

        pickerView = new WebView(this);
        CookieManager.getInstance().setAcceptThirdPartyCookies(pickerView, true);
        WebSettings pickerSettings = pickerView.getSettings();
        pickerSettings.setJavaScriptEnabled(true);
        pickerSettings.setDomStorageEnabled(true);
        pickerSettings.setSupportMultipleWindows(false);
        pickerSettings.setUserAgentString(pickerSettings.getUserAgentString() + " DigitalMemoryApp/1.0");
        pickerView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return false;
            }
        });
        pickerView.setWebChromeClient(new WebChromeClient());

        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundColor(0xFF111C33);
        TextView close = new TextView(this);
        close.setText("إغلاق صفحة Google");
        close.setTextColor(0xFFFFFFFF);
        close.setPadding(36, 26, 36, 26);
        close.setTextSize(14);
        close.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                closePickerWindow();
            }
        });
        bar.addView(close);

        pickerLayer.addView(pickerView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        pickerLayer.addView(bar, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP));
        addContentView(pickerLayer, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
        transport.setWebView(pickerView);
        resultMsg.sendToTarget();
    }

    private void closePickerWindow() {
        if (pickerLayer != null) {
            ViewGroup parent = (ViewGroup) pickerLayer.getParent();
            if (parent != null) {
                parent.removeView(pickerLayer);
            }
            pickerLayer = null;
        }
        if (pickerView != null) {
            pickerView.destroy();
            pickerView = null;
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (requestCode == MICROPHONE_REQUEST) {
            boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            PermissionRequest pending = pendingMicrophoneRequest;
            pendingMicrophoneRequest = null;
            if (pending != null) {
                if (granted) {
                    pending.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                } else {
                    pending.deny();
                }
            }
            return;
        }
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST) {
            Uri[] result = null;
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                result = new Uri[]{data.getData()};
            }
            if (fileCallback != null) {
                fileCallback.onReceiveValue(result);
                fileCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK && pickerLayer != null) {
            closePickerWindow();
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_BACK && webView != null && webView.canGoBack()) {
            webView.goBack();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
        if (webView != null) {
            webView.onPause();
        }
        if (pickerView != null) {
            pickerView.onPause();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (pickerView != null) {
            pickerView.onResume();
        }
        if (webView != null) {
            webView.onResume();
        }
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
