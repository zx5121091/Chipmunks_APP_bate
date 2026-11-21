package com.chipmunks.ocrlab;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * Conservative, bounded-cost paper-label outline detection. No pixels are cropped when
 * an isolated, nearly rectangular light paper region cannot be established. This is
 * geometry/colour detection, not semantic recognition of every possible label material.
 */
final class LabelRegionDetector {
    private static final int MAX_EDGE = 512;
    private static final int BASE_PAPER_THRESHOLD = 100;
    private static final int[] THRESHOLDS = {-80, BASE_PAPER_THRESHOLD, 130, 155, 180, 205, 230};
    private static final int[] DARK_BAND_THRESHOLDS = {80, 56, 32, 16};
    private static final int DARK_INK_THRESHOLD = 32;
    private static final int MIN_BAND_EDGE_CONTRAST = 12;

    static final class Detection {
        /** TL, TR, BR, BL in original image pixel coordinates. */
        final double[] corners;
        /** Geometrical coverage of the source, not a recognition confidence. */
        final double areaFraction;

        Detection(double[] corners, double areaFraction) {
            this.corners = corners;
            this.areaFraction = areaFraction;
        }
    }

    private static final class Candidate {
        final double[] corners;
        final double area;
        final double quality;

        Candidate(double[] corners, double area, double quality) {
            this.corners = corners;
            this.area = area;
            this.quality = quality;
        }
    }

    private static final class ContinuationRegion {
        final double[] outline;
        final int pixels, threshold;

        ContinuationRegion(double[] outline, int pixels, int threshold) {
            this.outline = outline;
            this.pixels = pixels;
            this.threshold = threshold;
        }
    }

    private LabelRegionDetector() { }

    static Detection detect(int[] argb, int width, int height) {
        return detect(argb, width, height, false);
    }

    /** The line selects the target, while the whole frame supplies its outline. */
    static Detection detectOnLine(int[] argb, int width, int height) {
        return detect(argb, width, height, true);
    }

    private static Detection detect(int[] argb, int width, int height, boolean onLine) {
        if (argb == null || width < 40 || height < 30
                || (long) width * height != argb.length) return null;
        double scale = Math.min(1.0, MAX_EDGE / (double) Math.max(width, height));
        int w = Math.max(2, (int) Math.round(width * scale));
        int h = Math.max(2, (int) Math.round(height * scale));
        int n = w * h;
        byte[] light = new byte[n];
        boolean[] paperColour = new boolean[n];
        for (int y = 0; y < h; y++) {
            int sy = Math.min(height - 1, (int) ((y + 0.5) * height / h));
            for (int x = 0; x < w; x++) {
                int sx = Math.min(width - 1, (int) ((x + 0.5) * width / w));
                int p = argb[sy * width + sx];
                int a = p >>> 24;
                int r = ((p >>> 16 & 255) * a + 255 * (255 - a)) / 255;
                int g = ((p >>> 8 & 255) * a + 255 * (255 - a)) / 255;
                int b = ((p & 255) * a + 255 * (255 - a)) / 255;
                int spread = Math.max(r, Math.max(g, b)) - Math.min(r, Math.min(g, b));
                light[y * w + x] = (byte) ((77 * r + 150 * g + 29 * b) >> 8);
                // Neutral/warm paper and blue-shadowed white paper; saturated packaging
                // and the common brown carton behind a label are intentionally excluded.
                paperColour[y * w + x] = spread <= 34
                        || (spread <= 95 && b >= r - 10 && b >= g - 15);
            }
        }
        ComponentScan scan = new ComponentScan(light, paperColour, w, h);
        List<Candidate> candidates = new ArrayList<>();
        List<ContinuationRegion> continuationRegions = new ArrayList<>();
        for (int threshold : THRESHOLDS) scan.collect(threshold, candidates, continuationRegions);
        // A very dark heading can share the broad <=80 mask with the dark desk.
        // Look for it separately only when the tighter mask can actually differ.
        boolean hasSeparateDarkShades = scan.hasSeparateDarkShades();
        if (hasSeparateDarkShades) scan.collect(-DARK_INK_THRESHOLD, candidates, continuationRegions);
        if (candidates.isEmpty()) return null;
        double minimumArea = n * 0.045;
        Candidate best = null, largest = null;
        for (Candidate candidate : candidates) {
            if (isBetter(candidate, largest)) largest = candidate;
            if (candidate.area >= minimumArea && isBetter(candidate, best)
                    && (!onLine || ScanLine.crosses(candidate.corners, w, h))) best = candidate;
        }
        if (best == null || !isUnambiguous(best, candidates, continuationRegions, onLine, w, h, minimumArea)) {
            // When the line lies on the ink itself, neither bright fragment need cross it.
            Candidate primary = best != null ? best : largest;
            if (primary == null || (!onLine && best == null)) return null;
            best = recoverPrintedBand(scan, primary, candidates, continuationRegions, hasSeparateDarkShades,
                    onLine, minimumArea);
            if (best == null || best.area < minimumArea) return null;
        }
        double[] original = new double[8];
        for (int i = 0; i < 4; i++) {
            original[i * 2] = Math.min(width - 1, (best.corners[i * 2] + 0.5) * width / w - 0.5);
            original[i * 2 + 1] = Math.min(height - 1, (best.corners[i * 2 + 1] + 0.5) * height / h - 0.5);
        }
        return new Detection(original, best.area / n);
    }

