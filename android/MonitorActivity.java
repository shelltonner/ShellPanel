package io.shellpanel.monitor;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.KeyguardManager;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.ConnectivityManager;
import android.os.Bundle;
import android.os.Handler;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import org.json.JSONObject;

public final class MonitorActivity extends Activity implements Session.Listener, PairScanner.Callback {
    private static final String PAGE = LocalAssets.PAGE;
    private static final int CAMERA = 1, MIC = 2;
    private static final int INK = 0xff0b0e13, TEXT = 0xfff5f7fc, SUB = 0xffa5afbf, BLUE = 0xff5595ff;
    private static final int MATCH = ViewGroup.LayoutParams.MATCH_PARENT;
    private static final int WRAP = ViewGroup.LayoutParams.WRAP_CONTENT;
    private enum Page { WELCOME, SCAN, PAIR, DISPLAY, SETTINGS }

    private final Handler main = new Handler();
    private final Object ownership = new Object();
    private SharedPreferences store;
    private FrameLayout root;
    private WebView monitor;
    private TextView hint;
    private PairScanner scanner;
    private Page page;
    private Session current;
    private volatile Peer saved;
    private boolean foreground;
    private boolean waiting;
    private boolean loaded;
    private boolean paused;
    private boolean destroying;
    private String problem = "";
    private int retries;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON |
                WindowManager.LayoutParams.FLAG_SECURE);
        root = new FrameLayout(this);
        root.setBackgroundColor(INK);
        setContentView(root);
        store = getSharedPreferences("devices", MODE_PRIVATE);
        try {
            if (store.contains("peer")) saved = new Peer(store.getString("peer", ""));
        } catch (Exception invalid) {
            store.edit().clear().apply();
        }
        page = saved == null ? Page.WELCOME : Page.DISPLAY;
    }

    private void immersive() {
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN |
                View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN |
                View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY |
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
    }

    @Override protected void onResume() {
        super.onResume();
        foreground = true;
        immersive();
        if (monitor != null) monitor.onResume();
        if (page == Page.PAIR) page = saved == null ? Page.WELCOME : Page.DISPLAY;
        if (page == Page.SCAN && !granted(Manifest.permission.CAMERA)) page = Page.WELCOME;
        render();
        main.post(watchdog);
    }

    @Override protected void onPause() {
        foreground = false;
        disconnect();
        releaseScanner();
        main.removeCallbacks(watchdog);
        main.removeCallbacks(retry);
        if (monitor != null) monitor.onPause();
        super.onPause();
    }

    @Override protected void onDestroy() {
        destroying = true;
        main.removeCallbacksAndMessages(null);
        if (monitor != null) {
            monitor.removeJavascriptInterface("Native");
            root.removeView(monitor);
            monitor.destroy();
            monitor = null;
        }
        super.onDestroy();
    }

    @Override public void onWindowFocusChanged(boolean focus) {
        super.onWindowFocusChanged(focus);
        if (focus) immersive();
        else if (current != null) current.mute();
    }

    private final Runnable retry = () -> {
        if (foreground && !paused && page == Page.DISPLAY && current == null && saved != null) {
            connect(saved, false);
        }
    };

    private final Runnable watchdog = new Runnable() {
        @Override public void run() {
            if (!foreground) return;
            if (current != null && current.stalled()) {
                Session stale = current;
                stale.stopSession();
                disconnected(stale, "连接超时，请检查两端网络", saved != null);
            }
            if (current != null && locked()) disconnect();
            else if (current == null && saved != null && !paused && page == Page.DISPLAY &&
                    !waiting && !locked()) retry.run();
            main.postDelayed(this, 240);
        }
    };

    private boolean locked() {
        return getSystemService(KeyguardManager.class).isKeyguardLocked();
    }

    private void releaseScanner() {
        if (scanner != null) scanner.release();
        scanner = null;
    }

    private void disconnect() {
        Session old;
        synchronized (ownership) {
            old = current;
            current = null;
        }
        if (old != null) old.stopSession();
        main.removeCallbacks(retry);
        waiting = false;
        offline();
    }

    private void connect(Peer peer, boolean pairing) {
        if (current != null || !foreground || paused || locked()) return;
        Session session = new Session(getSystemService(ConnectivityManager.class), this, peer, pairing);
        synchronized (ownership) { current = session; }
        waiting = false;
        session.start();
    }

    @Override public boolean paired(Session session, String credentials) {
        try {
            Peer peer = new Peer(credentials);
            synchronized (ownership) {
                if (session != current) return false;
                if (!store.edit().putString("peer", credentials).commit()) {
                    throw new IllegalStateException();
                }
                saved = peer;
            }
            main.post(() -> {
                if (current != session || !foreground) return;
                page = Page.DISPLAY;
                problem = "";
                render();
            });
            return true;
        } catch (Exception error) {
            disconnected(session, "无法保存配对，请检查手机可用空间后重试", false);
            return false;
        }
    }

    @Override public void frame(Session session, String json) {
        main.post(() -> {
            if (session != current || !foreground || page != Page.DISPLAY || !loaded) return;
            retries = 0;
            problem = "";
            String quoted = JSONObject.quote(json).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
            monitor.evaluateJavascript("window.receive(JSON.parse(" + quoted + "))", null);
        });
    }

    @Override public void disconnected(Session session, String message, boolean reconnect) {
        main.post(() -> {
            if (session != current || !foreground) return;
            synchronized (ownership) { current = null; }
            problem = message;
            offline();
            if (page == Page.PAIR) {
                page = Page.WELCOME;
                render();
            } else if (page == Page.DISPLAY && reconnect) {
                waiting = true;
                main.postDelayed(retry, Math.min(8000, 800L << Math.min(4, retries++)));
            } else if (page == Page.DISPLAY) {
                paused = true;
                page = Page.SETTINGS;
                render();
            } else if (page == Page.SETTINGS) {
                render();
            }
        });
    }

    @Override public void microphoneError(Session session) {
        main.post(() -> {
            if (current == session && foreground) show("采音已停止，请检查麦克风权限和占用情况");
        });
    }

    private void offline() {
        if (loaded && monitor != null) {
            monitor.evaluateJavascript("window.receive({online:false,at:Date.now(),mic:'off'," +
                    "presets:[],sensors:[],talk:0})", null);
        }
    }

    private final class Bridge {
        @JavascriptInterface public void settings() {
            main.post(() -> {
                if (!canControl()) return;
                if (current != null) current.mute();
                page = Page.SETTINGS;
                render();
            });
        }

        @JavascriptInterface public void toggleMic() {
            main.post(() -> {
                if (!canControl() || current == null) return;
                if (!current.hasAudio()) {
                    show("请先在电脑端启用语音并保存设置");
                } else if (!granted(Manifest.permission.RECORD_AUDIO)) {
                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, MIC);
                } else if (current.toggle()) {
                    show("麦克风待命，请在电脑上按住说话键");
                } else {
                    show("麦克风已静音");
                }
            });
        }
    }

    private boolean canControl() {
        return foreground && page == Page.DISPLAY && !destroying && loaded &&
                hasWindowFocus() && !locked() && PAGE.equals(monitor.getUrl());
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void setupWebView() {
        monitor = new WebView(this);
        monitor.setBackgroundColor(Color.BLACK);
        WebSettings settings = monitor.getSettings();
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        // Assets use a virtual HTTPS origin. Intercept every request below and
        // return 404 for anything else, without relying on network fallback.
        settings.setBlockNetworkLoads(true);
        settings.setDomStorageEnabled(true);
        settings.setJavaScriptEnabled(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        monitor.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return true;
            }

            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                // A single local origin also permits FontFace on WebViews that isolate file: resources.
                String file = LocalAssets.file(request.getUrl().toString());
                if (file != null && "GET".equals(request.getMethod())) {
                    try {
                        InputStream data = getAssets().open(file);
                        String type = LocalAssets.mime(file);
                        return new WebResourceResponse(type, type.startsWith("font/") ? null : "UTF-8", data);
                    } catch (IOException missing) {
                        // Fail closed when the APK is incomplete.
                    }
                }
                return new WebResourceResponse("text/plain", "UTF-8", 404, "Missing asset",
                        null, new ByteArrayInputStream(new byte[0]));
            }

            @Override public void onPageFinished(WebView view, String url) {
                if (!destroying && PAGE.equals(url)) {
                    loaded = true;
                    if (current == null) offline();
                }
            }
        });
        monitor.addJavascriptInterface(new Bridge(), "Native");
        monitor.loadUrl(PAGE);
    }

    private void render() {
        releaseScanner();
        if (!foreground || destroying) return;
        root.removeAllViews();
        if (page == Page.DISPLAY) {
            if (monitor == null) setupWebView();
            root.addView(monitor, MATCH, MATCH);
            if (current == null && !waiting) retry.run();
            return;
        }
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.HORIZONTAL);
        body.setGravity(Gravity.CENTER);
        body.setPadding(dp(30), dp(12), dp(30), dp(12));
        root.addView(body, MATCH, MATCH);
        boolean scan = page == Page.SCAN;
        if (scan) {
            FrameLayout box = new FrameLayout(this);
            int side = Math.min(getResources().getDisplayMetrics().heightPixels - dp(52),
                    getResources().getDisplayMetrics().widthPixels / 2 - dp(50));
            box.setBackgroundColor(0xff151d28);
            box.setClipChildren(true);
            scanner = new PairScanner(this, this);
            box.addView(scanner, new FrameLayout.LayoutParams(MATCH, MATCH, Gravity.CENTER));
            body.addView(box, new LinearLayout.LayoutParams(side, side));
        }
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        body.addView(scroll, new LinearLayout.LayoutParams(0, MATCH, 1));
        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setGravity(Gravity.CENTER_VERTICAL);
        column.setPadding(scan ? dp(28) : 0, dp(8), 0, dp(8));
        FrameLayout.LayoutParams layout = new FrameLayout.LayoutParams(dp(460), WRAP, Gravity.CENTER_HORIZONTAL);
        if (scan || getResources().getDisplayMetrics().widthPixels < dp(540)) layout.width = MATCH;
        scroll.addView(column, layout);
        label(column, "ShellPanel", 17, BLUE, true, 0);
        switch (page) {
            case SCAN:
                label(column, "扫描电脑配对码", 25, TEXT, true, 12);
                hint = label(column, "把完整二维码对准左侧取景框。扫码后相机会自动关闭。", 14, SUB, false, 10);
                button(column, "取消扫码", false, this::returnHome);
                break;
            case PAIR:
                label(column, "正在验证电脑", 25, TEXT, true, 12);
                label(column, "请保持两台设备连接同一局域网。", 14, SUB, false, 10);
                button(column, "取消配对", false, this::returnHome);
                break;
            case SETTINGS:
                label(column, "配对设置", 25, TEXT, true, 10);
                label(column, saved == null ? "没有配对的电脑" :
                        "电脑  " + saved.address.getHostAddress() + "    ·    本地连接", 15, SUB, false, 6);
                if (!problem.isEmpty()) label(column, problem, 14, 0xffffbe73, false, 6);
                button(column, paused ? "重新连接" : "返回监控", true, this::returnHome);
                if (!paused) button(column, "暂停连接", false, () -> {
                    paused = true;
                    problem = "已暂停传输";
                    disconnect();
                    render();
                });
                if (saved != null) button(column, "解除配对", false, this::confirmForget);
                break;
            default:
                label(column, "连接你的电脑", 27, TEXT, true, 10);
                label(column, "手机与电脑接入同一局域网。在电脑端打开「配对手机」，然后扫描屏幕上的二维码。", 15, SUB, false, 10);
                if (!problem.isEmpty()) label(column, problem, 14, 0xffffbe73, false, 8);
                button(column, "扫码配对", true, this::startScan);
                label(column, "相机仅用于识别配对码。使用监控无需录音权限。", 12, SUB, false, 12);
        }
    }

    private void returnHome() {
        paused = false;
        disconnect();
        problem = "";
        retries = 0;
        page = saved == null ? Page.WELCOME : Page.DISPLAY;
        render();
    }

    private void confirmForget() {
        new AlertDialog.Builder(this).setTitle("解除这台电脑的配对？")
                .setMessage("手机将清除连接信息。若电脑离线，还需在电脑端撤销配对。")
                .setNegativeButton("取消", null).setPositiveButton("解除配对", (dialog, which) -> {
                    Session revoked;
                    synchronized (ownership) {
                        revoked = current;
                        current = null;
                        saved = null;
                        store.edit().clear().commit();
                    }
                    if (revoked != null) revoked.forget(sent -> main.post(() -> {
                        if (!destroying) show(sent ? "已发送解除请求，请核对电脑端状态" : "请在电脑端撤销原配对");
                    }));
                    else show("请在电脑端撤销原配对");
                    returnHome();
                }).show();
    }

    private void startScan() {
        if (!granted(Manifest.permission.CAMERA)) {
            requestPermissions(new String[]{Manifest.permission.CAMERA}, CAMERA);
            return;
        }
        problem = "";
        page = Page.SCAN;
        render();
    }

    private boolean granted(String permission) {
        return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        boolean accepted = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
        if (code == CAMERA && page == Page.WELCOME) {
            if (accepted) startScan();
            else {
                problem = "扫码需要相机权限，可以在应用设置中允许后重试";
                render();
            }
        } else if (code == MIC) {
            show(accepted ? "已授权，请再次点按麦克风进入待命" : "麦克风保持关闭，监控可继续使用");
        }
    }

    @Override public void scan(Peer peer) {
        if (!foreground || page != Page.SCAN) return;
        page = Page.PAIR;
        render();
        connect(peer, true);
    }

    @Override public void scanError(String message) {
        if (page == Page.SCAN && foreground) hint.setText(message);
    }

    @Override public void onBackPressed() {
        if (page == Page.WELCOME || (page == Page.SETTINGS && paused)) finish();
        else if (page == Page.DISPLAY) {
            if (current != null) current.mute();
            page = Page.SETTINGS;
            render();
        } else returnHome();
    }

    private TextView label(LinearLayout parent, String text, int size, int color, boolean bold, int top) {
        TextView view = new TextView(this);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setText(text);
        view.setLineSpacing(dp(2), 1);
        if (bold) view.setTypeface(Typeface.DEFAULT_BOLD);
        row(parent, view, top);
        return view;
    }

    private void button(LinearLayout parent, String text, boolean primary, Runnable action) {
        Button button = new Button(this);
        button.setText(text);
        button.setTextColor(primary ? 0xff071624 : TEXT);
        button.setTextSize(15);
        button.setTypeface(Typeface.DEFAULT_BOLD);
        button.setMinimumHeight(dp(48));
        GradientDrawable shape = new GradientDrawable();
        shape.setCornerRadius(dp(12));
        shape.setColor(primary ? BLUE : 0xff222935);
        button.setBackground(shape);
        button.setOnClickListener(v -> action.run());
        row(parent, button, primary ? 20 : 10);
    }

    private void row(LinearLayout column, View child, int top) {
        LinearLayout.LayoutParams layout = new LinearLayout.LayoutParams(MATCH, WRAP);
        layout.topMargin = dp(top);
        column.addView(child, layout);
    }

    private int dp(int units) {
        return Math.round(units * getResources().getDisplayMetrics().density);
    }

    private void show(String message) {
        Toast.makeText(this, message, Toast.LENGTH_SHORT).show();
    }
}
