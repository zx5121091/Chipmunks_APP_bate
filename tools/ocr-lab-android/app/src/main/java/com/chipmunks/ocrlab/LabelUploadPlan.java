package com.chipmunks.ocrlab;

/** Size and quality for the current label image. Keep the byte target soft to protect small print. */
final class LabelUploadPlan {
    static final int TARGET_BYTES = 84 * 1024;
    private static final int FIRST_EDGE = 1152;
    private static final int EDGE_FLOOR = 960;
    private static final int OLD_EDGE_LIMIT = 1280;
    private static final int SHORT_EDGE_FLOOR = 160;
    private static final int FALLBACK_QUALITY = 76;

    final int width, height, quality;
    final boolean sharpen;
    private final int sourceWidth, sourceHeight;

    private LabelUploadPlan(int sourceWidth, int sourceHeight, int edge, int quality) {
        this.sourceWidth = sourceWidth;
        this.sourceHeight = sourceHeight;
        double scale = Math.min(1.0, (double) edge / Math.max(sourceWidth, sourceHeight));
        width = Math.max(1, (int) Math.round(sourceWidth * scale));
        height = Math.max(1, (int) Math.round(sourceHeight * scale));
        this.quality = quality;
        sharpen = width != sourceWidth || height != sourceHeight;
    }

    static LabelUploadPlan first(int sourceWidth, int sourceHeight) {
        if (sourceWidth < 1 || sourceHeight < 1) throw new IllegalArgumentException("Invalid label image size");
        int detailEdge = detailEdge(sourceWidth, sourceHeight);
        int edge = Math.max(FIRST_EDGE, detailEdge);
        int quality = Math.max(sourceWidth, sourceHeight) > edge ? 82 : 85;
        return new LabelUploadPlan(sourceWidth, sourceHeight, edge, quality);
    }

    LabelUploadPlan afterOversize(int jpegBytes) {
        if (jpegBytes <= TARGET_BYTES || quality == FALLBACK_QUALITY) return null;
        int edge = Math.max(width, height);
        // JPEG bytes usually track pixel area. Keep the current dimensions if the
        // estimated gain from resizing is small, since the quality pass also saves bytes.
        double scale = Math.sqrt((double) TARGET_BYTES / jpegBytes);
        int floor = Math.min(edge, Math.max(EDGE_FLOOR, detailEdge(sourceWidth, sourceHeight)));
        int smallerEdge = scale >= 0.92 ? edge : Math.max(floor, (int) Math.round(edge * scale));
        return new LabelUploadPlan(sourceWidth, sourceHeight, smallerEdge, FALLBACK_QUALITY);
    }

    private static int detailEdge(int width, int height) {
        // Preserve short-side pixels on long narrow labels as far as the previous limit permits.
        return (int) Math.min(OLD_EDGE_LIMIT,
                Math.ceil(SHORT_EDGE_FLOOR * (double) Math.max(width, height) / Math.min(width, height)));
    }
}
