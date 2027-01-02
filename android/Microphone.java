package io.shellpanel.monitor;

import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.SystemClock;
import java.io.IOException;

final class Microphone {
    interface Output {
        void audio(int talk, byte[] buffer) throws IOException;
        void failed();
    }

    private static final int RATE = 48000;
    private static final int FRAME = 1920;
    private final TalkGate gate = new TalkGate();
    private final Output output;
    private AudioRecord recorder;
    private volatile long deadline;
    private volatile int activeTalk;
    private boolean closed;

    Microphone(Output output) {
        this.output = output;
    }

    synchronized void standby(boolean controls, boolean granted, boolean muted) {
        if (closed) return;
        gate.standby(controls, granted, muted);
        if (!gate.enabled()) release();
    }

    synchronized void close() {
        closed = true;
        disable();
    }

    synchronized void disable() {
        gate.enable(false);
        release();
    }

    boolean active(int key) {
        return key > 0 && activeTalk == key && SystemClock.elapsedRealtime() < deadline;
    }

    synchronized String update(int key, String state) {
        if (closed || !gate.enabled()) return "off";
        if ("off".equals(state)) {
            gate.enable(false);
            release();
            return "off";
        }
        deadline = SystemClock.elapsedRealtime() + 1600;
        int talk = gate.update(key, "live".equals(state));
        if (talk == 0) {
            release();
            // Reject a live command carried over from a previous foreground
            // session. The desktop must clear its latch before we report ready.
            return key == 0 && "ready".equals(state) ? "ready" : "off";
        }
        if (recorder == null) {
            try {
                int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO,
                        AudioFormat.ENCODING_PCM_16BIT);
                if (min <= 0) throw new IllegalStateException();
                AudioRecord input = new AudioRecord(MediaRecorder.AudioSource.MIC, RATE,
                        AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT,
                        Math.max(min, 4 * FRAME));
                recorder = input;
                if (input.getState() != AudioRecord.STATE_INITIALIZED) throw new IllegalStateException();
                input.startRecording();
                if (input.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) {
                    throw new IllegalStateException();
                }
                activeTalk = talk;
                new Thread(() -> capture(input, talk), "ShellPanel PCM").start();
            } catch (RuntimeException error) {
                fail();
                return "off";
            }
        }
        return "live";
    }

    private void capture(AudioRecord input, int talk) {
        byte[] frame = new byte[FRAME];
        int offset = 0;
        try {
            while (true) {
                int count;
                synchronized (this) {
                    if (recorder != input) return;
                    if (SystemClock.elapsedRealtime() >= deadline) {
                        fail();
                        return;
                    }
                    // Never block the mute action while waiting for hardware or a socket.
                    count = input.read(frame, offset, FRAME - offset, AudioRecord.READ_NON_BLOCKING);
                    if (count < 0) throw new IllegalStateException();
                }
                offset += count;
                if (offset == FRAME) {
                    output.audio(talk, frame);
                    offset = 0;
                } else if (count == 0) {
                    SystemClock.sleep(4);
                }
            }
        } catch (IOException | RuntimeException error) {
            synchronized (this) {
                if (recorder == input) fail();
            }
        }
    }

    private void fail() {
        gate.enable(false);
        release();
        output.failed();
    }

    private void release() {
        activeTalk = 0;
        AudioRecord input = recorder;
        recorder = null;
        if (input != null) {
            try { input.stop(); } catch (RuntimeException ignored) {}
            try { input.release(); } catch (RuntimeException ignored) {}
        }
    }
}
