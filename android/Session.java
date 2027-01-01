package io.shellpanel.monitor;

import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.SystemClock;
import java.io.DataOutputStream;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.cert.CertificateException;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import org.json.JSONObject;

/** One paired connection. Only explicit foreground interaction can enable audio. */
final class Session extends Thread implements Microphone.Output {
    interface Listener {
        boolean paired(Session session, String saved);
        void frame(Session session, String json);
        void disconnected(Session session, String message, boolean retry);
        void microphoneError(Session session);
        void level(Session session, double peak);
    }

    private final ConnectivityManager connectivity;
    private final Listener listener;
    private final Peer peer;
    private final boolean pairing;
    private final Microphone mic = new Microphone(this);
    private final Socket socket = new Socket();
    private final Object writer = new Object();
    private volatile int display = -5;
    private volatile String desktopVersion;
    String desktopVersion() { return desktopVersion == null ? "" : desktopVersion; }
    private volatile boolean stopped;
    private volatile boolean authenticated;
    private volatile boolean available;
    private volatile boolean revoking;
    private volatile long lastSeen;
    private long lastMeter;
    private volatile boolean armedByUser;
    private DataOutputStream stream;

    Session(ConnectivityManager connectivity, Listener listener, Peer peer, boolean pairing) {
        super("ShellPanel TLS");
        this.connectivity = connectivity;
        this.listener = listener;
        this.peer = peer;
        this.pairing = pairing;
    }