    private static boolean isUnambiguous(Candidate best, List<Candidate> candidates,
                                         List<ContinuationRegion> continuationRegions,
                                         boolean onLine, int w, int h, double minimumArea) {
        for (Candidate candidate : candidates) {
            // Several threshold passes of the same sheet are expected. Two separated,
            // similarly sized sheets are ambiguous; never silently choose one of them.
            if (candidate != best && (onLine
                    ? candidate.area >= minimumArea && ScanLine.crosses(candidate.corners, w, h)
                            && paperOverlap(candidate.corners, best.corners) < 0.45
                    : candidate.area >= best.area * 0.45
                            && boundsOverlap(candidate.corners, best.corners) < 0.45)) return false;
            // A full-width dark heading/barcode can split one sheet into disconnected
            // white bands. A smaller neighbouring aligned band is evidence that this
            // outline would crop off part of the label, rather than a second label.
            if (candidate != best && candidate.area >= best.area * 0.08
                    && nearbyContinuation(candidate.corners, best.corners)) return false;
        }
        // Include both narrow white parts and a solid dark heading with no upper
        // white margin. A dark desk touching frame and tiny barcode strokes have
        // already been excluded by the component border, size and pixel-count gates.
        for (ContinuationRegion band : continuationRegions) {
            if (band.pixels >= best.area * 0.08
                    && nearbyContinuation(band.outline, best.corners)) return false;
        }
        return true;
    }

