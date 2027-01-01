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
    }

    public static void main(String[] args) throws Exception {
        verifyAddress();
        verifyMessages();
        verifyAssets();
        verifyPushToTalk();
        System.out.println("Android policy checks passed: " + checks);
    }
}
