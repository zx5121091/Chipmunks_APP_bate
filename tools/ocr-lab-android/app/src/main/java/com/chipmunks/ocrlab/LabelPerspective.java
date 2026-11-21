package com.chipmunks.ocrlab;

/**
 * Pure Java label warp. Coordinates must already follow the image's EXIF orientation.
 * The quadrilateral is ordered top-left, top-right, bottom-right, bottom-left.
 * A small safety margin preserves text close to the detected label boundary.
 */
public final class LabelPerspective {
    private static final double PADDING = 0.02;
    private static final long MAX_SOURCE_PIXELS = 16L * 1024 * 1024;
    private static final long MAX_OUTPUT_PIXELS = 8L * 1024 * 1024;
    private static final int MAX_DIMENSION = 16384;
    private static final int MAX_EDGE = 4096;
    private static final int MAX_SHARPEN_CHANGE = 12;

    private LabelPerspective() {}

    public static final class Result {
        public final int[] pixels;
        public final int width;
        public final int height;

        private Result(int[] pixels, int width, int height) {
            this.pixels = pixels;
            this.width = width;
            this.height = height;
        }
    }

    /**
     * Rectifies and mildly sharpens a label without changing {@code source} or {@code quad}.
     * The longest opposing edge determines the natural output size; a small label is not
     * enlarged to maxEdge. The cap includes the safety margin. Out-of-image pixels and
     * transparent source pixels are composited on white, never on black.
     *
     * @throws IllegalArgumentException for invalid image data or an unsafe quadrilateral
     */
    public static Result rectify(int[] source, int width, int height,
                                 double[] quad, int maxEdge) {
        validate(source, width, height, quad, maxEdge);
        double[] transform = squareToQuad(quad);
        double naturalWidth = Math.max(distance(quad, 0, 2), distance(quad, 6, 4)) + 1;
        double naturalHeight = Math.max(distance(quad, 0, 6), distance(quad, 2, 4)) + 1;
        double paddedWidth = naturalWidth * (1 + 2 * PADDING);
        double paddedHeight = naturalHeight * (1 + 2 * PADDING);
        double scale = Math.min(1, maxEdge / Math.max(paddedWidth, paddedHeight));
        scale = Math.min(scale, Math.sqrt(MAX_OUTPUT_PIXELS / (paddedWidth * paddedHeight)));
        int outputWidth = Math.max(2, Math.min(maxEdge, (int) Math.floor(paddedWidth * scale)));
        int outputHeight = Math.max(2, Math.min(maxEdge, (int) Math.floor(paddedHeight * scale)));
        long outputCount = (long) outputWidth * outputHeight;
        if (outputCount > MAX_OUTPUT_PIXELS) {
            throw new IllegalArgumentException("Label output exceeds the pixel limit");
        }
        int[] pixels = new int[(int) outputCount];
        // At just 2-4 pixels an outside margin could consume every sample. Preserve
        // the label itself in that degenerate thumbnail case instead.
        double paddingX = outputWidth < 5 ? 0 : PADDING;
        double paddingY = outputHeight < 5 ? 0 : PADDING;
        double stepX = (1 + 2 * paddingX) / (outputWidth - 1);
        double stepY = (1 + 2 * paddingY) / (outputHeight - 1);
        for (int y = 0; y < outputHeight; y++) {
            double v = -paddingY + y * stepY;
            for (int x = 0; x < outputWidth; x++) {
                double u = -paddingX + x * stepX;
                double denominator = transform[6] * u + transform[7] * v + 1;
                double sourceX = (transform[0] * u + transform[1] * v + transform[2]) / denominator;
                double sourceY = (transform[3] * u + transform[4] * v + transform[5]) / denominator;
                pixels[y * outputWidth + x] = bilinear(source, width, height, sourceX, sourceY);
            }
        }
        sharpenInPlace(pixels, outputWidth, outputHeight);
        return new Result(pixels, outputWidth, outputHeight);
    }

    private static void validate(int[] source, int width, int height,
                                 double[] quad, int maxEdge) {
        long count = (long) width * height;
        if (source == null || width < 2 || height < 2 || width > MAX_DIMENSION
                || height > MAX_DIMENSION || count > MAX_SOURCE_PIXELS || count != source.length) {
            throw new IllegalArgumentException("Invalid source image dimensions");
        }
        if (maxEdge < 2 || maxEdge > MAX_EDGE) {
            throw new IllegalArgumentException("Invalid maximum label edge");
        }
        if (quad == null || quad.length != 8) {
            throw new IllegalArgumentException("A label requires exactly four corners");
        }
        for (int i = 0; i < 8; i += 2) {
            if (!finite(quad[i]) || !finite(quad[i + 1]) || quad[i] < 0 || quad[i] > width - 1
                    || quad[i + 1] < 0 || quad[i + 1] > height - 1) {
                throw new IllegalArgumentException("Label corner is outside the source image");
            }
        }
        double twiceArea = 0;
        for (int corner = 0; corner < 4; corner++) {
            int i = corner * 2;
            int j = (corner + 1) % 4 * 2;
            int k = (corner + 2) % 4 * 2;
            double ax = quad[j] - quad[i], ay = quad[j + 1] - quad[i + 1];
            double bx = quad[k] - quad[j], by = quad[k + 1] - quad[j + 1];
            double cross = ax * by - ay * bx;
            double edgeA = Math.hypot(ax, ay), edgeB = Math.hypot(bx, by);
            // Positive turns also reject a reversed, concave or crossing corner sequence.
            if (edgeA < 1 || edgeB < 1 || cross <= edgeA * edgeB * 0.0001) {
                throw new IllegalArgumentException("Label corners do not form a convex quadrilateral");
            }
            twiceArea += quad[i] * quad[j + 1] - quad[j] * quad[i + 1];
        }
        if (twiceArea < 2) {
            throw new IllegalArgumentException("Label quadrilateral is too small");
        }
    }