    private static Candidate recoverPrintedBand(ComponentScan scan, Candidate primary, List<Candidate> candidates,
                                                List<ContinuationRegion> continuationRegions, boolean hasSeparateDarkShades,
                                                boolean onLine, double minimumArea) {
        // A nearby, similarly aligned second paper region is required. A single light
        // region with a dark or invisible outer heading has no reliable recovery path.
        Candidate partner = null;
        for (Candidate candidate : candidates) {
            if (candidate.area < primary.area * 0.16 || paperOverlap(candidate.corners, primary.corners) >= 0.15
                    || !nearbyContinuation(candidate.corners, primary.corners)) continue;
            if (partner != null && paperOverlap(candidate.corners, partner.corners) < 0.65) return null;
            if (isBetter(candidate, partner)) partner = candidate;
        }
        double[] partnerOutline;
        double partnerArea;
        if (partner != null) {
            partnerOutline = partner.corners;
            partnerArea = partner.area;
        } else {
            // In the low resolution camera frame, a narrow white portion may not fit
            // four sides by itself. Use its footprint as evidence, but still require
            // a fitted quad and all four independently visible edges around both parts.
            if (!onLine) return null;
            ContinuationRegion fragment = null;
            for (ContinuationRegion region : continuationRegions) {
                if (region.threshold != BASE_PAPER_THRESHOLD || region.pixels < primary.area * 0.16
                        || !nearbyContinuation(region.outline, primary.corners)) continue;
                if (fragment != null) return null;
                fragment = region;
            }
            if (fragment == null) return null;
            partnerOutline = fragment.outline;
            partnerArea = fragment.pixels;
        }

        // A less strict brightness threshold can reconnect the actual paper pixels when
        // the dark separator is still distinct from the tabletop. It must produce one
        // independently supported contour around both original light components.
        double lightArea = primary.area + partnerArea;
        List<Candidate> joined = new ArrayList<>();
        // When the ink is darker than the desk, one extra pass can isolate
        // dark ink and light paper together while excluding the mid-dark desk.
        int passes = DARK_BAND_THRESHOLDS.length + (hasSeparateDarkShades ? 1 : 0);
        for (int pass = 0; pass < passes; pass++) {
            joined.clear();
            if (pass < DARK_BAND_THRESHOLDS.length) {
                scan.collect(DARK_BAND_THRESHOLDS[pass], joined, null);
            } else {
                scan.collect(BASE_PAPER_THRESHOLD, DARK_INK_THRESHOLD, joined, null);
            }
            for (Candidate candidate : joined) {
                if (candidate.area < lightArea * 0.95 || candidate.area > lightArea * 1.25
                        || !contains(candidate.corners, primary.corners) || !contains(candidate.corners, partnerOutline)
                        || (onLine && !ScanLine.crosses(candidate.corners, scan.w, scan.h))
                        || !isUnambiguous(candidate, candidates, continuationRegions, onLine, scan.w, scan.h, minimumArea)
                        || !hasContinuousVisibleOutline(candidate.corners, scan)) continue;
                return candidate;
            }
        }
        return null;
    }

    private static boolean contains(double[] outer, double[] inner) {
        for (int i = 0; i < 8; i += 2) {
            int j = (i + 2) % 8;
            double dx = outer[j] - outer[i], dy = outer[j + 1] - outer[i + 1];
            double tolerance = -2 * Math.hypot(dx, dy);
            for (int k = 0; k < inner.length; k += 2) {
                if (dx * (inner[k + 1] - outer[i + 1]) - dy * (inner[k] - outer[i]) < tolerance) return false;
            }
        }
        return true;
    }

    private static boolean hasContinuousVisibleOutline(double[] corners, ComponentScan scan) {
        for (int i = 0; i < 8; i += 2) {
            int j = (i + 2) % 8;
            double dx = corners[j] - corners[i], dy = corners[j + 1] - corners[i + 1];
            double length = Math.hypot(dx, dy);
            double nx = -dy / length * 2, ny = dx / length * 2;
            // Sample along the whole side, including where the dark print meets it.
            // Trim corners only, since an ink-coloured desk cannot supply a side edge.
            int steps = Math.max(1, (int) Math.ceil((length - 8) / 2));
            for (int step = 0; step <= steps; step++) {
                double t = (4 + (length - 8) * step / steps) / length;
                double x = corners[i] + dx * t, y = corners[i + 1] + dy * t;
                // Recover bands against a neutral desk. Keep the conservative
                // fallback on coloured packaging, where the colour mask can join
                // separate regions without isolating a dark separator by brightness.
                if (!scan.isNeutral(x - nx, y - ny)) return false;
                int contrast = scan.brightness(x + nx, y + ny) - scan.brightness(x - nx, y - ny);
                if (Math.abs(contrast) < MIN_BAND_EDGE_CONTRAST) return false;
            }
        }
        return true;
    }

    private static final class ComponentScan {
        final byte[] light, mask;
        final boolean[] paperColour;
        final int w, h, n, minPixels;
        final int[] queue, rowMin, rowMax;

        ComponentScan(byte[] light, boolean[] paperColour, int w, int h) {
            this.light = light; this.paperColour = paperColour;
            this.w = w; this.h = h; n = w * h; minPixels = Math.max(100, n / 100);
            mask = new byte[n]; queue = new int[n]; rowMin = new int[h]; rowMax = new int[h];
        }

