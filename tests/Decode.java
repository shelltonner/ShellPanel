package io.shellpanel.monitor;

import com.google.zxing.BinaryBitmap;
import com.google.zxing.RGBLuminanceSource;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;
import java.awt.image.BufferedImage;
import java.io.File;
import javax.imageio.ImageIO;

public final class Decode {
    public static void main(String[] args) throws Exception {
        BufferedImage image = ImageIO.read(new File(args[0]));
        int w = image.getWidth(), h = image.getHeight();
        int[] pixels = image.getRGB(0, 0, w, h, null, 0, w);
        BinaryBitmap bitmap = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(w, h, pixels)));
        Peer peer = new Peer(new QRCodeReader().decode(bitmap).getText());
        if (!peer.address.getHostAddress().equals("10.0.0.1") || peer.port != 39761)
            throw new AssertionError("Bad Windows ticket");
        System.out.println("Windows QR decoded by ZXing and Android peer parser");
    }
}