    private Network localNetwork() throws IOException {
        for (Network network : connectivity.getAllNetworks()) {
            NetworkCapabilities caps = connectivity.getNetworkCapabilities(network);
            LinkProperties links = connectivity.getLinkProperties(network);
            if (caps == null || links == null || caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) ||
                    !(caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                      caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))) continue;
            for (LinkAddress link : links.getLinkAddresses()) {
                if (peer.inSubnet(link.getAddress(), link.getPrefixLength())) return network;
            }
        }
        throw new IOException("No local network");
    }

    private SSLSocket connect() throws Exception {
        localNetwork().bindSocket(socket);
        socket.connect(new InetSocketAddress(peer.address, peer.port), 2500);
        socket.setTcpNoDelay(true);
        socket.setSoTimeout(4000);
        SSLContext context = SSLContext.getInstance("TLS");
        context.init(null, new TrustManager[]{peer}, null);
        SSLSocket tls = (SSLSocket) context.getSocketFactory().createSocket(
                socket, peer.address.getHostAddress(), peer.port, true);
        tls.setEnabledProtocols(new String[]{"TLSv1.2"});
        tls.setSoTimeout(4000);
        tls.startHandshake();
        // Also check the negotiated session, even when a provider resumes a session.
        if (!peer.matches(tls.getSession().getPeerCertificates()[0].getEncoded())) {
            throw new CertificateException();
        }
        return tls;
    }

    @Override public void run() {
        String message = pairing ? "配对失败，请确认处于同一局域网，再扫描新二维码" : "连接中断，正在重试";
        boolean retry = !pairing;
        lastSeen = SystemClock.elapsedRealtime();
        try (SSLSocket tls = connect()) {
            if (stopped) return;
            stream = new DataOutputStream(tls.getOutputStream());
            LineReader input = new LineReader(tls.getInputStream());
            String command = (pairing ? "PAIR " : "AUTH ") + peer.token + "\n";
            stream.write(command.getBytes(StandardCharsets.US_ASCII));
            stream.flush();
            String response = input.next(80);
            if (pairing) {
                if (!response.startsWith("OK ") || !Peer.validKey(response.substring(3))) {
                    message = "二维码已失效或被拒绝，请在电脑上重新生成";
                    return;
                }
                if (stopped || !listener.paired(this, peer.withToken(response.substring(3)))) return;
                retry = true;
                message = "连接中断，正在重试";
            } else if (!"OK".equals(response)) {
                message = "配对已失效，请进入配对设置重新扫码";
                retry = false;
                return;
            }
            tls.setSoTimeout(1600);
            lastSeen = SystemClock.elapsedRealtime();
            authenticated = true;
            while (!stopped) {
                JSONObject frame = new JSONObject(input.next(512 * 1024));
                if (stopped) break;
                lastSeen = SystemClock.elapsedRealtime();
                if (desktopVersion == null)
                    desktopVersion = PowerPolicy.desktopVersion(frame.optString("desktopVersion", ""));
                String state = frame.optString("mic", "off");
                available = "ready".equals(state) || "live".equals(state);
                if (!available) state = "off";
                int talk = frame.optInt("talk", -1);
                int view = display;
                if (frame.optBoolean("displayStatus", false)) send(view, null);
                if (!canTalk(view)) mic.disable();
                String actual = mic.update(talk, state);
                if ("off".equals(actual) && !"off".equals(state)) {
                    actual = armedByUser ? "muted" : "disconnected";
                }
                // Only report capture after the audio device has actually started.
                send("live".equals(actual) ? -4 : "muted".equals(actual) ? -3 :
                        "ready".equals(actual) ? -2 : 0, null);
                frame.put("mic", actual);
                listener.frame(this, frame.toString());
            }
        } catch (Exception error) {
            for (Throwable cause = error; cause != null; cause = cause.getCause()) {
                if (cause instanceof CertificateException) {
                    message = "电脑身份验证失败，请重新核对二维码";
                    retry = false;
                    break;
                }
            }
        } finally {
            mic.close();
            closeSocket();
            if (!stopped && !revoking) listener.disconnected(this, message, retry);
        }
    }

    private void send(int key, byte[] pcm) throws IOException {
        synchronized (writer) {
            if (stopped || revoking || (pcm != null && (!canTalk(display) || !mic.active(key)))) return;
            stream.writeInt(key);
            if (pcm != null) stream.write(pcm);
            stream.flush();
        }
    }

    @Override public void audio(int talk, byte[] buffer) throws IOException {
        send(talk, buffer);
        long now = SystemClock.elapsedRealtime();
        if (now - lastMeter >= 40 && mic.active(talk) && canTalk(display)) {
            lastMeter = now;
            listener.level(this, PowerPolicy.level(buffer));
        }
    }

    @Override public void failed() {
        listener.microphoneError(this);
    }

    private static boolean canTalk(int view) {
        return view == -5 || view == -7;
    }

    void setDisplay(int view) {
        display = view;
        if (!canTalk(view)) mute();
    }

    boolean hasAudio() {
        return authenticated && !stopped && !revoking && canTalk(display) && available;
    }

    boolean toggle() {
        if (!hasAudio()) return false;
        armedByUser = true;
        return mic.toggle();
    }

    void mute() {
        mic.disable();
    }

    boolean stalled() {
        return !stopped && lastSeen != 0 &&
                SystemClock.elapsedRealtime() - lastSeen > (authenticated ? 1700 : 10000);
    }

    private void closeSocket() {
        try { socket.close(); } catch (IOException ignored) {}
    }

    void stopSession() {
        stopped = true;
        mic.close();
        closeSocket();
    }

    void forget(Revocation result) {
        revoking = true;
        mic.close();
        if (!authenticated || !isAlive()) {
            closeSocket();
            result.sent(false);
            return;
        }
        Thread command = new Thread(() -> {
            boolean sent = false;
            try {
                synchronized (writer) {
                    stream.writeInt(-1);
                    stream.flush();
                    sent = true;
                }
            } catch (IOException ignored) {
            } finally {
                stopped = true;
                closeSocket();
                result.sent(sent);
            }
        }, "ShellPanel revoke");
        command.start();
        new Thread(() -> {
            SystemClock.sleep(1200);
            if (command.isAlive()) closeSocket();
        }, "ShellPanel revoke timeout").start();
    }

    interface Revocation {
        void sent(boolean sent);
    }
}