        private int indexAt(double x, double y) {
            int col = Math.max(0, Math.min(w - 1, (int) Math.round(x)));
            int row = Math.max(0, Math.min(h - 1, (int) Math.round(y)));
            return row * w + col;
        }

        int brightness(double x, double y) { return light[indexAt(x, y)] & 255; }

        boolean isNeutral(double x, double y) { return paperColour[indexAt(x, y)]; }

        boolean hasSeparateDarkShades() {
            int ink = 0, otherDark = 0;
            for (int i = 0; i < n; i++) {
                if (!paperColour[i]) continue;
                int brightness = light[i] & 255;
                if (brightness <= DARK_INK_THRESHOLD) ink++;
                else if (brightness <= 80) otherDark++;
                if (ink >= minPixels && otherDark >= minPixels) return true;
            }
            return false;
        }

        void collect(int threshold, List<Candidate> candidates, List<ContinuationRegion> continuationRegions) {
            collect(threshold, -1, candidates, continuationRegions);
        }

        void collect(int threshold, int inkThreshold, List<Candidate> candidates,
                     List<ContinuationRegion> continuationRegions) {
            for (int i = 0; i < n; i++) {
                int luminance = light[i] & 255;
                mask[i] = (byte) (paperColour[i] && (threshold < 0
                        ? luminance <= -threshold : luminance >= threshold || luminance <= inkThreshold) ? 1 : 0);
            }
            for (int seed = 0; seed < n; seed++) {
                if (mask[seed] == 0) continue;
                int tail = 1;
                queue[0] = seed;
                mask[seed] = 0;
                int minX = w, maxX = 0, minY = h, maxY = 0;
                for (int head = 0; head < tail; head++) {
                    int p = queue[head], x = p % w, y = p / w;
                    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
                    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
                    if (x > 0 && mask[p - 1] != 0) {
                        mask[p - 1] = 0; queue[tail++] = p - 1;
                    }
                    if (x + 1 < w && mask[p + 1] != 0) {
                        mask[p + 1] = 0; queue[tail++] = p + 1;
                    }
                    if (y > 0 && mask[p - w] != 0) {
                        mask[p - w] = 0; queue[tail++] = p - w;
                    }
                    if (y + 1 < h && mask[p + w] != 0) {
                        mask[p + w] = 0; queue[tail++] = p + w;
                    }
                }
                if (tail < minPixels || minX <= 1 || minY <= 1
                        || maxX >= w - 2 || maxY >= h - 2
                        || maxX - minX < 22 || maxY - minY < 18) continue;
                Arrays.fill(rowMin, minY, maxY + 1, w);
                Arrays.fill(rowMax, minY, maxY + 1, -1);
                for (int i = 0; i < tail; i++) {
                    int x = queue[i] % w, y = queue[i] / w;
                    rowMin[y] = Math.min(rowMin[y], x);
                    rowMax[y] = Math.max(rowMax[y], x);
                }
                // Preserve the actual component extent as a rejection hint even if
                // this narrow band cannot itself support four reliable fitted sides.
                // It must never become a crop candidate through this looser path.
                if (continuationRegions != null) {
                    continuationRegions.add(new ContinuationRegion(componentOutline(rowMin, rowMax, minY, maxY), tail, threshold));
                }
                if (threshold < 0) continue;
                Candidate candidate = fit(rowMin, rowMax, minY, maxY, tail, w, h);
                if (candidate != null) candidates.add(candidate);
            }
        }
    }

    private static boolean isBetter(Candidate candidate, Candidate current) {
        return current == null || candidate.area * candidate.quality > current.area * current.quality;
    }

    private static double[] componentOutline(int[] rowMin, int[] rowMax, int minY, int maxY) {
        int rows = 0;
        for (int y = minY; y <= maxY; y++) if (rowMax[y] >= 0) rows++;
        double[] result = new double[rows * 4];
        int at = 0;
        for (int y = minY; y <= maxY; y++) {
            if (rowMax[y] < 0) continue;
            result[at++] = rowMin[y]; result[at++] = y;
            result[at++] = rowMax[y]; result[at++] = y;
        }
        return result;
    }

