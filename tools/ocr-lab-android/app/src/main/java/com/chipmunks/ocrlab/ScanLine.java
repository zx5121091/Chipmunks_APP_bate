package com.chipmunks.ocrlab;

/** Shared geometry for the viewfinder overlay and detection on oriented camera pixels. */
final class ScanLine {
    static final float LEFT = 0.04f, RIGHT = 1f - LEFT, Y = 0.5f;

    private ScanLine() { }

    static boolean crosses(double[] corners, int width, int height) {
        double y = height * Y - 0.5;
        double minY = Double.POSITIVE_INFINITY, maxY = Double.NEGATIVE_INFINITY;
        double left = Double.POSITIVE_INFINITY, right = Double.NEGATIVE_INFINITY;
        for (int i = 0; i < 8; i += 2) {
            int j = (i + 2) % 8;
            double ay = corners[i + 1], by = corners[j + 1];
            minY = Math.min(minY, ay);
            maxY = Math.max(maxY, ay);
            if ((ay > y) == (by > y)) continue;
            double x = corners[i] + (corners[j] - corners[i]) * (y - ay) / (by - ay);
            left = Math.min(left, x);
            right = Math.max(right, x);
        }
        // Mere contact with a corner or the top/bottom edge is not an interior crossing.
        if (y <= minY || y >= maxY) return false;
        double visibleSpan = Math.min(right, width * RIGHT - 0.5) - Math.max(left, width * LEFT - 0.5);
        return visibleSpan >= Math.max(width, height) / 128.0;
    }
}
