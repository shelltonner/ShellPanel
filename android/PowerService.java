package io.shellpanel.monitor;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.IBinder;
import android.os.PowerManager;
import java.lang.ref.WeakReference;

/** Keeps the foreground user's paired-display session eligible for network work.
 * No boot receiver or restart, no background Activity start, no microphone service.
 * Activity and service callbacks below run on the same main looper. */
public final class PowerService extends Service {
    private static final int ID = 17;
    private static final String CHANNEL = "display-connection";
    private static final String STOP = "io.shellpanel.monitor.PAUSE_DISPLAY";
    private static WeakReference<MonitorActivity> owner = new WeakReference<>(null);
    private static PowerService instance;
    private static boolean awake;

    static boolean begin(MonitorActivity activity) {
        if (owner.get() == activity) return true;
        owner = new WeakReference<>(activity);
        awake = false;
        try {
            activity.startForegroundService(new Intent(activity, PowerService.class));
            return true;
        } catch (RuntimeException denied) {
            owner.clear();
            return false;
        }
    }

    static void end(MonitorActivity activity) {
        if (owner.get() != activity) return;
        owner.clear();
        awake = false;
        if (instance != null) instance.finishService();
        // If creation is still pending, onStartCommand will foreground and stop.
    }

    static boolean running(MonitorActivity activity) {
        return instance != null && owner.get() == activity;
    }

    static void online(MonitorActivity activity, boolean ready) {
        if (!running(activity) || awake == ready) return;
        awake = ready;
        try {
            instance.getSystemService(NotificationManager.class).notify(ID, instance.notice());
        } catch (RuntimeException ignored) { /* System may withhold notifications. */ }
    }

    private Notification notice() {
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        Intent open = new Intent(this, MonitorActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent show = PendingIntent.getActivity(this, 0, open, flags);
        PendingIntent pause = PendingIntent.getService(this, 1,
                new Intent(this, PowerService.class).setAction(STOP), flags);
        return new Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.stat_notify_sync_noanim)
                .setContentTitle("ShellPanel · 专用副屏")
                .setContentText(awake ? "电脑已连接，点按返回面板" : "等待电脑连接，点按返回面板")
                .setCategory(Notification.CATEGORY_SERVICE)
                .setContentIntent(show).setOnlyAlertOnce(true).setOngoing(true)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .addAction(new Notification.Action.Builder(null, "暂停连接", pause).build())
                .build();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        MonitorActivity activity = owner.get();
        try {
            NotificationManager notifications = getSystemService(NotificationManager.class);
            notifications.createNotificationChannel(new NotificationChannel(CHANNEL,
                    "专用副屏连接", NotificationManager.IMPORTANCE_LOW));
            startForeground(ID, notice());
            instance = this;
        } catch (RuntimeException failure) {
            owner.clear();
            finishService();
            if (activity != null) activity.serviceUnavailable();
            return START_NOT_STICKY;
        }
        if (activity == null) finishService();
        else if (intent != null && STOP.equals(intent.getAction())) activity.pauseConnection();
        else activity.serviceReady();
        return START_NOT_STICKY;
    }

    private void finishService() {
        if (instance == this) instance = null;
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override public void onDestroy() {
        if (instance == this) {
            instance = null;
            MonitorActivity activity = owner.get();
            owner.clear();
            if (activity != null) activity.serviceUnavailable();
        }
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    // API 27–33 only. A single time-limited pulse after authenticated recovery.
    // Never acquire a permanent CPU lock or dismiss the user's keyguard.
    @SuppressWarnings("deprecation")
    static void pulse(Context context) {
        if (android.os.Build.VERSION.SDK_INT >= 34) return;
        PowerManager manager = context.getSystemService(PowerManager.class);
        if (manager.isInteractive()) return;
        try {
            PowerManager.WakeLock pulse = manager.newWakeLock(
                    PowerManager.SCREEN_DIM_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP,
                    "ShellPanel:paired-display");
            pulse.acquire(3000);
        } catch (RuntimeException ignored) { /* Tap the notification instead. */ }
    }
}