    private static Candidate fit(int[] rowMin, int[] rowMax, int minY, int maxY,
                                 int count, int w, int h) {
        long[] points = new long[(maxY - minY + 1) * 2];
        int size = 0;
        for (int y = minY; y <= maxY; y++) {
            if (rowMax[y] < 0) continue;
            points[size++] = ((long) rowMin[y] << 32) | y;
            if (rowMin[y] != rowMax[y]) points[size++] = ((long) rowMax[y] << 32) | y;
        }
        Arrays.sort(points, 0, size);
        long[] hull = new long[size * 2];
        int k = 0;
        for (int i = 0; i < size; i++) {
            while (k >= 2 && cross(hull[k - 2], hull[k - 1], points[i]) <= 0) k--;
            hull[k++] = points[i];
        }
        int lower = k + 1;
        for (int i = size - 2; i >= 0; i--) {
            while (k >= lower && cross(hull[k - 2], hull[k - 1], points[i]) <= 0) k--;
            hull[k++] = points[i];
        }
        k--;
        if (k < 4) return null;
        double[] hullPoints = new double[k * 2];
        for (int i = 0; i < k; i++) {
            hullPoints[i * 2] = hull[i] >>> 32;
            hullPoints[i * 2 + 1] = (int) hull[i];
        }
        double hullArea = area(hullPoints);
        if (hullArea < w * h * 0.008 || hullArea > w * h * 0.92
                || count / hullArea < 0.32) return null;
        // Remove the least significant convex corner until four remain. Rectangular
        // rounded corners lose little area; a circle/ellipse loses about a third.
        List<Long> vertices = new ArrayList<>(k);
        for (int i = 0; i < k; i++) vertices.add(hull[i]);
        while (vertices.size() > 4) {
            int remove = 0;
            long smallest = Long.MAX_VALUE;
            int length = vertices.size();
            for (int i = 0; i < length; i++) {
                long loss = Math.abs(cross(vertices.get((i + length - 1) % length),
                        vertices.get(i), vertices.get((i + 1) % length)));
                if (loss < smallest) { smallest = loss; remove = i; }
            }
            vertices.remove(remove);
        }
        int start = 0;
        long minSum = Long.MAX_VALUE;
        for (int i = 0; i < 4; i++) {
            long p = vertices.get(i);
            long sum = (p >>> 32) + (int) p;
            if (sum < minSum) { minSum = sum; start = i; }
        }
        double[] quad = new double[8];
        for (int i = 0; i < 4; i++) {
            long p = vertices.get((start + i) % 4);
            quad[i * 2] = p >>> 32;
            quad[i * 2 + 1] = (int) p;
        }
        double quadArea = area(quad), rectangularity = quadArea / hullArea;
        if (rectangularity < 0.85 || !plausibleQuad(quad)) return null;
        // Hull reduction leaves rounded corner points slightly inside the sheet.
        // Fit its four straight sides and intersect them, so the crop does not cut
        // through the first character printed close to a rounded paper edge.
        double[] refined = fitStraightSides(quad, hullPoints);
        if (refined == null || !plausibleQuad(refined)) return null;
        double refinedArea = area(refined);
        if (refinedArea < hullArea * 0.98 || refinedArea > hullArea * 1.10) return null;
        for (int i = 0; i < 4; i++) {
            if (refined[i * 2] <= 1 || refined[i * 2 + 1] <= 1
                    || refined[i * 2] >= w - 2 || refined[i * 2 + 1] >= h - 2) return null;
        }
        return new Candidate(refined, refinedArea, rectangularity);
    }