    /** Maps the unit output rectangle to the source quadrilateral (inverse image warp). */
    private static double[] squareToQuad(double[] q) {
        double dx1 = q[2] - q[4], dx2 = q[6] - q[4];
        double dy1 = q[3] - q[5], dy2 = q[7] - q[5];
        double dx3 = q[0] - q[2] + q[4] - q[6];
        double dy3 = q[1] - q[3] + q[5] - q[7];
        double g = 0, h = 0;
        if (Math.abs(dx3) + Math.abs(dy3) > 1e-10) {
            double denominator = dx1 * dy2 - dx2 * dy1;
            if (Math.abs(denominator) < 1e-10) {
                throw new IllegalArgumentException("Label perspective cannot be solved");
            }
            g = (dx3 * dy2 - dx2 * dy3) / denominator;
            h = (dx1 * dy3 - dx3 * dy1) / denominator;
        }
        double[] result = {
                q[2] - q[0] + g * q[2], q[6] - q[0] + h * q[6], q[0],
                q[3] - q[1] + g * q[3], q[7] - q[1] + h * q[7], q[1], g, h
        };
        for (double coefficient : result) {
            if (!finite(coefficient)) throw new IllegalArgumentException("Invalid label perspective");
        }
        // A vanishing line inside the padded rectangle would produce unbounded samples.
        for (double u : new double[] {-PADDING, 1 + PADDING}) {
            for (double v : new double[] {-PADDING, 1 + PADDING}) {
                if (g * u + h * v + 1 < 1e-6) {
                    throw new IllegalArgumentException("Label perspective is too extreme");
                }
            }
        }
        return result;
    }

    private static int bilinear(int[] source, int width, int height, double x, double y) {
        if (!finite(x) || !finite(y) || x < -1e-7 || y < -1e-7
                || x > width - 1 + 1e-7 || y > height - 1 + 1e-7) return 0xFFFFFFFF;
        x = Math.max(0, Math.min(width - 1, x));
        y = Math.max(0, Math.min(height - 1, y));
        int x0 = (int) x, y0 = (int) y;
        int x1 = Math.min(width - 1, x0 + 1), y1 = Math.min(height - 1, y0 + 1);
        double fx = x - x0, fy = y - y0;
        double w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy);
        double w01 = (1 - fx) * fy, w11 = fx * fy;
        int c00 = onWhite(source[y0 * width + x0]), c10 = onWhite(source[y0 * width + x1]);
        int c01 = onWhite(source[y1 * width + x0]), c11 = onWhite(source[y1 * width + x1]);
        int r = interpolate(c00 >>> 16 & 255, c10 >>> 16 & 255, c01 >>> 16 & 255,
                c11 >>> 16 & 255, w00, w10, w01, w11);
        int g = interpolate(c00 >>> 8 & 255, c10 >>> 8 & 255, c01 >>> 8 & 255,
                c11 >>> 8 & 255, w00, w10, w01, w11);
        int b = interpolate(c00 & 255, c10 & 255, c01 & 255, c11 & 255,
                w00, w10, w01, w11);
        return 0xFF000000 | r << 16 | g << 8 | b;
    }

    private static int interpolate(int a, int b, int c, int d,
                                   double wa, double wb, double wc, double wd) {
        return clamp((int) Math.round(a * wa + b * wb + c * wc + d * wd));
    }

    private static int onWhite(int color) {
        int alpha = color >>> 24;
        if (alpha == 255) return color;
        if (alpha == 0) return 0xFFFFFFFF;
        int white = 255 * (255 - alpha) + 127;
        int r = ((color >>> 16 & 255) * alpha + white) / 255;
        int g = ((color >>> 8 & 255) * alpha + white) / 255;
        int b = ((color & 255) * alpha + white) / 255;
        return 0xFF000000 | r << 16 | g << 8 | b;
    }

    static void sharpenInPlace(int[] pixels, int width, int height) {
        if (width < 3 || height < 3) return;
        // Three original rows keep this pass bounded to O(width) extra memory.
        int[] previous = new int[width], current = new int[width], next = new int[width];
        System.arraycopy(pixels, 0, previous, 0, width);
        System.arraycopy(pixels, width, current, 0, width);
        System.arraycopy(pixels, width * 2, next, 0, width);
        for (int y = 1; y < height - 1; y++) {
            for (int x = 1; x < width - 1; x++) {
                int color = 0xFF000000;
                for (int shift = 0; shift <= 16; shift += 8) {
                    int center = current[x] >>> shift & 255;
                    int laplacian = 4 * center - (previous[x] >>> shift & 255)
                            - (next[x] >>> shift & 255) - (current[x - 1] >>> shift & 255)
                            - (current[x + 1] >>> shift & 255);
                    int adjustment = Math.max(-MAX_SHARPEN_CHANGE,
                            Math.min(MAX_SHARPEN_CHANGE, Math.round(laplacian / 16f)));
                    color |= clamp(center + adjustment) << shift;
                }
                pixels[y * width + x] = color;
            }
            int[] reusable = previous;
            previous = current;
            current = next;
            next = reusable;
            if (y + 2 < height) System.arraycopy(pixels, (y + 2) * width, next, 0, width);
        }
    }

    private static double distance(double[] q, int a, int b) {
        return Math.hypot(q[a] - q[b], q[a + 1] - q[b + 1]);
    }

    private static int clamp(int value) { return Math.max(0, Math.min(255, value)); }
    private static boolean finite(double value) {
        return !Double.isNaN(value) && !Double.isInfinite(value);
    }
}
