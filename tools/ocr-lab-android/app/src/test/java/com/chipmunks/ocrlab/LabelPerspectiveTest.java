package com.chipmunks.ocrlab;

import org.junit.Test;
import java.util.Arrays;
import static org.junit.Assert.*;

public final class LabelPerspectiveTest {
    @Test public void cropsBackgroundAndPreservesAllFourCornerColors() {
        int width = 300, height = 200;
        int[] source = filled(width, height, 0xFF804020);
        rectangle(source, width, 100, 60, 200, 140, 0xFFFFFFFF);
        rectangle(source, width, 100, 60, 113, 73, 0xFFFF0000);
        rectangle(source, width, 187, 60, 200, 73, 0xFF00FF00);
        rectangle(source, width, 187, 127, 200, 140, 0xFF0000FF);
        rectangle(source, width, 100, 127, 113, 140, 0xFFFFFF00);
        LabelPerspective.Result result = LabelPerspective.rectify(source, width, height,
                new double[] {100, 60, 200, 60, 200, 140, 100, 140}, 1600);
        assertTrue(result.width >= 101 && result.width <= 106);
        assertTrue(result.height >= 81 && result.height <= 85);
        assertEquals(0xFFFF0000, atUv(result, 0.06, 0.06));
        assertEquals(0xFF00FF00, atUv(result, 0.94, 0.06));
        assertEquals(0xFF0000FF, atUv(result, 0.94, 0.94));
        assertEquals(0xFFFFFF00, atUv(result, 0.06, 0.94));
        assertEquals(0xFFFFFFFF, atUv(result, 0.5, 0.5));
        int background = 0;
        for (int pixel : result.pixels) {
            if ((pixel & 0xFFFFFF) == 0x804020) background++;
        }
        assertTrue("Safety margin must not keep the surrounding scene", background < result.pixels.length / 8);
    }

    @Test public void correctsPerspectiveInsteadOfOnlyCroppingBoundingBox() {
        int width = 210, height = 160;
        int[] source = filled(width, height, 0xFF65321A);
        // Render a synthetic flat color grid projected into a trapezoid. Its known
        // inverse below is independent of the production homography implementation.
        for (int y = 20; y <= 140; y++) {
            double v = 3.0 * (y - 20) / (y + 220);
            for (int x = 0; x < width; x++) {
                double u = (x * (1 - v / 3) + 100.0 / 3 * v - 40) / 120;
                if (u >= 0 && u <= 1) {
                    source[y * width + x] = 0xFF000053 | (int) Math.round(u * 255) << 16
                            | (int) Math.round(v * 255) << 8;
                }
            }
        }
        LabelPerspective.Result result = LabelPerspective.rectify(source, width, height,
                new double[] {40, 20, 160, 20, 190, 140, 10, 140}, 1280);
        for (double u : new double[] {0.15, 0.35, 0.65, 0.85}) {
            for (double v : new double[] {0.15, 0.35, 0.65, 0.85}) {
                int color = atUv(result, u, v);
                assertEquals("Horizontal grid is straight", u * 255, color >>> 16 & 255, 3.5);
                assertEquals("Vertical grid is straight", v * 255, color >>> 8 & 255, 3.5);
                assertEquals(83, color & 255);
            }
        }
    }

    @Test public void safetyPaddingRetainsInkAtEverySourceEdge() {
        int width = 101, height = 81;
        int[] source = filled(width, height, 0xFFFFFFFF);
        for (int x = 0; x < width; x++) {
            source[x] = 0xFF000000;
            source[(height - 1) * width + x] = 0xFF000000;
        }
        for (int y = 0; y < height; y++) {
            source[y * width] = 0xFF000000;
            source[y * width + width - 1] = 0xFF000000;
        }
        LabelPerspective.Result result = LabelPerspective.rectify(source, width, height,
                fullQuad(width, height), 1600);
        assertTrue(darkestAround(result, 0, 0.5) < 160);
        assertTrue(darkestAround(result, 1, 0.5) < 160);
        assertTrue(darkestAround(result, 0.5, 0) < 160);
        assertTrue(darkestAround(result, 0.5, 1) < 160);
        assertEquals("Outside-source padding stays white", 0xFFFFFFFF, result.pixels[0]);
        assertEquals(0xFFFFFFFF, result.pixels[result.pixels.length - 1]);
    }

