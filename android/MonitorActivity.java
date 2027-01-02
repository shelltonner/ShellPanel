package io.shellpanel.monitor;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.KeyguardManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.BatteryManager;
import android.provider.Settings;
import android.net.Uri;
import android.app.NotificationManager;
import android.widget.ImageView;
import android.widget.CheckBox;
import android.os.PowerManager;
import android.os.SystemClock;
import android.view.MotionEvent;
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
    private static final int INK = Color.BLACK, TEXT = 0xfff7f7f7, SUB = 0xffbbbbbb;
    private static final int ACCENT = 0xffffc935;
    private Typeface han, mono;
    private boolean powered;
    private long checkedPowerAt;
    private AlertDialog modal;
    private static final int MATCH = ViewGroup.LayoutParams.MATCH_PARENT;
    private static final int WRAP = ViewGroup.LayoutParams.WRAP_CONTENT;
    private enum Page { WELCOME, SCAN, PAIR, DISPLAY, SETTINGS }

    private final Handler main = new Handler();
    private final Object ownership = new Object();
    private SharedPreferences store;
    private SharedPreferences voice;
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
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        root = new FrameLayout(this);
        root.setBackgroundColor(INK);
        setContentView(root);
        store = getSharedPreferences("devices", MODE_PRIVATE);
        // Keep an explicit mute across restarts and even a reset of the pairing store.
        voice = getSharedPreferences("voice", MODE_PRIVATE);
        try {
            if (store.contains("peer")) saved = new Peer(store.getString("peer", ""));
        } catch (Exception invalid) {
            store.edit().clear().apply();
        }
        han = Typeface.createFromAsset(getAssets(), "panel-ui.ttf");
        mono = Typeface.createFromAsset(getAssets(), "mono.ttf");
        dedicated = store.getBoolean("dedicated", false);
        lockPreview = dedicated && store.getBoolean("lockPreview", false);
        autoDismiss = lockPreview && store.getBoolean("autoDismiss", false);
        page = saved == null ? Page.WELCOME : Page.DISPLAY;
        observeScreen();
    }

    private void immersive() {
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN |
                View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN |
                View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY |
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
    }

    private final PowerPolicy power = new PowerPolicy();
    private boolean dedicated, lockPreview, left, watching, retaining, wakeSent, checkingSleep;
    private boolean connected, lockedWindow, serviceFailed, lastKeep;
    private boolean autoDismiss;
    private boolean powerTrigger;
    private long dismissStart;
    private int attempt;
    private TextView desktopLabel;
    private String desktopVersion = "";
    private long retainUntil;
    private int lastMode = -1;
    private boolean lastStartup;
    private boolean receiverRegistered;
    private static final int NOTICES = 3;
    private final BroadcastReceiver screenEvents = new BroadcastReceiver() {
        @Override public void onReceive(Context ctx, Intent intent) {
            if (destroying) return;
            String action = intent.getAction();
            if (Intent.ACTION_POWER_CONNECTED.equals(action) || Intent.ACTION_POWER_DISCONNECTED.equals(action)) {
                powered = Intent.ACTION_POWER_CONNECTED.equals(action) && externalPower();
                boolean ready = activePanel() && (foreground || watching || checkingSleep);
                power.powerChanged(powered, ready, now());
                if (!powered && powerTrigger) cancelDismiss();
                updatePower();
                if (powered && ready) {
                    if (!interactive()) {
                        setTurnScreenOn(true);
                        PowerService.pulse(MonitorActivity.this);
                    }
                    scheduleDismiss(true);
                    tryNow();
                }
            } else if (Intent.ACTION_SCREEN_ON.equals(action)) {
                // Screen-on can precede authentication. Do not require a second wake event.
                if (watching) {
                    updatePower();
                    tryNow();
                }
            } else if (Intent.ACTION_SCREEN_OFF.equals(action)) {
                cancelDismiss();
                power.cancelStartup();
                if (current != null) current.mute();
                if (canStandBy() && !interactive()) {
                    checkingSleep = false;
                    watching = true;
                    main.removeCallbacks(confirmSleep);
                    updatePower();
                    main.removeCallbacks(watchdog);
                    main.post(watchdog);
                } else if (!watching || wakeSent) {
                    endBackground();
                    if (!foreground || locked()) disconnect();
                }
            } else if (Intent.ACTION_USER_PRESENT.equals(action) && foreground) {
                cancelDismiss();
                updatePower();
                tryNow();
            }
        }
    };

    // Some devices send onPause before PowerManager reports screen-off. Never
    // interpret an ordinary app switch, notification shade or prompt as sleep.
    private final Runnable confirmSleep = this::checkSleep;

    private void checkSleep() {
        if (!checkingSleep || foreground || destroying) return;
        checkingSleep = false;
        if (!interactive() && canStandBy()) {
            watching = true;
            updatePower();
            main.removeCallbacks(watchdog);
            main.post(watchdog);
        } else {
            endBackground();
            disconnect();
        }
    }

    private void observeScreen() {
        IntentFilter filter = new IntentFilter(Intent.ACTION_SCREEN_OFF);
        filter.addAction(Intent.ACTION_USER_PRESENT);
        filter.addAction(Intent.ACTION_SCREEN_ON);
        filter.addAction(Intent.ACTION_POWER_CONNECTED);
        filter.addAction(Intent.ACTION_POWER_DISCONNECTED);
        powered = externalPower();
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(screenEvents, filter, RECEIVER_NOT_EXPORTED);
        else registerReceiver(screenEvents, filter);
        receiverRegistered = true;
    }

    private boolean externalPower() {
        Intent battery = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        return battery != null && battery.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0;
    }

    private void tryNow() {
        if (!onDisplay() || !eligible()) return;
        if (current != null && current.stalled()) disconnect();
        if (current == null) {
            main.removeCallbacks(retry);
            retries = 0;
            retry.run();
        }
    }

    private long now() { return SystemClock.elapsedRealtime(); }
    private boolean interactive() { return getSystemService(PowerManager.class).isInteractive(); }
    private boolean locked() { return getSystemService(KeyguardManager.class).isKeyguardLocked(); }
    private boolean onDisplay() { return page == Page.DISPLAY && saved != null && !paused; }

    private boolean activePanel() {
        return dedicated && onDisplay() && !left && !destroying && !isFinishing();
    }

    private boolean secured() {
        KeyguardManager guard = getSystemService(KeyguardManager.class);
        return guard.isKeyguardSecure() || guard.isDeviceSecure();
    }

    // Only power restoration or the first verified frame of a new connection
    // starts a finite series. Never send a gesture or interact with other apps.
    private final Runnable dismissSlide = this::tryDismiss;

    private void cancelDismiss() {
        main.removeCallbacks(dismissSlide);
        powerTrigger = false;
        attempt = 0;
    }

    private void scheduleDismiss(boolean fromPower) {
        cancelDismiss();
        if (!activePanel() || !autoDismiss || !lockPreview || secured()) return;
        if (interactive() && !locked()) return;
        powerTrigger = fromPower;
        dismissStart = now();
        main.post(dismissSlide);
    }

    private void tryDismiss() {
        long elapsed = now() - dismissStart;
        if (!activePanel() || !autoDismiss || !lockPreview || elapsed > 5000) return;
        boolean valid = powerTrigger ? powered && externalPower() : connected && current != null;
        if (!valid) return;
        boolean visible = foreground && interactive() && lockedWindow && hasWindowFocus();
        boolean showing = locked();
        boolean secureLock = secured();
        if (secureLock || (visible && !showing)) return;
        if (PowerPolicy.mayDismiss(autoDismiss, lockPreview, visible && showing, secureLock, valid)) {
            try {
                getSystemService(KeyguardManager.class).requestDismissKeyguard(this, null);
            } catch (RuntimeException unavailable) {
                // Leave the read-only panel accessible if the vendor rejects this request.
            }
        }
        int next;
        do { next = PowerPolicy.dismissDelay(++attempt); } while (next >= 0 && next <= elapsed);
        if (next >= 0) main.postDelayed(dismissSlide, next - elapsed);
    }

    private boolean canStandBy() {
        return !destroying && !isFinishing() && PowerService.running(this) &&
                power.mayWatch(dedicated, onDisplay(), paused, left);
    }

    private boolean eligible() {
        if (destroying || paused || isFinishing()) return false;
        if (watching && dedicated && !left && onDisplay() && PowerService.running(this)) return true;
        return foreground && interactive() && (!locked() || (onDisplay() && lockedWindow));
    }

    private void ensureService() {
        if (!dedicated || !onDisplay() || left || destroying || isFinishing()) {
            PowerService.end(this);
        } else if (foreground && !locked() && !serviceFailed && !PowerService.begin(this)) {
            serviceUnavailable();
        }
    }

    void serviceReady() {
        if (destroying || !onDisplay() || !dedicated || left) PowerService.end(this);
        else { PowerService.online(this, connected); updatePower(); }
    }

    void serviceUnavailable() {
        serviceFailed = true;
        if (watching) {
            watching = false;
            if (!foreground) disconnect();
        }
        if (foreground) show("后台监听不可用，仍可在前台使用。请检查系统对应用的限制。");
    }

    void pauseConnection() {
        paused = true;
        page = Page.SETTINGS;
        problem = "已暂停传输";
        endBackground();
        disconnect();
        render();
    }

    private void clearWake() {
        setTurnScreenOn(false);
        if (lockedWindow) {
            lockedWindow = false;
            setShowWhenLocked(false);
        }
    }

    private void endBackground() {
        cancelDismiss();
        power.cancelStartup();
        checkingSleep = watching = retaining = wakeSent = false;
        main.removeCallbacks(confirmSleep);
        PowerService.end(this);
        clearWake();
    }

    private void updatePower() {
        if (destroying) return;
        boolean secure = locked();
        // Prepare the window while the paired display is still visible, before
        // keyguard takes focus. Never put pairing or settings over the lock screen.
        boolean allow = PowerPolicy.preview(dedicated, lockPreview, onDisplay(), left)
                && !isFinishing() && (foreground || watching || checkingSleep);
        if (allow != lockedWindow) {
            lockedWindow = allow;
            setShowWhenLocked(allow);
        }
        boolean visible = foreground && interactive() && !watching && (!secure || allow);
        boolean keep = visible && power.keepOn(dedicated, onDisplay(), now());
        if (keep != lastKeep) {
            lastKeep = keep;
            if (keep) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        }
        boolean present = activePanel();
        // Recheck the sticky battery state even if an OEM skipped its unplug event.
        if (present && (watching || !connected) && now() - checkedPowerAt > 15000) {
            checkedPowerAt = now();
            powered = externalPower();
            if (!powered) power.cancelStartup();
        }
        PowerService.maintain(this, PowerPolicy.needCpu(powered, present,
                watching || checkingSleep, !connected), !visible);
        int view = PowerPolicy.report(dedicated, visible && onDisplay(), secure);
        if (current != null) {
            boolean controls = visible && !secure && !left && !isFinishing() && canControl();
            current.setDisplay(view, controls, controls && granted(Manifest.permission.RECORD_AUDIO),
                    voice.getBoolean("muted", false));
        }
        boolean startup = power.starting(now());
        if (visible && loaded && onDisplay() && (lastMode != view || lastStartup != startup)) {
            lastMode = view;
            lastStartup = startup;
            String mode = secure ? "locked" : dedicated ? "dedicated" : "normal";
            monitor.evaluateJavascript("if(window.powerState)window.powerState('" + mode + "'," + startup + ")", null);
        }
    }

    @Override protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        left = true;
        if (current != null) current.mute();
        if (dedicated) endBackground();
    }

    @Override protected void onResume() {
        super.onResume();
        foreground = true;
        left = false;
        checkingSleep = watching = retaining = wakeSent = false;
        main.removeCallbacks(confirmSleep);
        setTurnScreenOn(false);
        powered = externalPower();
        if (lockedWindow && !onDisplay()) clearWake();
        immersive();
        if (monitor != null) monitor.onResume();
        if (page == Page.PAIR) page = saved == null ? Page.WELCOME : Page.DISPLAY;
        if (page == Page.SCAN && !granted(Manifest.permission.CAMERA)) page = Page.WELCOME;
        lastMode = -1;
        if (current != null && current.stalled()) disconnect();
        if (!locked()) serviceFailed = false;
        render();
        main.removeCallbacks(watchdog);
        main.post(watchdog);
    }

    @Override protected void onPause() {
        foreground = false;
        if (current != null) current.mute();
        releaseScanner();
        if (monitor != null) monitor.onPause();
        retaining = !isFinishing() && PowerPolicy.retainNormal(dedicated, onDisplay(), paused,
                interactive(), locked(), connected && current != null);
        retainUntil = now() + PowerPolicy.NORMAL_GRACE_MS;
        // A display that goes to sleep while waiting for its peer can keep listening.
        // A user leaving the app or switching off an active display must not re-wake it.
        boolean candidate = canStandBy();
        watching = candidate && !interactive();
        checkingSleep = candidate && !watching;
        if (checkingSleep) main.postDelayed(confirmSleep, 1200);
        if (!retaining && !watching && !checkingSleep) {
            disconnect();
            endBackground();
        }
        updatePower();
        main.removeCallbacks(watchdog);
        if (retaining || watching) main.post(watchdog);
        super.onPause();
    }

    @Override protected void onStop() {
        if (!watching && !retaining && !checkingSleep) endBackground();
        super.onStop();
    }

    @Override protected void onDestroy() {
        destroying = true;
        if (modal != null) modal.dismiss();
        endBackground();
        disconnect();
        if (receiverRegistered) unregisterReceiver(screenEvents);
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
        if (focus) {
            immersive();
            updatePower();
        } else if (current != null) current.mute();
    }

    @Override public boolean dispatchTouchEvent(MotionEvent event) {
        if (locked()) {
            if (lockedWindow && onDisplay() && event.getActionMasked() == MotionEvent.ACTION_UP) {
                getSystemService(KeyguardManager.class).requestDismissKeyguard(this, null);
            }
            return true;
        }
        return super.dispatchTouchEvent(event);
    }

    private final Runnable retry = () -> {
        waiting = false;
        if (eligible() && onDisplay() && current == null) connect(saved, false);
    };

    private final Runnable watchdog = new Runnable() {
        @Override public void run() {
            if (destroying || (!foreground && !retaining && !watching)) return;
            if (retaining && (!interactive() || locked() || now() >= retainUntil)) {
                retaining = false;
                disconnect();
                return;
            }
            if (current != null && current.stalled()) {
                Session stale = current;
                stale.stopSession();
                disconnected(stale, "连接超时，请检查两端网络", saved != null);
            }
            if (foreground && locked() && !lockedWindow && !watching && current != null) disconnect();
            if (current == null && onDisplay() && !waiting && eligible()) retry.run();
            updatePower();
            main.postDelayed(this, foreground ? 250 : 1000);
        }
    };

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
        connected = false;
        if (!powerTrigger) cancelDismiss();
        power.reset();
        PowerService.online(this, false);
        main.removeCallbacks(retry);
        waiting = false;
        offline();
    }

    private void connect(Peer peer, boolean pairing) {
        if (current != null || !eligible() || (pairing && (!foreground || locked()))) return;
        Session session = new Session(getSystemService(ConnectivityManager.class), this, peer, pairing);
        synchronized (ownership) { current = session; }
        waiting = false;
        updatePower();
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
            if (session != current || destroying || session.stalled()) return;
            if (!connected) {
                retries = 0;
                connected = true;
                power.connected();
                desktopVersion = session.desktopVersion();
                if (desktopLabel != null) desktopLabel.setText(desktopText());
                PowerService.online(this, true);
                if (PowerPolicy.mayWake(watching && !wakeSent && dedicated && onDisplay(),
                        interactive(), true, left) && PowerService.running(this)) {
                    wakeSent = true;
                    // Request a wake only on a newly authenticated recovery. A
                    // manual wake is already covered by the independent window policy.
                    updatePower();
                    setTurnScreenOn(true);
                    PowerService.pulse(this);
                }
                updatePower();
                if (foreground || watching) scheduleDismiss(false);
            }
            if (!foreground || page != Page.DISPLAY || !loaded || !interactive() ||
                    (locked() && !lockedWindow)) return;
            retries = 0;
            problem = "";
            String quoted = JSONObject.quote(json).replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
            monitor.evaluateJavascript("window.receive(JSON.parse(" + quoted + "))", null);
        });
    }

    @Override public void disconnected(Session session, String message, boolean reconnect) {
        main.post(() -> {
            if (session != current || destroying) return;
            synchronized (ownership) { current = null; }
            connected = false;
            if (!powerTrigger) cancelDismiss();
            power.reset();
            PowerService.online(this, false);
            problem = message;
            offline();
            updatePower();
            if (retaining) { retaining = false; return; }
            if (!foreground && !watching) return;
            if (page == Page.PAIR) {
                page = Page.WELCOME;
                render();
            } else if (page == Page.DISPLAY && reconnect) {
                waiting = true;
                long delay = PowerPolicy.retryDelay(retries++, watching, dedicated && powered);
                main.postDelayed(retry, delay);
            } else if (page == Page.DISPLAY) {
                paused = true;
                page = Page.SETTINGS;
                endBackground();
                render();
            } else if (page == Page.SETTINGS) {
                render();
            }
        });
    }

    @Override public void level(Session session, double peak) {
        main.post(() -> {
            if (current == session && canControl() && interactive() && session.hasAudio()) {
                monitor.evaluateJavascript("if(window.micLevel)window.micLevel(" + peak + ")", null);
            }
        });
    }

    @Override public void microphoneError(Session session) {
        main.post(() -> {
            if (current == session && foreground) show("采音已停止，请检查麦克风权限和占用情况");
        });
    }

    private void offline() {
        if (!destroying && loaded && monitor != null) {
            monitor.evaluateJavascript("window.receive({online:false,at:Date.now(),mic:'off'," +
                    "presets:[],sensors:[],talk:0})", null);
        }
    }

    private final class Bridge {
        @JavascriptInterface public void theme(int index) {
            main.post(() -> {
                if (destroying || index < 0 || index >= 5 || locked() || !onDisplay()
                        || !foreground || monitor == null || !PAGE.equals(monitor.getUrl())) return;
                store.edit().putInt("theme", index).apply();
            });
        }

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
                } else {
                    boolean muted = !voice.getBoolean("muted", false);
                    voice.edit().putBoolean("muted", muted).apply();
                    updatePower();
                    show(muted ? "麦克风已静音" : "麦克风待命，请在电脑端按说话键");
                }
            });
        }
    }

    private boolean canControl() {
        return foreground && page == Page.DISPLAY && !destroying && loaded && hasWindowFocus() &&
                !locked() && monitor != null && monitor.isShown() && PAGE.equals(monitor.getUrl());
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
                    lastMode = -1;
                    updatePower();
                    if (!connected) offline();
                }
            }
        });
        monitor.addJavascriptInterface(new Bridge(), "Native");
        monitor.loadUrl(PAGE);
    }

    private String phoneVersion() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (PackageManager.NameNotFoundException absent) {
            return "未知";
        }
    }

    private String desktopText() {
        if (desktopVersion.isEmpty()) return "电脑端   未获取";
        return "电脑端   " + desktopVersion + (connected ? "" : "（上次连接）");
    }

    private void render() {
        releaseScanner();
        if (!foreground || destroying) return;
        if (page != Page.SETTINGS && modal != null && modal.isShowing()) modal.dismiss();
        if (!onDisplay()) {
            cancelDismiss();
            power.cancelStartup();
        }
        ensureService();
        lastMode = -1;
        updatePower();
        root.removeAllViews();
        desktopLabel = null;
        if (page == Page.DISPLAY) {
            if (monitor == null) setupWebView();
            root.addView(monitor, MATCH, MATCH);
            if (current == null && !waiting) retry.run();
            return;
        }
        LinearLayout body = new LinearLayout(this);
        body.setGravity(Gravity.CENTER);
        body.setPadding(dp(26), dp(10), dp(26), dp(10));
        root.addView(body, MATCH, MATCH);
        boolean scan = page == Page.SCAN;
        if (scan) {
            int side = Math.max(dp(120), Math.min(getResources().getDisplayMetrics().heightPixels - dp(52),
                    getResources().getDisplayMetrics().widthPixels / 2 - dp(50)));
            FrameLayout box = new FrameLayout(this);
            scanner = new PairScanner(this, this);
            box.addView(scanner, new FrameLayout.LayoutParams(MATCH, MATCH, Gravity.CENTER));
            body.addView(box, new LinearLayout.LayoutParams(side, side));
        } else {
            LinearLayout intro = pane(body, 0.86f);
            intro.setGravity(Gravity.CENTER);
            LinearLayout logo = new LinearLayout(this);
            logo.setGravity(Gravity.CENTER);
            row(intro, logo, 0);
            ImageView icon = new ImageView(this);
            icon.setImageResource(getResources().getIdentifier("mark", "drawable", getPackageName()));
            logo.addView(icon, new LinearLayout.LayoutParams(dp(38), dp(38)));
            TextView brand = new TextView(this);
            brand.setTextSize(23);
            brand.setTypeface(mono);
            brand.setText("ShellPanel");
            brand.setMaxLines(1);
            brand.setTextColor(TEXT);
            brand.setAutoSizeTextTypeUniformWithConfiguration(12, 23, 1, android.util.TypedValue.COMPLEX_UNIT_SP);
            LinearLayout.LayoutParams name = new LinearLayout.LayoutParams(WRAP, WRAP);
            name.setMarginStart(dp(10));
            logo.addView(brand, name);
            label(intro, "手机端   " + phoneVersion(), 13, SUB, false, 6);
            if (page == Page.SETTINGS)
                desktopLabel = label(intro, desktopText(), 13, SUB, false, 2);
            label(intro, page == Page.SETTINGS ? "连接与显示" : "手机监控面板", 16, ACCENT, true, 12);
            String caption = saved == null ? "电脑和手机需在同一个局域网。" :
                    paused ? "连接已暂停" : connected ? "已连接配对电脑" : "等待电脑连接";
            label(intro, caption, 14, SUB, false, 4);
            if (!problem.isEmpty() && !paused) label(intro, problem, 13, 0xffffbd74, false, 8);
            if (page == Page.SETTINGS)
                button(intro, paused ? "重新连接" : "返回监控", true, this::returnHome, !paused);
        }
        LinearLayout column = pane(body, 1.14f);
        if (page != Page.SETTINGS) column.setGravity(Gravity.CENTER);
        switch (page) {
            case SCAN:
                label(column, "扫描电脑配对码", 22, TEXT, true, 0);
                hint = label(column, "", 14, ACCENT, false, 10);
                hint.setVisibility(View.GONE);
                button(column, "取消扫码", false, this::returnHome);
                break;
            case PAIR:
                label(column, "正在验证电脑", 22, TEXT, true, 12);
                label(column, "请保持两台设备连接同一局域网。", 14, SUB, false, 10);
                button(column, "取消配对", false, this::returnHome);
                break;
            case SETTINGS:
                label(column, "显示与电源", 14, ACCENT, true, 0);
                button(column, dedicated ? "显示模式    ·    专用副屏" : "显示模式    ·    普通模式",
                        false, this::chooseMode);
                label(column, dedicated ? "在线时拔线仍常亮，离线按系统时间息屏。重新通电后最多等电脑启动 90 秒。"
                        : "前台常亮。切到后台立即停麦，尝试保留连接 60 秒。", 13, SUB, false, 6);
                if (dedicated) {
                    button(column, autoDismiss && secured() ? "自动解除滑动锁屏    ·    安全锁已阻止" :
                            autoDismiss ? "自动解除滑动锁屏    ·    已开启" : "自动解除滑动锁屏    ·    未开启",
                            false, this::dedicatedSetup);
                    button(column, lockPreview ? "锁屏只读预览    ·    已开启" : "锁屏只读预览    ·    已关闭",
                            false, this::togglePreview);
                    button(column, noticesEnabled() ? "权限与后台运行" : "权限与后台运行    ·    通知未开启",
                            false, this::permissionHelp);
                }
                label(column, "配对电脑", 14, ACCENT, true, 18);
                if (saved != null) label(column, saved.address.getHostAddress(), 14, SUB, false, 4).setTypeface(mono);
                if (!paused) button(column, "暂停连接", false, this::pauseConnection);
                if (saved != null) button(column, "解除配对", false, this::confirmForget);
                break;
            default:
                label(column, "连接你的电脑", 22, TEXT, true, 0);
                label(column, "打开电脑端 ShellPanel，点「配对手机」生成二维码，再用手机扫描。", 15, SUB, false, 12);
                button(column, "扫码配对", true, this::startScan);
                label(column, "仅扫码时使用相机。监控不需要录音权限。", 12, SUB, false, 12);
        }
    }

    private LinearLayout pane(LinearLayout parent, float weight) {
        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setGravity(Gravity.CENTER_VERTICAL);
        column.setPadding(dp(16), dp(14), dp(16), dp(14));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, MATCH, weight);
        lp.setMargins(dp(6), 0, dp(6), 0);
        parent.addView(framedScroll(column, true), lp);
        return column;
    }

    // Keep the outline fixed above the scrolling content, including overscroll
    // and button ripples. Only the inset viewport moves inside the frame.
    private FrameLayout framedScroll(LinearLayout column, boolean fill) {
        FrameLayout frame = new FrameLayout(this);
        frame.setBackground(surface(INK, ACCENT, 16));
        frame.setForeground(surface(Color.TRANSPARENT, ACCENT, 16));
        frame.setClipToOutline(true);
        frame.setPadding(dp(3), dp(3), dp(3), dp(3));
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(fill);
        scroll.setOverScrollMode(View.OVER_SCROLL_NEVER);
        scroll.addView(column, new FrameLayout.LayoutParams(MATCH, WRAP));
        frame.addView(scroll, new FrameLayout.LayoutParams(MATCH, fill ? MATCH : WRAP));
        return frame;
    }

    private GradientDrawable surface(int fill, int outline, int radius) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(fill);
        shape.setCornerRadius(dp(radius));
        shape.setStroke(dp(1), outline);
        return shape;
    }

    private LinearLayout sheet(String title, String message) {
        if (modal != null) modal.dismiss();
        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setPadding(dp(18), dp(16), dp(18), dp(14));
        FrameLayout frame = framedScroll(column, false);
        label(column, title, 20, ACCENT, true, 0);
        if (!message.isEmpty()) label(column, message, 14, TEXT, false, 8);
        modal = new AlertDialog.Builder(this, android.R.style.Theme_Material_Dialog_Alert)
                .setView(frame).create();
        modal.getWindow().setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(Color.TRANSPARENT));
        modal.setCanceledOnTouchOutside(true);
        modal.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE |
                WindowManager.LayoutParams.FLAG_DIM_BEHIND);
        modal.getWindow().setDimAmount(1f);
        return column;
    }

    private void openSheet(LinearLayout column) {
        button(column, "返回", false, () -> {});
        modal.show();
        modal.getWindow().setLayout(Math.min(dp(488), getResources().getDisplayMetrics().widthPixels - dp(40)), WRAP);
    }

    private void chooseMode() {
        LinearLayout box = sheet("显示模式", "选择专用副屏可查看权限说明，切换模式会保留配对。");
        button(box, "普通模式", !dedicated, () -> applyMode(false, false, false));
        button(box, "专用副屏", dedicated, this::dedicatedGuide);
        openSheet(box);
    }

    private CheckBox choice(LinearLayout box, String title, boolean checked) {
        CheckBox control = new CheckBox(this);
        control.setText(title);
        control.setTextColor(TEXT);
        control.setTypeface(han);
        control.setTextSize(15);
        control.setButtonTintList(android.content.res.ColorStateList.valueOf(ACCENT));
        control.setChecked(checked);
        control.setMinHeight(dp(42));
        row(box, control, 8);
        return control;
    }

    private void dedicatedGuide() {
        if (dedicated) {
            dedicatedSetup();
            return;
        }
        LinearLayout box = sheet("把手机当专用副屏", "适合固定放在桌面、长期接电的闲置手机。请保持配对并停留在监控画面。");
        label(box, "自动亮屏 · 实验功能", 15, ACCENT, true, 14);
        label(box, "通电后尝试亮屏，最多等待电脑启动 90 秒。连接后持续显示，拔线仍常亮。电脑关机或连接中断后，按系统设定的时间息屏。", 14, TEXT, false, 6);
        label(box, "有些手机会限制后台唤醒。关机后 USB 一直供电，下次开机就没有通电信号。遇到 USB 用途弹窗，建议改用纯供电线。", 14, SUB, false, 8);
        label(box, "持续亮屏可能增加耗电、留下残影。开启自动解除滑动锁屏后，旁人可能操作整台手机，请按需选择。", 14, SUB, false, 8);
        button(box, "知道了", true, this::dedicatedSetup);
        openSheet(box);
    }

    private void dedicatedSetup() {
        LinearLayout box = sheet("专用副屏授权", "电脑离线后按系统时间息屏。通电等待时会联网重试，可能增加耗电。");
        CheckBox preview = choice(box, "允许锁屏只读预览", lockPreview);
        label(box, "锁屏时旁人也能看到读数。系统若询问是否允许在锁屏上显示，请按意愿选择。", 13, SUB, false, 2);
        boolean safeLock = secured();
        CheckBox unlock = choice(box, "自动解除滑动锁屏", autoDismiss && !safeLock);
        label(box, safeLock ? "检测到安全锁屏，无法自动解锁。可保留只读预览。" :
                "仅限无密码的专用手机。勾选后会同时允许锁屏预览。接上任何充电器或配对电脑恢复连接时，旁人可能操作整台手机。", 13, ACCENT, false, 2);
        unlock.setEnabled(!safeLock);
        if (safeLock) unlock.setAlpha(0.55f);
        unlock.setOnCheckedChangeListener((v, checked) -> { if (checked) preview.setChecked(true); });
        preview.setOnCheckedChangeListener((v, checked) -> { if (!checked) unlock.setChecked(false); });
        label(box, noticesEnabled() ? "连接通知已允许。可从通知暂停连接。" :
                "将申请连接通知，用于显示连接状态和暂停按钮。拒绝后仍可在应用内暂停。", 13, SUB, false, 10);
        button(box, dedicated ? "保存选择" : "开启专用副屏", true,
                () -> applyMode(true, preview.isChecked(), unlock.isChecked()));
        button(box, "查看系统授权说明", false, this::permissionHelp);
        openSheet(box);
    }

    private boolean noticesEnabled() {
        return getSystemService(NotificationManager.class).areNotificationsEnabled()
                && (Build.VERSION.SDK_INT < 33 || granted(Manifest.permission.POST_NOTIFICATIONS));
    }

    private void appDetails() {
        if (!foreground || locked()) return;
        try {
            startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.fromParts("package", getPackageName(), null)));
        } catch (RuntimeException ignored) {
            show("请在系统设置中找到 ShellPanel Open 的应用信息");
        }
    }

    private void permissionHelp() {
        LinearLayout box = sheet("权限与后台运行", "建议根据使用场景开启以下选项。各机型的名称和位置可能不同。");
        label(box, "建议开启连接通知", 15, ACCENT, true, 14);
        label(box, "随时查看连接状态，也可以直接从通知暂停连接。", 14, TEXT, false, 4);
        label(box, "需要锁屏预览时，建议允许锁屏显示", 15, ACCENT, true, 14);
        label(box, "先开启「锁屏只读预览」再返回监控，系统询问时点允许，即可在锁屏上查看读数。旁人也能看到。错过提示可检查应用信息中的「其他权限」。", 14, TEXT, false, 4);
        label(box, "若需息屏重连，建议允许后台运行", 15, ACCENT, true, 14);
        label(box, "允许后台运行有助于息屏时等待电脑上线。若只能手动亮屏后连回，可检查应用的电池限制。允许后台运行可能增加耗电，无需关闭锁屏密码。", 14, TEXT, false, 4);
        if (dedicated && !noticesEnabled() && Build.VERSION.SDK_INT >= 33 && !granted(Manifest.permission.POST_NOTIFICATIONS))
            button(box, "申请连接通知", true, this::requestNotices);
        button(box, "打开系统应用设置", false, this::appDetails);
        openSheet(box);
    }

    private void requestNotices() {
        if (Build.VERSION.SDK_INT >= 33 && !granted(Manifest.permission.POST_NOTIFICATIONS)) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTICES);
        } else if (!noticesEnabled()) {
            show("通知已在系统关闭，可从「权限与后台运行」查看");
        }
    }

    private void applyMode(boolean enable, boolean preview, boolean unlock) {
        if (!foreground || locked() || page != Page.SETTINGS) return;
        dedicated = enable;
        lockPreview = enable && preview;
        autoDismiss = lockPreview && unlock && !secured();
        serviceFailed = false;
        clearWake();
        store.edit().putBoolean("dedicated", enable).putBoolean("lockPreview", lockPreview)
                .putBoolean("autoDismiss", autoDismiss).apply();
        render();
        if (enable && !noticesEnabled()) requestNotices();
    }

    private void togglePreview() {
        if (!dedicated || locked() || !foreground) return;
        if (lockPreview) {
            lockPreview = autoDismiss = false;
            clearWake();
            store.edit().putBoolean("lockPreview", false).putBoolean("autoDismiss", false).apply();
            render();
            return;
        }
        dedicatedSetup();
    }

    private void returnHome() {
        boolean resume = page == Page.SETTINGS && !paused && saved != null && current != null;
        paused = false;
        if (!resume) disconnect();
        problem = "";
        retries = 0;
        page = saved == null ? Page.WELCOME : Page.DISPLAY;
        render();
    }

    private void confirmForget() {
        LinearLayout box = sheet("解除这台电脑的配对？", "手机将清除连接信息。若电脑离线，还需在电脑端撤销配对。");
        button(box, "解除配对", true, () -> {
                    Session revoked;
                    synchronized (ownership) {
                        revoked = current;
                        current = null;
                        saved = null;
                        dedicated = lockPreview = autoDismiss = false;
                        desktopVersion = "";
                        store.edit().clear().commit();
                    }
                    if (revoked != null) revoked.forget(sent -> main.post(() -> {
                        if (!destroying) show(sent ? "已发送解除请求，请核对电脑端状态" : "请在电脑端撤销原配对");
                    }));
                    else show("请在电脑端撤销原配对");
                    returnHome();
        });
        openSheet(box);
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
        } else if (code == NOTICES) {
            if (!accepted) show("系统可能不显示通知，可手动打开应用查看连接");
            render();
        } else if (code == MIC) {
            if (accepted) {
                // Permission is requested only from a tap on the mic in the paired panel.
                voice.edit().putBoolean("muted", false).apply();
                updatePower();
            }
            show(accepted ? "已授权，连接后自动待命。点按麦克风可静音" :
                    "麦克风保持关闭。若授权框不再出现，可在系统应用权限中允许录音");
        }
    }

    @Override public void scan(Peer peer) {
        if (!foreground || page != Page.SCAN) return;
        page = Page.PAIR;
        render();
        connect(peer, true);
    }

    @Override public void scanError(String message) {
        if (page == Page.SCAN && foreground) {
            hint.setText(message);
            hint.setVisibility(View.VISIBLE);
        }
    }

    @Override public void onBackPressed() {
        if (locked()) return;
        if (page == Page.WELCOME || (page == Page.SETTINGS && paused)) finish();
        else if (page == Page.DISPLAY) {
            if (current != null) current.mute();
            page = Page.SETTINGS;
            render();
        } else returnHome();
    }

    private TextView label(LinearLayout parent, String text, int size, int color, boolean bold, int top) {
        TextView view = new TextView(this);
        if ((parent.getGravity() & Gravity.HORIZONTAL_GRAVITY_MASK) == Gravity.CENTER_HORIZONTAL)
            view.setGravity(Gravity.CENTER);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setText(text);
        view.setLineSpacing(dp(2), 1);
        view.setTypeface(han);
        view.getPaint().setFakeBoldText(bold);
        row(parent, view, top);
        return view;
    }

    private void button(LinearLayout parent, String text, boolean primary, Runnable action) {
        button(parent, text, primary, action, false);
    }

    private void button(LinearLayout parent, String text, boolean primary, Runnable action, boolean highlight) {
        Button button = new Button(this);
        button.setText(text);
        button.setAllCaps(false);
        button.setTextColor(highlight ? INK : primary ? ACCENT : TEXT);
        button.setTextSize(14);
        button.setTypeface(han);
        button.getPaint().setFakeBoldText(primary);
        button.setMinHeight(dp(44));
        button.setMinimumHeight(dp(44));
        button.setPadding(dp(10), dp(6), dp(10), dp(6));
        GradientDrawable shape = surface(highlight ? ACCENT : INK, ACCENT, 10);
        button.setBackground(new android.graphics.drawable.RippleDrawable(
                android.content.res.ColorStateList.valueOf(highlight ? 0x28000000 : 0x38ffc935), shape, null));
        button.setOnClickListener(v -> {
            if (!foreground || locked() || destroying) return;
            if (modal != null && modal.isShowing()) modal.dismiss();
            action.run();
        });
        row(parent, button, primary ? 12 : 8);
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