    private static double[] fitStraightSides(double[] quad, double[] hull) {
        double[][] lines = new double[4][3];
        for (int side = 0; side < 4; side++) {
            int next = (side + 1) % 4;
            double sx = quad[side * 2], sy = quad[side * 2 + 1];
            double dx = quad[next * 2] - sx, dy = quad[next * 2 + 1] - sy;
            double length = Math.hypot(dx, dy), longest = 0;
            double rx = 0, ry = 0, nx = 0, ny = 0;
            // The longest aligned hull segment gives the actual straight paper side,
            // while the simplified quad may join two rounded points inside that side.
            for (int i = 0; i < hull.length; i += 2) {
                int j = (i + 2) % hull.length;
                double ex = hull[j] - hull[i], ey = hull[j + 1] - hull[i + 1];
                double edgeLength = Math.hypot(ex, ey);
                double alignment = (ex * dx + ey * dy) / (edgeLength * length);
                double distance = Math.abs(((hull[i] + hull[j]) / 2 - sx) * (-dy / length)
                        + ((hull[i + 1] + hull[j + 1]) / 2 - sy) * (dx / length));
                if (alignment < 0.97 || distance > Math.max(6, length * 0.12)
                        || edgeLength <= longest) continue;
                longest = edgeLength; rx = hull[i]; ry = hull[i + 1];
                nx = -ey / edgeLength; ny = ex / edgeLength;
            }
            if (longest < length * 0.12) return null;
            int count = 0;
            double sumX = 0, sumY = 0, minAlong = Double.MAX_VALUE, maxAlong = -Double.MAX_VALUE;
            for (int i = 0; i < hull.length; i += 2) {
                double distance = Math.abs((hull[i] - rx) * nx + (hull[i + 1] - ry) * ny);
                if (distance > 1.5) continue;
                count++; sumX += hull[i]; sumY += hull[i + 1];
                double along = ((hull[i] - sx) * dx + (hull[i + 1] - sy) * dy) / length;
                minAlong = Math.min(minAlong, along); maxAlong = Math.max(maxAlong, along);
            }
            if (count < 2 || maxAlong - minAlong < length * 0.55) return null;
            double mx = sumX / count, my = sumY / count, xx = 0, xy = 0, yy = 0;
            for (int i = 0; i < hull.length; i += 2) {
                if (Math.abs((hull[i] - rx) * nx + (hull[i + 1] - ry) * ny) > 1.5) continue;
                double x = hull[i] - mx, y = hull[i + 1] - my;
                xx += x * x; xy += x * y; yy += y * y;
            }
            double angle = 0.5 * Math.atan2(2 * xy, xx - yy);
            double fitNx = -Math.sin(angle), fitNy = Math.cos(angle);
            lines[side][0] = fitNx; lines[side][1] = fitNy;
            lines[side][2] = fitNx * mx + fitNy * my;
        }
        double[] result = new double[8];
        for (int i = 0; i < 4; i++) {
            double[] a = lines[(i + 3) % 4], b = lines[i];
            double determinant = a[0] * b[1] - a[1] * b[0];
            if (Math.abs(determinant) < 0.2) return null;
            result[i * 2] = (a[2] * b[1] - a[1] * b[2]) / determinant;
            result[i * 2 + 1] = (a[0] * b[2] - a[2] * b[0]) / determinant;
        }
        return result;
    }

    private static boolean plausibleQuad(double[] q) {
        double shortest = Double.MAX_VALUE, longest = 0;
        for (int i = 0; i < 4; i++) {
            int prev = (i + 3) % 4, next = (i + 1) % 4;
            double ax = q[prev * 2] - q[i * 2], ay = q[prev * 2 + 1] - q[i * 2 + 1];
            double bx = q[next * 2] - q[i * 2], by = q[next * 2 + 1] - q[i * 2 + 1];
            double al = Math.hypot(ax, ay), bl = Math.hypot(bx, by);
            shortest = Math.min(shortest, bl); longest = Math.max(longest, bl);
            // Allow perspective but reject very acute slivers and triangle-like hulls.
            double cosine = (ax * bx + ay * by) / (al * bl);
            if (cosine < -0.65 || cosine > 0.65) return false;
        }
        return shortest >= 18 && longest / shortest <= 12;
    }

    private static long cross(long a, long b, long c) {
        long ax = a >>> 32, ay = (int) a, bx = b >>> 32, by = (int) b;
        return (bx - ax) * ((int) c - ay) - (by - ay) * ((c >>> 32) - ax);
    }

