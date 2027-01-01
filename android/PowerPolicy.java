package io.shellpanel.monitor;

/** Decisions shared by the activity, the foreground service and the JVM tests. */
final class PowerPolicy {
    static final long NORMAL_GRACE_MS = 60_000L;
    static final long LEASE_MS = 120_000L;
    static final long STARTUP_MS = 90_000L;
    private static final int[] DISMISS_MS = {0, 650, 1750, 3750};
    private boolean online;
    private long startupUntil;

    // Only a real power edge buys boot time. A later link loss gets no grace.
    void powerChanged(boolean plugged, boolean eligible, long elapsed) {
        startupUntil = plugged && eligible && !online ? elapsed + STARTUP_MS : 0;
    }

    void cancelStartup() { startupUntil = 0; }

    boolean starting(long elapsed) {
        return !online && elapsed < startupUntil;
    }

    static int dismissDelay(int attempt) {
        return attempt >= 0 && attempt < DISMISS_MS.length ? DISMISS_MS[attempt] : -1;
    }

    static boolean mayDismiss(boolean optedIn, boolean preview, boolean showing,
                              boolean secure, boolean validTrigger) {
        return optedIn && preview && showing && !secure && validTrigger;
    }

    static String desktopVersion(String value) {
        return value != null && value.length() <= 40 &&
                value.matches("[0-9]+[.][0-9]+[.][0-9]+(-[A-Za-z0-9]+([.-][A-Za-z0-9]+)*)?") ? value : "";
    }


    void connected() { online = true; cancelStartup(); }
    void reset() { online = false; }

    boolean keepOn(boolean dedicated, boolean display, long elapsed) {
        return !dedicated || (display && (online || starting(elapsed)));
    }

    boolean mayWatch(boolean dedicated, boolean display, boolean paused, boolean userLeft) {
        return dedicated && display && !paused && !userLeft && !online;
    }

    // Visibility is independent of the decision to turn a dark screen on.
    static boolean preview(boolean dedicated, boolean allowed, boolean display, boolean userLeft) {
        return dedicated && allowed && display && !userLeft;
    }

    static boolean needCpu(boolean powered, boolean display, boolean watching, boolean waitingForPeer) {
        return powered && display && (watching || waitingForPeer);
    }

    static long retryDelay(int retries, boolean watching, boolean powered) {
        long cap = powered ? 4000 : watching ? 30000 : 8000;
        return Math.min(cap, 800L << Math.min(6, Math.max(0, retries)));
    }

    static double level(byte[] pcm) {
        int peak = 0;
        for (int i = 1; i < pcm.length; i += 2) {
            int sample = (pcm[i] << 8) | (pcm[i-1] & 255);
            peak = Math.max(peak, Math.abs(sample));
        }
        return peak / 32768.0;
    }

    static boolean retainNormal(boolean dedicated, boolean display, boolean paused,
                                boolean interactive, boolean locked, boolean connected) {
        return !dedicated && display && !paused && interactive && !locked && connected;
    }

    // This extension is sent only if the paired desktop advertised it.
    static int report(boolean dedicated, boolean foreground, boolean locked) {
        if (!foreground) return dedicated ? -8 : -6;
        if (locked) return -9;
        return dedicated ? -7 : -5;
    }

    static boolean mayWake(boolean armed, boolean interactive, boolean authenticated, boolean userLeft) {
        return armed && !interactive && authenticated && !userLeft;
    }
}
