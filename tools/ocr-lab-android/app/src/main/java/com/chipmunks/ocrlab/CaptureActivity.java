package com.chipmunks.ocrlab;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.hardware.camera2.CameraCharacteristics;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.Surface;
import android.view.View;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.camera.camera2.interop.Camera2CameraInfo;
import androidx.camera.camera2.interop.ExperimentalCamera2Interop;
import androidx.camera.core.AspectRatio;
import androidx.camera.core.Camera;
import androidx.camera.core.CameraSelector;
import androidx.camera.core.CameraState;
import androidx.camera.core.FocusMeteringAction;
import androidx.camera.core.FocusMeteringResult;
import androidx.camera.core.ImageAnalysis;
import androidx.camera.core.ImageCapture;
import androidx.camera.core.ImageCaptureException;
import androidx.camera.core.ImageProxy;
import androidx.camera.core.Preview;
import androidx.camera.core.UseCaseGroup;
import androidx.camera.core.ViewPort;
import androidx.camera.lifecycle.ProcessCameraProvider;
import androidx.camera.view.PreviewView;
import androidx.camera.view.transform.CoordinateTransform;
import androidx.camera.view.transform.ImageProxyTransformFactory;
import androidx.camera.view.transform.OutputTransform;
import androidx.core.content.ContextCompat;

import com.google.common.util.concurrent.ListenableFuture;

import java.io.File;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

public final class CaptureActivity extends AppCompatActivity {
    static final String PHOTO_NAME = "captureName";
    private static final String AUTOMATIC_CAPTURE = "automaticCapture";
    private static final int SAMPLE_EDGE = 272;
    private static final long ANALYSIS_INTERVAL_MS = 80, MAX_FRAME_AGE_MS = 250;
    private static final String AIM_HINT = "让绿线穿过标签，对焦后自动拍照。";
    private static final String FOCUS_HINT = "正在对焦，请保持标签在绿线上…";
    private static final String RETRY_FOCUS_HINT = "对焦未完成，试着调整距离或光线。";
    private static final String MANUAL_ONLY_HINT = "此相机无法确认自动对焦，请手动拍照。";
    private final ExecutorService analyzerExecutor = Executors.newSingleThreadExecutor();
    private volatile AutoCaptureGate gate = new AutoCaptureGate(0);
    private final AtomicBoolean framePending = new AtomicBoolean();
    private final AtomicBoolean takingPhoto = new AtomicBoolean();
    private final AtomicBoolean resultDelivered = new AtomicBoolean();
    private volatile boolean active, cameraReady;
    private volatile int session;
    private PreviewView preview;
    private ScanLineOverlay guide;
    private TextView hint;
    private Button fallback;
    private ProcessCameraProvider provider;
    private ImageCapture capture;
    private ImageAnalysis analysis;
    private Preview stream;
    private Camera camera;
    private File pendingPhoto;
    private boolean starting;
    // Main-thread state only; analyzer frames still pass through AutoCaptureGate.
    private final AutoFocusCapture autoFocus = new AutoFocusCapture();
    private Runnable focusDeadline;
    private boolean supportsAutoFocus;
    private int boundWidth, boundHeight;
    // Used only by the single camera analyzer thread.
    private long lastAnalysisAt;

    static LabelImageProcessor.Source photoSource(Intent data) {
        return data.getBooleanExtra(AUTOMATIC_CAPTURE, false)
                ? LabelImageProcessor.Source.AUTOMATIC_CAMERA : LabelImageProcessor.Source.MANUAL_CAMERA;
    }

