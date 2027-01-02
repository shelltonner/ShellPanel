package io.shellpanel.monitor;

import java.io.ByteArrayInputStream;
import java.io.EOFException;
import java.io.IOException;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;

/** Pure JVM tests. All addresses and keys below are synthetic. */
public final class AndroidPolicyTest {
    private static int checks;

    private static void check(boolean passed) {
        if (!passed) throw new AssertionError("Failed at check " + (checks + 1));
        checks++;
    }

    private static void reject(String text) {
        try {
            new Peer(text);
            throw new AssertionError("Unexpected QR code accepted");
        } catch (Exception expected) {
            checks++;
        }
    }

    private static void verifyAddress() throws Exception {
        byte[] cert = "test certificate".getBytes(StandardCharsets.US_ASCII);
        StringBuilder pin = new StringBuilder();
        for (byte value : MessageDigest.getInstance("SHA-256").digest(cert)) {
            pin.append(String.format("%02x", value & 255));
        }
        String token = new StringBuilder(pin).reverse().toString();
        String host = "172.24.90.45";
        String qr = "SP1|" + host + "|39761|" + pin + "|" + token;
        Peer peer = new Peer(qr);
        check(peer.port == 39761);
        check(peer.matches(cert));
        check(!peer.matches(new byte[]{1, 2, 3}));
        check(peer.withToken(token).equals(qr));
        check(peer.inSubnet(InetAddress.getByName("172.24.90.20"), 24));
        check(peer.inSubnet(InetAddress.getByName("172.24.91.20"), 23));
        check(!peer.inSubnet(InetAddress.getByName("172.24.91.20"), 24));
        check(!peer.inSubnet(InetAddress.getByName("172.24.90.45"), 24));
        check(!peer.inSubnet(InetAddress.getByName("172.24.90.20"), 0));
        check(!peer.inSubnet(InetAddress.getByName("::1"), 24));
        for (String remote : Arrays.asList("127.0.0.1", "0.0.0.0", "example.invalid",
                "203.0.113.3", "169.254.169.254", "172.24.90.256", "172.24.90.01",
                "172.24.90", "172.24.90.-2", "172.16.1.2/1", "10.1.2.3%3", "::1")) {
            reject(qr.replace(host, remote));
        }
        reject(qr.replace("|39761|", "|0|"));
        reject(qr.replace("|39761|", "|65536|"));
        reject(qr.replace("|39761|", "|00001|"));
        reject(qr.replace("SP1|", "SP2|"));
        reject(qr + "|more");
        reject(qr + "\n");
        reject(qr.replace(pin, "invalid"));
        reject(qr.substring(0, qr.length() - 1));
        reject("");
    }

    private static void verifyMessages() throws IOException {
        byte[] bytes = "OK\r\n监测\nmore\nfinal".getBytes(StandardCharsets.UTF_8);
        LineReader lines = new LineReader(new ByteArrayInputStream(bytes));
        check(lines.next(80).equals("OK"));
        check(lines.next(6).equals("监测"));
        check(lines.next(4).equals("more"));
        try {
            lines.next(12);
            throw new AssertionError("Truncated frame accepted");
        } catch (EOFException expected) { checks++; }
        try {
            new LineReader(new ByteArrayInputStream(bytes)).next(1);
            throw new AssertionError("Oversized frame accepted");
        } catch (IOException expected) { checks++; }
        try {
            new LineReader(new ByteArrayInputStream(new byte[]{(byte) 0xc0, 10})).next(8);
            throw new AssertionError("Malformed UTF-8 accepted");
        } catch (IOException expected) { checks++; }
    }

    private static void verifyAssets() {
        String base = LocalAssets.PAGE.substring(0, LocalAssets.PAGE.lastIndexOf('/') + 1);
        for (String name : Arrays.asList("phone.html", "phone.css", "panel.js", "mono.ttf", "clock.ttf", "han.woff2")) {
            check(name.equals(LocalAssets.file(base + name)));
        }
        check("font/woff2".equals(LocalAssets.mime("han.woff2")));
        check("font/ttf".equals(LocalAssets.mime("mono.ttf")));
        check("font/ttf".equals(LocalAssets.mime("clock.ttf")));
        for (String blocked : Arrays.asList("file:///android_asset/phone.html", "https://example.invalid/",
                base + "../phone.html", base + "%2e%2e/data", base + "index.html", base + "phone.html?link",
                base + "phone.html#settings", base + "panel.js/ignore", "data:text/html,unsafe")) {
            check(LocalAssets.file(blocked) == null);
        }
    }