    @Test public void keepsColorsAndDoesNotSharpenFlatAreas() {
        int[] source = filled(81, 61, 0xFF3278B4);
        LabelPerspective.Result result = LabelPerspective.rectify(source, 81, 61, fullQuad(81, 61), 1280);
        for (double u : new double[] {0.2, 0.5, 0.8}) {
            for (double v : new double[] {0.2, 0.5, 0.8}) assertEquals(0xFF3278B4, atUv(result, u, v));
        }
        for (int pixel : result.pixels) assertEquals(255, pixel >>> 24);
    }

    @Test public void sharpensTextEdgesMildlyWithoutLargeHalos() {
        int width = 101, height = 81;
        int[] source = filled(width, height, 0xFF646464);
        rectangle(source, width, 50, 0, 100, 80, 0xFF969696);
        LabelPerspective.Result result = LabelPerspective.rectify(source, width, height,
                fullQuad(width, height), 1600);
        // With width=101 the horizontal warp is exactly an integer translation by two.
        int row = result.height / 2;
        int darkEdge = result.pixels[row * result.width + 51] & 255;
        int lightEdge = result.pixels[row * result.width + 52] & 255;
        assertTrue(darkEdge < 100 && darkEdge >= 88);
        assertTrue(lightEdge > 150 && lightEdge <= 162);
        assertEquals(100, result.pixels[row * result.width + 20] & 255);
        assertEquals(150, result.pixels[row * result.width + 80] & 255);
    }

    @Test public void transparentPixelsCompositeOnWhite() {
        for (int color : new int[] {0x00000000, 0x00FF0000}) {
            LabelPerspective.Result transparent = LabelPerspective.rectify(filled(40, 30, color),
                    40, 30, fullQuad(40, 30), 1280);
            for (int pixel : transparent.pixels) assertEquals(0xFFFFFFFF, pixel);
        }
        LabelPerspective.Result partial = LabelPerspective.rectify(filled(40, 30, 0x80FF0000),
                40, 30, fullQuad(40, 30), 1280);
        assertEquals(0xFFFF7F7F, atUv(partial, 0.5, 0.5));
    }

    @Test public void smallLabelsAreNotUpscaledToTheMaximum() {
        LabelPerspective.Result result = LabelPerspective.rectify(filled(100, 80, 0xFFFFFFFF),
                100, 80, new double[] {30, 20, 45, 20, 45, 29, 30, 29}, 1600);
        assertTrue(result.width >= 15 && result.width <= 18);
        assertTrue(result.height >= 9 && result.height <= 12);
    }

    @Test public void outputCapIncludesPaddingAndPreservesAspectRatio() {
        LabelPerspective.Result result = LabelPerspective.rectify(filled(1000, 750, 0xFFFFFFFF),
                1000, 750, fullQuad(1000, 750), 128);
        assertEquals(128, result.width);
        assertEquals(96, result.height);
        assertEquals(result.width * result.height, result.pixels.length);
    }

    @Test public void doesNotMutateOrAliasInputArrays() {
        int[] source = filled(30, 20, 0xFFC0D0E0);
        source[250] = 0xFF000000;
        int[] original = source.clone();
        double[] quad = fullQuad(30, 20), originalQuad = quad.clone();
        LabelPerspective.Result result = LabelPerspective.rectify(source, 30, 20, quad, 1280);
        assertArrayEquals(original, source);
        assertArrayEquals(originalQuad, quad, 0);
        result.pixels[0] = 0;
        assertArrayEquals(original, source);
    }

    @Test public void rejectsUnsafeDimensionsWithoutOverflowOrAllocatingOutput() {
        int[] four = new int[4];
        double[] quad = fullQuad(2, 2);
        rejected(() -> LabelPerspective.rectify(null, 2, 2, quad, 100));
        rejected(() -> LabelPerspective.rectify(four, -2, -2, quad, 100));
        rejected(() -> LabelPerspective.rectify(four, Integer.MAX_VALUE, Integer.MAX_VALUE, quad, 100));
        rejected(() -> LabelPerspective.rectify(four, 2, 3, quad, 100));
        rejected(() -> LabelPerspective.rectify(four, 1, 4, quad, 100));
        rejected(() -> LabelPerspective.rectify(four, 2, 2, quad, 0));
        rejected(() -> LabelPerspective.rectify(four, 2, 2, quad, 4097));
    }

