package com.chipmunks.ocrlab;

import java.util.concurrent.atomic.AtomicBoolean;

/** One-frame paper-outline and print check. The cloud still reads the label text. */
final class AutoCaptureGate {
    private static final long STARTUP_MS = 200;
    // The previous 10% minimum was relative to the 86% by 66% box.
    private static final double MIN_FRAME_COVERAGE = 0.056;
    private static final int DARK_LUMINANCE = 30;
    private static final int DETAIL_WIDTH = 52, DETAIL_HEIGHT = 32;
    private static final int DETAIL_SPAN = 3, MIN_DETAIL_CONTRAST = 18, MIN_DETAIL_SAMPLES = 6;

    enum State { SETTLING, TOO_DARK, TOO_BRIGHT, NEED_LABEL, READY, CAPTURING }

    static final class Result {
        final State state;
        final double[] corners;

        private Result(State state, double[] corners) {
            this.state = state;
            this.corners = corners;
        }
    }

    private final long openedAt;
    private final AtomicBoolean fired = new AtomicBoolean();

    AutoCaptureGate(long now) { openedAt = now; }

    void captureStarted() { fired.set(true); }

    // A detected frame can expire while waiting for the preview transform. Resume on
    // the next frame without treating that as a new camera startup.
    void discardDetection() { fired.set(false); }

    Result evaluate(long now, int[] argb, int width, int height) {
        if (fired.get()) return result(State.CAPTURING);
        if (now < openedAt || now - openedAt < STARTUP_MS) return result(State.SETTLING);
        if (width < 40 || height < 30 || argb == null
                || (long) width * height != argb.length) return result(State.NEED_LABEL);
        long sum = 0;
        int brightest = 0;
        for (int pixel : argb) {
            int light = luminance(pixel);
            sum += light;
            brightest = Math.max(brightest, light);
        }
        double mean = sum / (double) argb.length;
        if (brightest < DARK_LUMINANCE) return result(State.TOO_DARK);
        if (mean > 250) return result(State.TOO_BRIGHT);

        LabelRegionDetector.Detection paper = LabelRegionDetector.detectOnLine(argb, width, height);
        // A dark table can outweigh a properly lit label in the scene average.
        // Only use that average as a hint once a usable label has been ruled out.
        if (paper == null || paper.areaFraction < MIN_FRAME_COVERAGE
                || !(hasPrintedDetail(argb, width, paper.corners)
                        || hasFinePrintedDetail(argb, width, paper.corners))) {
            return result(mean < DARK_LUMINANCE ? State.TOO_DARK : State.NEED_LABEL);
        }
        if (!fired.compareAndSet(false, true)) return result(State.CAPTURING);
        return new Result(State.READY, paper.corners);
    }

    /**
     * Sample inside the detected sheet, away from its border. Count darker marks with lighter
     * paper on both sides to distinguish printed content from a blank sheet under uneven light.
     * This uses local contrast and allows soft strokes; it does not use a focus or motion score.
     */
    static boolean hasPrintedDetail(int[] pixels, int width, double[] corners) {
        return hasPrintedDetail(pixels, width, corners, 1);
    }

    static boolean hasFinePrintedDetail(int[] pixels, int width, double[] corners) {
        return hasPrintedDetail(pixels, width, corners, 2);
    }

    private static boolean hasPrintedDetail(int[] pixels, int width, double[] corners, int density) {
        int columns = DETAIL_WIDTH * density, rows = DETAIL_HEIGHT * density;
        int[] detail = new int[columns * rows];
        for (int y = 0; y < rows; y++) {
            double v = 0.05 + 0.90 * (y + 0.5) / rows;
            double leftX = lerp(corners[0], corners[6], v), leftY = lerp(corners[1], corners[7], v);
            double rightX = lerp(corners[2], corners[4], v), rightY = lerp(corners[3], corners[5], v);
            for (int x = 0; x < columns; x++) {
                double u = 0.05 + 0.90 * (x + 0.5) / columns;
                int px = (int) Math.round(lerp(leftX, rightX, u));
                int py = (int) Math.round(lerp(leftY, rightY, u));
                detail[y * columns + x] = luminance(pixels[py * width + px]);
            }
        }
        int marks = 0;
        int span = DETAIL_SPAN * density, verticalSpan = span * columns;
        int requiredMarks = MIN_DETAIL_SAMPLES * density * density;
        for (int y = span; y < rows - span; y++) {
            for (int x = span; x < columns - span; x++) {
                int i = y * columns + x;
                int lighter = detail[i] + MIN_DETAIL_CONTRAST;
                boolean betweenLightPixels = (detail[i - span] >= lighter
                        && detail[i + span] >= lighter)
                        || (detail[i - verticalSpan] >= lighter && detail[i + verticalSpan] >= lighter);
                if (betweenLightPixels && ++marks >= requiredMarks) return true;
            }
        }
        return false;
    }

    private static Result result(State state) { return new Result(state, null); }

    private static int luminance(int pixel) {
        return (77 * (pixel >>> 16 & 255) + 150 * (pixel >>> 8 & 255) + 29 * (pixel & 255)) >> 8;
    }

    private static double lerp(double a, double b, double ratio) { return a + (b - a) * ratio; }
}
