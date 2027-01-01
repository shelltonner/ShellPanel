package io.shellpanel.monitor;

/** Pure decisions; use elapsedRealtime, never wall time or the PC sensor clock. */
final class PowerPolicy {
    static final long GRACE_MS = 30_000L, NORMAL_GRACE_MS = 60_000L;
    private boolean online;
    private long lostAt = -1;

    void connected() {
        online = true;
        lostAt = -1;
    }

    void disconnected(long now) {
        if (online) lostAt = now;
        online = false;
    }

    void reset() {
        online = false;
        lostAt = -1;
    }

    int seconds(long now) {
        if (online || lostAt < 0) return 0;
        long left = GRACE_MS - Math.max(0, now - lostAt);
        return left <= 0 ? 0 : (int) ((left + 999) / 1000);
    }

    boolean keepOn(boolean dedicated, boolean display, long now) {
        return !dedicated || (display && (online || seconds(now) > 0));
    }

    boolean mayWatch(boolean dedicated, boolean display, boolean paused, boolean userLeft, long now) {
        return dedicated && display && !paused && !userLeft && !online && seconds(now) == 0;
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