    @Test public void acceptsMinimumNondegenerateImage() {
        int[] pixels = {0xFFFF0000, 0xFF00FF00, 0xFFFFFF00, 0xFF0000FF};
        LabelPerspective.Result result = LabelPerspective.rectify(pixels,
                2, 2, fullQuad(2, 2), 2);
        assertEquals(2, result.width);
        assertEquals(2, result.height);
        assertArrayEquals(pixels, result.pixels);
    }

    @Test public void rejectsMissingNonfiniteAndOutOfBoundsCorners() {
        int[] source = filled(40, 30, 0xFFFFFFFF);
        rejected(() -> LabelPerspective.rectify(source, 40, 30, null, 100));
        rejected(() -> LabelPerspective.rectify(source, 40, 30, new double[6], 100));
        for (double invalid : new double[] {Double.NaN, Double.POSITIVE_INFINITY,
                Double.NEGATIVE_INFINITY, -0.1, 40}) {
            double[] quad = fullQuad(40, 30);
            quad[0] = invalid;
            rejected(() -> LabelPerspective.rectify(source, 40, 30, quad, 100));
        }
        double[] quad = fullQuad(40, 30);
        quad[1] = 30;
        rejected(() -> LabelPerspective.rectify(source, 40, 30, quad, 100));
    }

    @Test public void rejectsConcaveCrossingReversedAndDegenerateQuads() {
        int[] source = filled(100, 100, 0xFFFFFFFF);
        for (double[] quad : new double[][] {
                {10, 10, 90, 10, 30, 30, 10, 90}, // Concave.
                {10, 10, 90, 90, 90, 10, 10, 90}, // Crossing.
                {10, 10, 10, 90, 90, 90, 90, 10}, // Reversed.
                {10, 10, 90, 10, 90, 10, 10, 90}, // Repeated corner.
                {10, 10, 40, 10, 90, 10, 10, 90}, // Collinear edge.
                {10, 10, 10.5, 10, 10.5, 10.5, 10, 10.5} // Subpixel area.
        }) rejected(() -> LabelPerspective.rectify(source, 100, 100, quad, 1280));
    }

    @Test public void rejectsPerspectiveWhoseVanishingLineIntersectsTheSafetyMargin() {
        // The top edge is only one pixel wide; extending the warp by 2% would cross
        // its vanishing line. The caller must keep the original image in this case.
        rejected(() -> LabelPerspective.rectify(filled(100, 100, 0xFFFFFFFF), 100, 100,
                new double[] {49, 0, 50, 0, 99, 99, 0, 99}, 1280));
    }

    private static int atUv(LabelPerspective.Result result, double u, double v) {
        int x = (int) Math.round((u + 0.02) / 1.04 * (result.width - 1));
        int y = (int) Math.round((v + 0.02) / 1.04 * (result.height - 1));
        return result.pixels[y * result.width + x];
    }

    private static int darkestAround(LabelPerspective.Result result, double u, double v) {
        int x = (int) Math.round((u + 0.02) / 1.04 * (result.width - 1));
        int y = (int) Math.round((v + 0.02) / 1.04 * (result.height - 1));
        int darkest = 255;
        for (int dy = -2; dy <= 2; dy++) {
            for (int dx = -2; dx <= 2; dx++) {
                int px = Math.max(0, Math.min(result.width - 1, x + dx));
                int py = Math.max(0, Math.min(result.height - 1, y + dy));
                darkest = Math.min(darkest, result.pixels[py * result.width + px] & 255);
            }
        }
        return darkest;
    }

    private static double[] fullQuad(int width, int height) {
        return new double[] {0, 0, width - 1, 0, width - 1, height - 1, 0, height - 1};
    }

    private static int[] filled(int width, int height, int color) {
        int[] pixels = new int[width * height];
        Arrays.fill(pixels, color);
        return pixels;
    }

    private static void rectangle(int[] source, int stride, int left, int top,
                                  int right, int bottom, int color) {
        for (int y = top; y <= bottom; y++) {
            Arrays.fill(source, y * stride + left, y * stride + right + 1, color);
        }
    }

    private static void rejected(Runnable action) {
        try {
            action.run();
            fail("Invalid image or geometry should be rejected");
        } catch (IllegalArgumentException expected) {
            assertNotNull(expected.getMessage());
        }
    }
}