    private final ActivityResultLauncher<String> permission = registerForActivityResult(
            new ActivityResultContracts.RequestPermission(), granted -> {
                if (granted) preview.post(() -> startPreview(session));
                else {
                    hint.setText("相机权限未开启。返回后可以从相册选图。");
                    fallback.setEnabled(false);
                }
            });

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setPadding(LabUi.dp(this, 12), LabUi.dp(this, 8), LabUi.dp(this, 12), LabUi.dp(this, 8));
        layout.setBackgroundColor(LabUi.PAGE);
        LinearLayout header = new LinearLayout(this);
        header.setGravity(Gravity.CENTER_VERTICAL);
        Button back = LabUi.button(this, "返回", false);
        back.setOnClickListener(view -> finish());
        header.addView(back, new LinearLayout.LayoutParams(-2, -2));
        TextView title = LabUi.text(this, "标签拍照", 18);
        title.setPadding(LabUi.dp(this, 12), 0, 0, 0);
        header.addView(title, new LinearLayout.LayoutParams(0, -2, 1f));
        layout.addView(header);
        hint = LabUi.text(this, AIM_HINT, 14);
        hint.setMinLines(2);
        hint.setPadding(0, LabUi.dp(this, 8), 0, LabUi.dp(this, 8));
        hint.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        layout.addView(hint);

        FrameLayout viewport = new FrameLayout(this);
        preview = new PreviewView(this);
        preview.setImplementationMode(PreviewView.ImplementationMode.COMPATIBLE);
        preview.setScaleType(PreviewView.ScaleType.FIT_CENTER);
        preview.setBackgroundColor(Color.BLACK);
        preview.setContentDescription("标签相机预览，绿线穿过标签并完成对焦后自动拍照");
        preview.setOnTouchListener((view, event) -> {
            if (event.getAction() == MotionEvent.ACTION_UP && camera != null && !takingPhoto.get()) {
                view.performClick();
                resetGate();
                try {
                    camera.getCameraControl().startFocusAndMetering(new FocusMeteringAction.Builder(
                            preview.getMeteringPointFactory().createPoint(event.getX(), event.getY()))
                            .setAutoCancelDuration(3, TimeUnit.SECONDS).build());
                } catch (IllegalArgumentException | IllegalStateException ignored) { /* Unsupported focus region. */ }
            }
            return true;
        });
        viewport.addView(preview, new FrameLayout.LayoutParams(-1, -1));
        guide = new ScanLineOverlay(this);
        guide.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        viewport.addView(guide, new FrameLayout.LayoutParams(-1, -1));
        // The preview has a finite remaining height; no scroll container wraps this screen.
        layout.addView(viewport, new LinearLayout.LayoutParams(-1, 0, 1f));
        LinearLayout footer = new LinearLayout(this);
        footer.setGravity(Gravity.CENTER_VERTICAL);
        TextView help = LabUi.text(this, "轻点文字可对焦\n拍好后自动返回", 12);
        help.setTextColor(LabUi.MUTED);
        footer.addView(help, new LinearLayout.LayoutParams(0, -2, 1f));
        fallback = LabUi.button(this, "手动拍照", false);
        fallback.setEnabled(false);
        fallback.setOnClickListener(view -> {
            if (capture == null || !cameraReady) restartPreview();
            else takePhoto(session, false);
        });
        LinearLayout.LayoutParams buttonParams = new LinearLayout.LayoutParams(-2, -2);
        buttonParams.setMargins(LabUi.dp(this, 8), LabUi.dp(this, 8), 0, 0);
        footer.addView(fallback, buttonParams);
        layout.addView(footer);
        LabUi.setRoot(this, layout);

