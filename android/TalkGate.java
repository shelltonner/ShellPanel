package io.shellpanel.monitor;

/** On every interruption a released key must be observed before another press can start audio. */
final class TalkGate {
    private boolean enabled;
    private boolean armed;
    private int active;

    // Lifecycle checks repeat while the screen is on. Rechecking a valid
    // standby state must neither reset the handshake nor interrupt a live talk.
    void standby(boolean controls, boolean granted, boolean muted) {
        boolean allowed = controls && granted && !muted;
        if (allowed != enabled) enable(allowed);
    }

    void enable(boolean value) {
        enabled = value;
        armed = false;
        active = 0;
    }

    boolean enabled() {
        return enabled;
    }

    int update(int talk, boolean live) {
        if (!enabled || talk < 0 || !live || talk != active) {
            active = enabled && armed && live && talk > 0 ? talk : 0;
            armed = enabled && talk == 0 && !live;
        }
        return active;
    }
}
