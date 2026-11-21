package com.chipmunks.ocrlab;

import android.graphics.Bitmap;
import android.os.SystemClock;

/** Processes only newly acquired, EXIF-oriented photos, before display or annotation. */
final class LabelImageProcessor {
    static final int DECODE_EDGE = 2048;
    private static final int OUTPUT_EDGE = 1600;

    enum Source { ALBUM, AUTOMATIC_CAMERA, MANUAL_CAMERA }

    static final class Result {
        final Bitmap bitmap;
        final boolean corrected;
        final long elapsedMs;
        final String note;

        private Result(Bitmap bitmap, boolean corrected, long started, String note) {
            this.bitmap = bitmap;
            this.corrected = corrected;
            this.elapsedMs = SystemClock.elapsedRealtime() - started;
            this.note = note;
        }
    }

    /**
     * Never recycles or mutates source. Caller owns both source and the returned bitmap,
     * which may be the same object. A failed detection must preserve every source pixel.
     */
    static Result prepare(Bitmap source, Source photoSource) {
        if (source == null || source.isRecycled()) throw new IllegalArgumentException("Invalid photo");
        long started = SystemClock.elapsedRealtime();
        int width = source.getWidth(), height = source.getHeight();
        if (width < 32 || height < 32 || width > DECODE_EDGE || height > DECODE_EDGE) {
            return new Result(source, false, started, "图片不适合自动校正，保留原图");
        }
        try {
            int[] pixels = new int[width * height];
            source.getPixels(pixels, 0, width, 0, 0, width, height);
            boolean fromCamera = photoSource != Source.ALBUM;
            LabelRegionDetector.Detection region = fromCamera
                    ? detectCameraLabel(pixels, width, height, photoSource)
                    : LabelRegionDetector.detect(pixels, width, height);
            if (region == null) {
                return new Result(source, false, started, fromCamera
                        ? "未确认完整标签，保留原图" : "未找到可靠标签边缘，保留原图");
            }
            LabelPerspective.Result image = LabelPerspective.rectify(pixels, width, height,
                    region.corners, OUTPUT_EDGE);
            Bitmap corrected = Bitmap.createBitmap(image.pixels, image.width, image.height, Bitmap.Config.ARGB_8888);
            return new Result(corrected, true, started, "已裁出标签、拉正透视并适度锐化");
        } catch (IllegalArgumentException | OutOfMemoryError unavailable) {
            // Local enhancement is optional. Do not turn a readable original into a failed scan.
            return new Result(source, false, started, "本次未能自动校正，保留原图");
        }
    }

    static LabelRegionDetector.Detection detectCameraLabel(int[] pixels, int width, int height, Source source) {
        // CameraX saves the shared ViewPort crop before ImageLoader applies EXIF orientation.
        // Find a fresh outline, since the label can move before shutter time. If no label
        // still crosses the line after auto capture, keep the complete photo.
        LabelRegionDetector.Detection region = LabelRegionDetector.detectOnLine(pixels, width, height);
        if (region == null && source == Source.MANUAL_CAMERA) {
            region = LabelRegionDetector.detect(pixels, width, height);
        }
        if (region == null) return null;
        // Fine print can fall between the coarse preview sampling points in a saved photo.
        // Recheck inside the same verified outline before falling back to the whole frame.
        return AutoCaptureGate.hasPrintedDetail(pixels, width, region.corners)
                || AutoCaptureGate.hasFinePrintedDetail(pixels, width, region.corners) ? region : null;
    }

    private LabelImageProcessor() {}
}
