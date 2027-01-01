package io.shellpanel.monitor;

import java.net.InetAddress;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import javax.net.ssl.X509TrustManager;

/** The QR code is the only trust bootstrap. Never resolve a host supplied by a QR code. */
final class Peer implements X509TrustManager {
    final InetAddress address;
    final int port;
    final String pin;
    final String token;

    Peer(String qr) throws Exception {
        if (qr == null || qr.length() > 160) throw new IllegalArgumentException();
        String[] fields = qr.split("\\|", -1);
        if (fields.length != 5 || !"SP1".equals(fields[0]) ||
                !fields[2].matches("[1-9][0-9]{0,4}") ||
                !validKey(fields[3]) || !validKey(fields[4])) {
            throw new IllegalArgumentException();
        }
        String[] octets = fields[1].split("\\.", -1);
        if (octets.length != 4) throw new IllegalArgumentException();
        byte[] ip = new byte[4];
        for (int i = 0; i < 4; i++) {
            if (!octets[i].matches("0|[1-9][0-9]{0,2}")) throw new IllegalArgumentException();
            int octet = Integer.parseInt(octets[i]);
            if (octet > 255) throw new IllegalArgumentException();
            ip[i] = (byte) octet;
        }
        address = InetAddress.getByAddress(ip);
        port = Integer.parseInt(fields[2]);
        if (!address.isSiteLocalAddress() || port > 65535) throw new IllegalArgumentException();
        pin = fields[3];
        token = fields[4];
    }

    static boolean validKey(String value) {
        return value != null && value.matches("[0-9a-f]{64}");
    }

    String withToken(String newToken) {
        if (!validKey(newToken)) throw new IllegalArgumentException();
        return "SP1|" + address.getHostAddress() + "|" + port + "|" + pin + "|" + newToken;
    }

    boolean inSubnet(InetAddress local, int prefix) {
        byte[] here = local.getAddress();
        byte[] there = address.getAddress();
        if (here.length != 4 || !local.isSiteLocalAddress() || prefix < 1 || prefix > 31 ||
                address.equals(local)) return false;
        for (int i = 0; i < prefix; i++) {
            if (((here[i / 8] ^ there[i / 8]) & (128 >> (i % 8))) != 0) return false;
        }
        return true;
    }

    boolean matches(byte[] der) throws Exception {
        byte[] expected = new byte[32];
        for (int i = 0; i < expected.length; i++) {
            expected[i] = (byte) Integer.parseInt(pin.substring(i * 2, i * 2 + 2), 16);
        }
        return MessageDigest.isEqual(expected, MessageDigest.getInstance("SHA-256").digest(der));
    }

    @Override public void checkServerTrusted(X509Certificate[] chain, String authType)
            throws CertificateException {
        try {
            if (chain == null || chain.length == 0 || !matches(chain[0].getEncoded())) {
                throw new CertificateException("Unrecognized computer");
            }
            chain[0].checkValidity();
        } catch (Exception error) {
            throw new CertificateException("Certificate verification failed", error);
        }
    }

    @Override public void checkClientTrusted(X509Certificate[] chain, String authType)
            throws CertificateException {
        throw new CertificateException("Client certificates are unsupported");
    }

    @Override public X509Certificate[] getAcceptedIssuers() {
        return new X509Certificate[0];
    }
}