    private static double area(double[] p) {
        double sum = 0;
        for (int i = 0, n = p.length / 2; i < n; i++) {
            int j = (i + 1) % n;
            sum += p[i * 2] * p[j * 2 + 1] - p[j * 2] * p[i * 2 + 1];
        }
        return Math.abs(sum) / 2;
    }

    private static double boundsOverlap(double[] a, double[] b) {
        return overlapFraction(bounds(a), bounds(b));
    }

    private static double paperOverlap(double[] a, double[] b) {
        // Axis-aligned bounding boxes of tilted adjacent bands often overlap.
        double dx = (b[2] - b[0]) + (b[4] - b[6]);
        double dy = (b[3] - b[1]) + (b[5] - b[7]);
        double length = Math.hypot(dx, dy);
        double ux = dx / length, uy = dy / length;
        return overlapFraction(projectedBounds(a, ux, uy), projectedBounds(b, ux, uy));
    }

    private static double overlapFraction(double[] ar, double[] br) {
        double intersection = Math.max(0, Math.min(ar[2], br[2]) - Math.max(ar[0], br[0]))
                * Math.max(0, Math.min(ar[3], br[3]) - Math.max(ar[1], br[1]));
        return intersection / Math.min((ar[2] - ar[0]) * (ar[3] - ar[1]),
                (br[2] - br[0]) * (br[3] - br[1]));
    }

    private static boolean nearbyContinuation(double[] a, double[] b) {
        // Compare in the selected paper's own orientation. Image-axis bounding boxes
        // of two separate horizontal bands overlap after even a small sheet rotation,
        // so an image-axis gap check would incorrectly accept the lower band as paper.
        double dx = (b[2] - b[0]) + (b[4] - b[6]);
        double dy = (b[3] - b[1]) + (b[5] - b[7]);
        double length = Math.hypot(dx, dy);
        double ux = dx / length, uy = dy / length;
        double[] ar = projectedBounds(a, ux, uy), br = projectedBounds(b, ux, uy);
        double aw = ar[2] - ar[0], ah = ar[3] - ar[1];
        double bw = br[2] - br[0], bh = br[3] - br[1];
        double overlapX = Math.min(ar[2], br[2]) - Math.max(ar[0], br[0]);
        double overlapY = Math.min(ar[3], br[3]) - Math.max(ar[1], br[1]);
        double gapX = Math.max(ar[0], br[0]) - Math.min(ar[2], br[2]);
        double gapY = Math.max(ar[1], br[1]) - Math.min(ar[3], br[3]);
        return (Math.min(aw, bw) / Math.max(aw, bw) >= 0.75
                && overlapX >= Math.min(aw, bw) * 0.85 && gapY >= -2 && gapY <= bh * 0.35)
                || (Math.min(ah, bh) / Math.max(ah, bh) >= 0.75
                && overlapY >= Math.min(ah, bh) * 0.85 && gapX >= -2 && gapX <= bw * 0.35);
    }

    private static double[] projectedBounds(double[] p, double ux, double uy) {
        double[] result = {Double.MAX_VALUE, Double.MAX_VALUE,
                -Double.MAX_VALUE, -Double.MAX_VALUE};
        for (int i = 0; i < p.length / 2; i++) {
            double x = p[i * 2] * ux + p[i * 2 + 1] * uy;
            double y = -p[i * 2] * uy + p[i * 2 + 1] * ux;
            result[0] = Math.min(result[0], x); result[1] = Math.min(result[1], y);
            result[2] = Math.max(result[2], x); result[3] = Math.max(result[3], y);
        }
        return result;
    }

    private static double[] bounds(double[] p) {
        double[] result = {Double.MAX_VALUE, Double.MAX_VALUE, -1, -1};
        for (int i = 0; i < 4; i++) {
            result[0] = Math.min(result[0], p[i * 2]);
            result[1] = Math.min(result[1], p[i * 2 + 1]);
            result[2] = Math.max(result[2], p[i * 2]);
            result[3] = Math.max(result[3], p[i * 2 + 1]);
        }
        return result;
    }
}
