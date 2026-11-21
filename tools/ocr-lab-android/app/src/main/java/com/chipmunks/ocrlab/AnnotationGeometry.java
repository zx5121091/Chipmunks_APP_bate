package com.chipmunks.ocrlab;

import java.util.List;

/** Android-independent image placement and hit testing in the same normalized coordinate space. */
final class AnnotationGeometry {
    static final class Placement {
        final float left, top, right, bottom, panX, panY;
        Placement(float left, float top, float right, float bottom, float panX, float panY) {
            this.left = left; this.top = top; this.right = right; this.bottom = bottom;
            this.panX = panX; this.panY = panY;
        }
        float width() { return right - left; }
        float height() { return bottom - top; }
    }
    private AnnotationGeometry() {}

    static Placement place(int imageWidth, int imageHeight, int viewWidth, int viewHeight,
                           float zoom, float panX, float panY) {
        if (imageWidth <= 0 || imageHeight <= 0 || viewWidth <= 0 || viewHeight <= 0) {
            return new Placement(0, 0, 0, 0, 0, 0);
        }
        float scale = Math.min((float) viewWidth / imageWidth, (float) viewHeight / imageHeight);
        float width = imageWidth * scale * zoom, height = imageHeight * scale * zoom;
        float limitX = Math.max(0, (width - viewWidth) / 2f), limitY = Math.max(0, (height - viewHeight) / 2f);
        float x = Math.max(-limitX, Math.min(limitX, panX)), y = Math.max(-limitY, Math.min(limitY, panY));
        return new Placement((viewWidth - width) / 2 + x, (viewHeight - height) / 2 + y,
                (viewWidth + width) / 2 + x, (viewHeight + height) / 2 + y, x, y);
    }

    static TextLine hit(Placement image, List<TextLine> lines, float x, float y, float tolerance) {
        if (image.width() <= 0 || image.height() <= 0 || x < image.left || x >= image.right
                || y < image.top || y >= image.bottom) return null;
        TextLine result = null;
        double best = Double.POSITIVE_INFINITY;
        for (TextLine line : lines) {
            float left = image.left + image.width() * line.left / 1000f;
            float top = image.top + image.height() * line.top / 1000f;
            float right = image.left + image.width() * line.right / 1000f;
            float bottom = image.top + image.height() * line.bottom / 1000f;
            boolean exact = x >= left && x <= right && y >= top && y <= bottom;
            if (x >= left - tolerance && x <= right + tolerance && y >= top - tolerance && y <= bottom + tolerance) {
                double area = (double) (right - left) * (bottom - top);
                double score = exact ? area : 1e15 + area;
                if (score < best) { result = line; best = score; }
            }
        }
        return result;
    }
}