        preview.getPreviewStreamState().observe(this, stateValue -> {
            if (!active || capture == null) return;
            boolean ready = stateValue == PreviewView.StreamState.STREAMING;
            if (ready && !cameraReady) {
                resetGate();
                hint.setText(AIM_HINT);
            }
            cameraReady = ready;
            if (!ready) {
                resetGate();
                guide.clear();
            }
            if (ready) fallback.setText("手动拍照");
            fallback.setEnabled(ready && !takingPhoto.get());
        });
        preview.addOnLayoutChangeListener((view, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom) -> {
            if (!active || takingPhoto.get() || right <= left || bottom <= top) return;
            if (boundWidth != right - left || boundHeight != bottom - top) {
                if (capture != null || starting) restartPreview();
                else startPreview(session);
            }
        });
        if (state == null && !hasCameraPermission()) permission.launch(Manifest.permission.CAMERA);
    }

    @Override protected void onResume() {
        super.onResume();
        active = true;
        session++;
        resetGate();
        if (hasCameraPermission()) preview.post(() -> startPreview(session));
        else hint.setText("需要相机权限。返回后也可以从相册选图。");
    }

    @Override protected void onPause() {
        active = false;
        session++;
        // Detach ownership before unbinding: CameraX can deliver the old callback
        // immediately, much later, or after a new resumed session has started.
        File abandoned = pendingPhoto;
        pendingPhoto = null;
        takingPhoto.set(false);
        stopCamera();
        resetGate();
        if (abandoned != null) abandoned.delete();
        super.onPause();
    }

    @Override protected void onDestroy() {
        analyzerExecutor.shutdownNow();
        super.onDestroy();
    }

    private boolean hasCameraPermission() {
        return ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
    }

    private void resetGate() {
        // Replacing the gate also invalidates any analysis result queued before a reset.
        clearAutoFocus();
        gate = new AutoCaptureGate(SystemClock.elapsedRealtime());
    }

    private boolean current(int token) {
        return active && token == session && !isFinishing() && !isDestroyed() && !resultDelivered.get();
    }

    private void restartPreview() {
        if (!active || !hasCameraPermission() || takingPhoto.get()) return;
        session++;
        stopCamera();
        resetGate();
        startPreview(session);
    }

    private void startPreview(int token) {
        if (!current(token) || !hasCameraPermission() || starting || capture != null
                || preview.getWidth() <= 0 || preview.getHeight() <= 0) return;
        ViewPort viewPort = preview.getViewPort();
        if (viewPort == null) return;
        starting = true;
        boundWidth = preview.getWidth();
        boundHeight = preview.getHeight();
        hint.setText("正在打开相机…");
        fallback.setEnabled(false);
        ListenableFuture<ProcessCameraProvider> future = ProcessCameraProvider.getInstance(this);
        future.addListener(() -> {
            if (!current(token)) return;
            try {
                provider = future.get();
                int rotation = preview.getDisplay() == null ? Surface.ROTATION_0 : preview.getDisplay().getRotation();
                stream = new Preview.Builder().setTargetAspectRatio(AspectRatio.RATIO_4_3).setTargetRotation(rotation).build();
                stream.setSurfaceProvider(preview.getSurfaceProvider());
                capture = new ImageCapture.Builder().setTargetAspectRatio(AspectRatio.RATIO_4_3)
                        .setTargetRotation(rotation).setCaptureMode(ImageCapture.CAPTURE_MODE_MINIMIZE_LATENCY).build();
                analysis = new ImageAnalysis.Builder().setTargetResolution(new android.util.Size(640, 480))
                        .setTargetRotation(rotation).setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST).build();
                analysis.setAnalyzer(analyzerExecutor, image -> analyze(image, token));
                UseCaseGroup group = new UseCaseGroup.Builder().setViewPort(viewPort)
                        .addUseCase(stream).addUseCase(capture).addUseCase(analysis).build();
                camera = provider.bindToLifecycle(this, CameraSelector.DEFAULT_BACK_CAMERA, group);
                supportsAutoFocus = hasAdjustableFocus(camera);
                camera.getCameraInfo().getCameraState().observe(this, stateValue -> {
                    if (!current(token)) return;
                    if (stateValue.getError() != null) {
                        cameraReady = false;
                        resetGate();
                        guide.clear();
                        hint.setText("相机暂不可用，请点“重试相机”或返回选图。");
                        fallback.setText("重试相机");
                        fallback.setEnabled(!takingPhoto.get());
                    } else if (stateValue.getType() == CameraState.Type.OPEN
                            && preview.getPreviewStreamState().getValue() == PreviewView.StreamState.STREAMING) {
                        cameraReady = true;
                        fallback.setText("手动拍照");
                        fallback.setEnabled(!takingPhoto.get());
                    }
                });
                starting = false;
            } catch (Exception error) {
                stopCamera();
                hint.setText("暂时无法打开后置相机。可重试，或返回选图。");
                fallback.setText("重试相机");
                fallback.setEnabled(true);
            }
        }, ContextCompat.getMainExecutor(this));
    }

    private void stopCamera() {
        cameraReady = false;
        starting = false;
        clearAutoFocus();
        if (camera != null) camera.getCameraInfo().getCameraState().removeObservers(this);
        if (analysis != null) analysis.clearAnalyzer();
        if (provider != null) {
            if (stream != null) provider.unbind(stream);
            if (analysis != null) provider.unbind(analysis);
            if (capture != null) provider.unbind(capture);
        }
        stream = null;
        analysis = null;
        capture = null;
        camera = null;
        supportsAutoFocus = false;
        if (fallback != null) fallback.setEnabled(false);
        if (guide != null) guide.clear();
    }

    @androidx.annotation.OptIn(markerClass = ExperimentalCamera2Interop.class)
    private static boolean hasAdjustableFocus(Camera camera) {
        // CameraX may report success on a fixed-focus camera. Require a movable lens and
        // AF mode before treating its completion as proof of a focus attempt.
        Camera2CameraInfo info = Camera2CameraInfo.from(camera.getCameraInfo());
        Float distance = info.getCameraCharacteristic(CameraCharacteristics.LENS_INFO_MINIMUM_FOCUS_DISTANCE);
        int[] modes = info.getCameraCharacteristic(CameraCharacteristics.CONTROL_AF_AVAILABLE_MODES);
        if (distance == null || distance <= 0 || modes == null) return false;
        for (int mode : modes) {
            if (mode == CameraCharacteristics.CONTROL_AF_MODE_AUTO) return true;
        }
        return false;
    }

    @androidx.annotation.OptIn(markerClass = androidx.camera.view.TransformExperimental.class)
    private void analyze(ImageProxy image, int token) {
        AutoCaptureGate frameGate = gate;
        boolean ownsDelivery = false;
        boolean posted = false;
        try {
            if (!current(token) || !cameraReady || takingPhoto.get()) return;
            long observedAt = SystemClock.elapsedRealtime();
            if (observedAt - lastAnalysisAt < ANALYSIS_INTERVAL_MS
                    || !framePending.compareAndSet(false, true)) return;
            ownsDelivery = true;
            lastAnalysisAt = observedAt;
            int rotation = image.getImageInfo().getRotationDegrees();
            Rect crop = image.getCropRect();
            boolean swapped = rotation == 90 || rotation == 270;
            float rotatedWidth = swapped ? crop.height() : crop.width();
            float rotatedHeight = swapped ? crop.width() : crop.height();
            float scale = Math.min(1f, SAMPLE_EDGE / Math.max(rotatedWidth, rotatedHeight));
            int width = Math.round(rotatedWidth * scale), height = Math.round(rotatedHeight * scale);
            if (width < 1 || height < 1) return;
            int[] pixels = sampleFrame(image, crop, rotation, width, height);
            ImageProxyTransformFactory factory = new ImageProxyTransformFactory();
            factory.setUsingCropRect(true);
            factory.setUsingRotationDegrees(true);
            OutputTransform source = factory.getOutputTransform(image);
            if (!current(token) || frameGate != gate) return;
            AutoCaptureGate.Result result = frameGate.evaluate(observedAt, pixels, width, height);
            float[] line = {rotatedWidth * ScanLine.LEFT, rotatedHeight * ScanLine.Y,
                    rotatedWidth * ScanLine.RIGHT, rotatedHeight * ScanLine.Y};
            float[] outline = null;
            if (result.corners != null) {
                outline = new float[result.corners.length];
                for (int i = 0; i < outline.length; i += 2) {
                    outline[i] = (float) (result.corners[i] + 0.5) * rotatedWidth / width;
                    outline[i + 1] = (float) (result.corners[i + 1] + 0.5) * rotatedHeight / height;
                }
            }
            float[] labelOutline = outline;
            ContextCompat.getMainExecutor(this).execute(() ->
                    showAnalysis(token, frameGate, observedAt, source, result.state, line, labelOutline));
            posted = true;
        } catch (RuntimeException error) {
            if (ownsDelivery && current(token) && frameGate == gate && !takingPhoto.get()) {
                frameGate.discardDetection();
            }
        } finally {
            if (ownsDelivery && !posted) framePending.set(false);
            image.close();
        }
    }

    @androidx.annotation.OptIn(markerClass = androidx.camera.view.TransformExperimental.class)
    private void showAnalysis(int token, AutoCaptureGate frameGate, long observedAt,
                              OutputTransform source, AutoCaptureGate.State state, float[] line, float[] outline) {
        try {
            if (!current(token) || frameGate != gate || takingPhoto.get() || !cameraReady) return;
            OutputTransform target = preview.getOutputTransform();
            if (target == null || SystemClock.elapsedRealtime() - observedAt > MAX_FRAME_AGE_MS) {
                if (state == AutoCaptureGate.State.READY) frameGate.discardDetection();
                return;
            }
            CoordinateTransform transform = new CoordinateTransform(source, target);
            transform.mapPoints(line);
            guide.update(line);
            if (state == AutoCaptureGate.State.READY) {
                transform.mapPoints(outline);
                handleLabelOnLine(token, frameGate, observedAt, new AutoFocusCapture.Target(outline));
            } else if (autoFocus.current() == null) {
                showQualityHint(state);
            }
        } catch (IllegalStateException | IllegalArgumentException error) {
            if (state == AutoCaptureGate.State.READY && !takingPhoto.get()) frameGate.discardDetection();
        } finally {
            framePending.set(false);
        }
    }

    private void handleLabelOnLine(int token, AutoCaptureGate frameGate, long observedAt,
                                   AutoFocusCapture.Target target) {
        long now = SystemClock.elapsedRealtime();
        if (autoFocus.current() != null) {
            switch (autoFocus.confirm(observedAt, now, target)) {
                case CAPTURE:
                    clearFocusDeadline();
                    takePhoto(token, true);
                    return;
                case WAIT:
                    frameGate.discardDetection();
                    return;
                case REFOCUS:
                    clearAutoFocus();
                    break;
            }
        }
        if (!supportsAutoFocus) {
            setHint(MANUAL_ONLY_HINT);
            frameGate.discardDetection();
            return;
        }
        AutoFocusCapture.Attempt attempt = autoFocus.begin(now, target);
        if (attempt == null) {
            frameGate.discardDetection();
            return;
        }
        try {
            FocusMeteringAction action = new FocusMeteringAction.Builder(
                    preview.getMeteringPointFactory().createPoint(target.x, target.y, 0.12f),
                    FocusMeteringAction.FLAG_AF).disableAutoCancel().build();
            if (!camera.getCameraInfo().isFocusMeteringSupported(action)) {
                supportsAutoFocus = false;
                failAutoFocus(frameGate, MANUAL_ONLY_HINT);
                return;
            }
            setHint(FOCUS_HINT);
            scheduleFocusDeadline(attempt, frameGate, AutoFocusCapture.FOCUS_TIMEOUT_MS);
            ListenableFuture<FocusMeteringResult> future = camera.getCameraControl().startFocusAndMetering(action);
            future.addListener(() -> {
                if (!current(token) || frameGate != gate || !cameraReady || takingPhoto.get()
                        || autoFocus.current() != attempt) return;
                try {
                    boolean locked = future.get().isFocusSuccessful()
                            && autoFocus.focused(attempt, SystemClock.elapsedRealtime());
                    if (locked) {
                        scheduleFocusDeadline(attempt, frameGate, AutoFocusCapture.CONFIRM_TIMEOUT_MS);
                        // Allow a new image through only after the lens has reported success.
                        frameGate.discardDetection();
                    } else {
                        failAutoFocus(frameGate, RETRY_FOCUS_HINT);
                    }
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                    failAutoFocus(frameGate, RETRY_FOCUS_HINT);
                } catch (java.util.concurrent.ExecutionException | java.util.concurrent.CancellationException error) {
                    failAutoFocus(frameGate, RETRY_FOCUS_HINT);
                }
            }, ContextCompat.getMainExecutor(this));
        } catch (IllegalArgumentException | IllegalStateException error) {
            failAutoFocus(frameGate, RETRY_FOCUS_HINT);
        }
    }

    private void scheduleFocusDeadline(AutoFocusCapture.Attempt attempt, AutoCaptureGate frameGate, long delay) {
        clearFocusDeadline();
        focusDeadline = () -> {
            if (autoFocus.current() == attempt && frameGate == gate && !takingPhoto.get()) {
                failAutoFocus(frameGate, RETRY_FOCUS_HINT);
            }
        };
        preview.postDelayed(focusDeadline, delay);
    }

    private void clearFocusDeadline() {
        if (focusDeadline == null) return;
        preview.removeCallbacks(focusDeadline);
        focusDeadline = null;
    }

    private void failAutoFocus(AutoCaptureGate frameGate, String message) {
        clearFocusDeadline();
        autoFocus.fail(SystemClock.elapsedRealtime());
        cancelMetering();
        frameGate.discardDetection();
        setHint(message);
    }

    private void clearAutoFocus() {
        clearFocusDeadline();
        boolean hadAttempt = autoFocus.current() != null;
        autoFocus.reset();
        if (hadAttempt) cancelMetering();
    }

    private void cancelMetering() {
        if (camera == null) return;
        try {
            camera.getCameraControl().cancelFocusAndMetering();
        } catch (IllegalStateException ignored) { /* Camera has already closed. */ }
    }

    private static int[] sampleFrame(ImageProxy image, Rect crop, int rotation, int width, int height) {
        ImageProxy.PlaneProxy[] planes = image.getPlanes();
        PlaneSampler luma = new PlaneSampler(planes[0]);
        PlaneSampler chromaU = new PlaneSampler(planes[1]);
        PlaneSampler chromaV = new PlaneSampler(planes[2]);
        int[] values = new int[width * height];
        for (int y = 0; y < height; y++) {
            for (int x = 0; x < width; x++) {
                float u = (x + 0.5f) / width;
                float v = (y + 0.5f) / height;
                float rawX = u, rawY = v;
                if (rotation == 90) { rawX = v; rawY = 1 - u; }
                else if (rotation == 180) { rawX = 1 - u; rawY = 1 - v; }
                else if (rotation == 270) { rawX = 1 - v; rawY = u; }
                int px = crop.left + Math.min(crop.width() - 1, (int) (rawX * crop.width()));
                int py = crop.top + Math.min(crop.height() - 1, (int) (rawY * crop.height()));
                // CameraX analysis uses YUV_420_888. U/V have half the luma resolution;
                // each plane can have its own row stride and interleaving.
                int yy = Math.max(0, luma.at(px, py) - 16);
                int cb = chromaU.at(px / 2, py / 2) - 128;
                int cr = chromaV.at(px / 2, py / 2) - 128;
                int red = channel(298 * yy + 409 * cr);
                int green = channel(298 * yy - 100 * cb - 208 * cr);
                int blue = channel(298 * yy + 516 * cb);
                values[y * width + x] = 0xff000000 | red << 16 | green << 8 | blue;
            }
        }
        return values;
    }

    private static int channel(int value) { return Math.max(0, Math.min(255, (value + 128) >> 8)); }

    private static final class PlaneSampler {
        private final ByteBuffer buffer;
        private final int origin, rowStride, pixelStride;

        PlaneSampler(ImageProxy.PlaneProxy plane) {
            buffer = plane.getBuffer();
            origin = buffer.position();
            rowStride = plane.getRowStride();
            pixelStride = plane.getPixelStride();
        }

        int at(int x, int y) {
            return buffer.get(origin + y * rowStride + x * pixelStride) & 0xff;
        }
    }

    private void showQualityHint(AutoCaptureGate.State state) {
        String value;
        switch (state) {
            case TOO_DARK: value = "光线太暗，请移到明亮处。"; break;
            case TOO_BRIGHT: value = "画面过亮，请避开反光。"; break;
            case NEED_LABEL: value = AIM_HINT; break;
            default: value = "相机准备中，请对准标签…";
        }
        setHint(value);
    }

    private void setHint(String value) {
        if (!value.contentEquals(hint.getText())) hint.setText(value);
    }

    private void takePhoto(int token, boolean automatic) {
        if (!current(token) || !cameraReady || capture == null || !takingPhoto.compareAndSet(false, true)) return;
        if (!automatic) clearAutoFocus();
        gate.captureStarted();
        File photo;
        try {
            photo = File.createTempFile("ocr-capture-", ".jpg", getCacheDir());
        } catch (IOException error) {
            takingPhoto.set(false);
            resetGate();
            hint.setText("无法保存照片，请检查存储空间后重试。");
            return;
        }
        pendingPhoto = photo;
        fallback.setEnabled(false);
        hint.setText("正在拍照，拍好后自动返回…");
        try {
            capture.takePicture(new ImageCapture.OutputFileOptions.Builder(photo).build(),
                    ContextCompat.getMainExecutor(this), new ImageCapture.OnImageSavedCallback() {
                @Override public void onImageSaved(@NonNull ImageCapture.OutputFileResults result) {
                    if (!photo.isFile() || photo.length() == 0) {
                        failedPhoto(photo, token);
                        return;
                    }
                    if (!current(token) || !resultDelivered.compareAndSet(false, true)) {
                        cancelledPhoto(photo);
                        return;
                    }
                    pendingPhoto = null;
                    setResult(RESULT_OK, new Intent().putExtra(PHOTO_NAME, photo.getName())
                            .putExtra(AUTOMATIC_CAPTURE, automatic));
                    finish();
                }
                @Override public void onError(@NonNull ImageCaptureException error) {
                    failedPhoto(photo, token);
                }
            });
        } catch (RuntimeException error) {
            failedPhoto(photo, token);
        }
    }

    private void cancelledPhoto(File photo) {
        photo.delete();
        if (pendingPhoto == photo) {
            pendingPhoto = null;
            takingPhoto.set(false);
            resetGate();
            if (active && !isFinishing() && !isDestroyed()) fallback.setEnabled(cameraReady);
        }
    }

    private void failedPhoto(File photo, int token) {
        cancelledPhoto(photo);
        if (!current(token)) return;
        hint.setText("拍照失败，请重试；也可手动拍照。");
        fallback.setEnabled(cameraReady);
    }

    private static final class ScanLineOverlay extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private float[] line;
        ScanLineOverlay(Context context) {
            super(context);
            paint.setStrokeCap(Paint.Cap.ROUND);
        }
        void update(float[] points) {
            if (java.util.Arrays.equals(line, points)) return;
            line = points;
            invalidate();
        }
        void clear() {
            if (line == null) return;
            line = null;
            invalidate();
        }
        @Override protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            if (line == null) return;
            // A dark outline keeps the green visible on light paper and reflections.
            paint.setStrokeWidth(LabUi.dp(getContext(), 4));
            paint.setColor(0x99000000);
            canvas.drawLine(line[0], line[1], line[2], line[3], paint);
            paint.setStrokeWidth(LabUi.dp(getContext(), 2));
            paint.setColor(0xff6ee7b7);
            canvas.drawLine(line[0], line[1], line[2], line[3], paint);
        }
    }
}