    private static void verifyPushToTalk() {
        TalkGate mic = new TalkGate();
        check(mic.update(0, false) == 0);
        check(mic.update(20, true) == 0);
        mic.enable(true);
        check(mic.update(20, true) == 0);
        check(mic.update(0, false) == 0);
        check(mic.update(21, true) == 21);
        check(mic.update(21, true) == 21);
        check(mic.update(22, true) == 0);
        check(mic.update(22, true) == 0);
        check(mic.update(0, false) == 0);
        check(mic.update(23, true) == 23);
        mic.enable(false);
        check(mic.update(23, true) == 0);
        mic.enable(true);
        check(mic.update(23, true) == 0);
        check(mic.update(0, false) == 0);
        check(mic.update(24, true) == 24);
        check(mic.update(-1, true) == 0);
        check(mic.update(24, true) == 0);
        check(mic.update(0, true) == 0);
        check(mic.update(24, true) == 0);
        check(mic.update(0, false) == 0);
        check(mic.update(25, true) == 25);
        check(mic.update(25, false) == 0);
        check(mic.update(25, true) == 0);

        for (int mask = 0; mask < 8; mask++) {
            boolean controls = (mask & 1) != 0;
            boolean authorized = (mask & 2) != 0;
            boolean muted = (mask & 4) != 0;
            TalkGate gate = new TalkGate();
            gate.standby(controls, authorized, muted);
            check(gate.enabled() == (controls && authorized && !muted));
            check(gate.update(0, false) == 0);
            gate.standby(controls, authorized, muted);
            check(gate.update(30, true) == (gate.enabled() ? 30 : 0));
            gate.standby(controls, authorized, muted);
            check(gate.update(30, true) == (gate.enabled() ? 30 : 0));
        }
        // Loss of foreground, revoked permission and a manual mute all stop
        // capture. Unlock, reconnect and saving settings restore standby only.
        for (int reason = 0; reason < 3; reason++) {
            TalkGate gate = new TalkGate();
            gate.standby(true, true, false);
            check(gate.update(0, false) == 0);
            check(gate.update(31, true) == 31);
            gate.standby(reason != 0, reason != 1, reason == 2);
            check(!gate.enabled() && gate.update(31, true) == 0);
            gate.standby(true, true, false);
            check(gate.update(31, true) == 0);
            check(gate.update(32, true) == 0);
            check(gate.update(0, false) == 0);
            check(gate.update(33, true) == 33);
        }
        TalkGate reconnect = new TalkGate();
        reconnect.standby(true, true, true);
        check(reconnect.update(0, false) == 0 && !reconnect.enabled());
        check(reconnect.update(34, true) == 0);
    }

