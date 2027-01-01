package io.shellpanel.monitor;

/** Only bundled resources may execute or draw in the native bridge's WebView. */
final class LocalAssets {
    private static final String ORIGIN = "https://appassets.androidplatform.net/";
    static final String PAGE = ORIGIN + "phone.html";

    static String file(String url) {
        if (url == null || !url.startsWith(ORIGIN)) return null;
        String name = url.substring(ORIGIN.length());
        return mime(name) == null ? null : name;
    }

    static String mime(String name) {
        switch (name) {
            case "phone.html": return "text/html";
            case "phone.css": return "text/css";
            case "panel.js": return "application/javascript";
            case "mono.ttf":
            case "clock.ttf": return "font/ttf";
            case "han.woff2": return "font/woff2";
            default: return null;
        }
    }
}
