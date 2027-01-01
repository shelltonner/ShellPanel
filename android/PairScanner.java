package io.shellpanel.monitor;

import android.content.Context;
import android.graphics.ImageFormat;
import android.hardware.Camera;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.WindowManager;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.ReaderException;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;
import java.io.IOException;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** The rear camera is open only on the scan screen. No frame is saved. */
@SuppressWarnings("deprecation")
final class PairScanner extends SurfaceView implements SurfaceHolder.Callback {
    interface Callback {
        void scan(Peer peer);
        void scanError(String message);
    }

    private final Callback callback;
    private final ExecutorService decoder = Executors.newSingleThreadExecutor();
    private Camera camera;
    private boolean closed;
    private int width;
    private int height;

    PairScanner(Context context, Callback callback) {
        super(context);
        this.callback = callback;
        getHolder().addCallback(this);
    }

    private int rotation() {
        WindowManager manager = (WindowManager) getContext().getSystemService(Context.WINDOW_SERVICE);
        switch (manager.getDefaultDisplay().getRotation()) {
            case Surface.ROTATION_90: return 90;
            case Surface.ROTATION_180: return 180;
            case Surface.ROTATION_270: return 270;
            default: return 0;
        }
    }

    @Override public void surfaceCreated(SurfaceHolder holder) {
        if (closed) return;
        try {
            Camera.CameraInfo info = new Camera.CameraInfo();
            int id = 0;
            for (; id < Camera.getNumberOfCameras(); id++) {
                Camera.getCameraInfo(id, info);
                if (info.facing == Camera.CameraInfo.CAMERA_FACING_BACK) break;
            }
            if (id == Camera.getNumberOfCameras()) {
                callback.scanError("这台设备需要后置相机才能扫码");
                return;
            }
            camera = Camera.open(id);
            Camera.Parameters params = camera.getParameters();
            Camera.Size best = params.getPreviewSize();
            for (Camera.Size size : params.getSupportedPreviewSizes()) {
                if (score(size) < score(best)) best = size;
            }
            width = best.width;
            height = best.height;
            params.setPreviewSize(width, height);
            params.setPreviewFormat(ImageFormat.NV21);
            List<String> focus = params.getSupportedFocusModes();
            if (focus != null && focus.contains(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE)) {
                params.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE);
            }
            camera.setParameters(params);
            int angle = (info.orientation - rotation() + 360) % 360;
            camera.setDisplayOrientation(angle);
            // Fill the preview square while keeping the QR modules square.
            int side = Math.min(getWidth(), getHeight());
            int wide = Math.round(side * width / (float) height);
            getLayoutParams().width = angle % 180 == 0 ? wide : side;
            getLayoutParams().height = angle % 180 == 0 ? side : wide;
            requestLayout();
            camera.setPreviewDisplay(holder);
            camera.setErrorCallback((error, device) -> {
                if (device == camera) {
                    release();
                    callback.scanError("相机连接中断，请重新尝试");
                }
            });
            camera.startPreview();
            next();
        } catch (RuntimeException | IOException error) {
            release();
            callback.scanError("无法启动相机，请检查权限或关闭正在使用相机的应用");
        }
    }

    private static int score(Camera.Size size) {
        return Math.abs(size.width - 1280) + Math.abs(size.height - 720);
    }

    private void next() {
        if (closed || camera == null) return;
        try {
            camera.setOneShotPreviewCallback((data, source) -> {
                if (closed || camera != source) return;
                decoder.execute(() -> decode(data, source));
            });
        } catch (RuntimeException error) {
            release();
            callback.scanError("相机预览中断，请重新尝试");
        }
    }

    private void decode(byte[] data, Camera source) {
        try {
            int side = Math.min(width, height);
            PlanarYUVLuminanceSource image = new PlanarYUVLuminanceSource(data, width, height,
                    (width - side) / 2, (height - side) / 2, side, side, false);
            BinaryBitmap bitmap = new BinaryBitmap(new HybridBinarizer(image));
            String code = new QRCodeReader().decode(bitmap).getText();
            Peer peer = new Peer(code);
            post(() -> {
                if (closed || source != camera) return;
                release();
                callback.scan(peer);
            });
            return;
        } catch (ReaderException ignored) {
            // Keep scanning until the complete QR code is in view.
        } catch (Exception invalid) {
            post(() -> {
                if (!closed && source == camera) callback.scanError("请扫描 ShellPanel 的局域网配对码");
            });
        }
        postDelayed(() -> { if (camera == source) next(); }, 140);
    }

    void release() {
        closed = true;
        decoder.shutdownNow();
        if (camera == null) return;
        Camera old = camera;
        camera = null;
        try { old.stopPreview(); } catch (RuntimeException ignored) {}
        try { old.release(); } catch (RuntimeException ignored) {}
    }

    @Override public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {}
    @Override public void surfaceDestroyed(SurfaceHolder holder) { release(); }
}