    private static void verifyPowerPolicy() {
        PowerPolicy policy = new PowerPolicy();
        check(!policy.keepOn(true, true, 0));
        check(policy.keepOn(false, true, 0));
        check(policy.keepOn(false, false, 0));
        for (int n = 0; n < 3; n++) {
            policy.connected();
            check(policy.keepOn(true, true, 0));
            check(!policy.keepOn(true, false, 0));
            check(!policy.mayWatch(true, true, false, false));
            policy.reset();
            check(!policy.keepOn(true, true, 0)); // no extra off-delay
            check(policy.mayWatch(true, true, false, false));
        }
        for (int mask = 0; mask < 16; mask++) {
            boolean a=(mask & 1)!=0, b=(mask & 2)!=0, c=(mask & 4)!=0, d=(mask & 8)!=0;
            check(PowerPolicy.preview(a,b,c,d) == (a && b && c && !d));
            check(PowerPolicy.needCpu(a,b,c,d) == (a && b && (c || d)));
        }
        policy.powerChanged(true, false, 10);
        check(!policy.keepOn(true, true, 11));
        policy.powerChanged(true, true, 100);
        check(policy.keepOn(true, true, 90099));
        check(!policy.keepOn(true, true, 90100));
        check(!policy.keepOn(true, false, 120));
        policy.powerChanged(false, true, 200);
        check(!policy.keepOn(true, true, 200));
        policy.powerChanged(true, true, 400);
        policy.connected();
        policy.powerChanged(false, true, 500);
        check(policy.keepOn(true, true, 500));
        policy.powerChanged(true, true, 600);
        policy.reset();
        check(!policy.keepOn(true, true, 601));
        policy.powerChanged(true, true, 700);
        policy.connected();
        policy.reset();
        check(!policy.keepOn(true, true, 701));
        policy.powerChanged(true, true, 800);
        policy.cancelStartup();
        check(!policy.keepOn(true, true, 801));
        for (int mask=0; mask<32; mask++) {
            check(PowerPolicy.mayDismiss((mask&1)!=0, (mask&2)!=0, (mask&4)!=0,
                    (mask&8)!=0, (mask&16)!=0) == (mask==23));
        }
        int[] schedule = {0,650,1750,3750,-1};
        for (int i=0; i<schedule.length; i++) check(PowerPolicy.dismissDelay(i)==schedule[i]);
        check(PowerPolicy.desktopVersion("0.1.0-alpha.6").equals("0.1.0-alpha.6"));
        check(PowerPolicy.desktopVersion("2.0.1").equals("2.0.1"));
        for (String input : Arrays.asList(null, "", "undefined", "version", "2.0.1\n123", "2.0.1-<alert>"))
            check(PowerPolicy.desktopVersion(input).isEmpty());
        // A user woke the screen before the first frame. Still show the opted-in preview.
        check(PowerPolicy.preview(true,true,true,false) && !PowerPolicy.mayWake(true,true,true,false));
        check(!PowerPolicy.preview(true,false,true,false) && PowerPolicy.mayWake(true,false,true,false));
        check(PowerPolicy.retryDelay(0,true,true)==800);
        check(PowerPolicy.retryDelay(999,true,true)==4000);
        check(PowerPolicy.retryDelay(999,true,false)==30000);
        check(PowerPolicy.retryDelay(999,false,false)==8000);
        check(PowerPolicy.level(new byte[]{0,0,0,0})==0);
        check(PowerPolicy.level(new byte[]{0,64})==0.5);
        check(PowerPolicy.level(new byte[]{0,-128,0,0})==1);
        check(PowerPolicy.level(new byte[]{-1,-1,0,-64})==0.5);

        // Exercise every combination of the background and screen-wake gates.
        for (int flags = 0; flags < 64; flags++) {
            boolean dedicated = (flags & 1) != 0;
            boolean display = (flags & 2) != 0;
            boolean paused = (flags & 4) != 0;
            boolean interactive = (flags & 8) != 0;
            boolean locked = (flags & 16) != 0;
            boolean connected = (flags & 32) != 0;
            boolean retain = !dedicated && display && !paused && interactive && !locked && connected;
            check(PowerPolicy.retainNormal(dedicated, display, paused, interactive, locked, connected) == retain);
        }
        for (int flags = 0; flags < 16; flags++) {
            boolean dedicated = (flags & 1) != 0;
            boolean display = (flags & 2) != 0;
            boolean paused = (flags & 4) != 0;
            boolean userLeft = (flags & 8) != 0;
            boolean watch = dedicated && display && !paused && !userLeft;
            check(policy.mayWatch(dedicated, display, paused, userLeft) == watch);
        }
        for (int flags = 0; flags < 16; flags++) {
            boolean armed = (flags & 1) != 0;
            boolean interactive = (flags & 2) != 0;
            boolean authenticated = (flags & 4) != 0;
            boolean userLeft = (flags & 8) != 0;
            boolean wake = armed && !interactive && authenticated && !userLeft;
            check(PowerPolicy.mayWake(armed, interactive, authenticated, userLeft) == wake);
        }

        check(PowerPolicy.report(false, true, false) == -5);
        check(PowerPolicy.report(false, false, false) == -6);
        check(PowerPolicy.report(true, true, false) == -7);
        check(PowerPolicy.report(true, false, false) == -8);
        check(PowerPolicy.report(false, true, true) == -9);
        check(PowerPolicy.report(true, true, true) == -9);
        check(PowerPolicy.report(false, false, true) == -6);
        check(PowerPolicy.report(true, false, true) == -8);
    }

    public static void main(String[] args) throws Exception {
        verifyAddress();
        verifyMessages();
        verifyAssets();
        verifyPushToTalk();
        verifyPowerPolicy();
        System.out.println("Android policy checks passed: " + checks);
    }
}
