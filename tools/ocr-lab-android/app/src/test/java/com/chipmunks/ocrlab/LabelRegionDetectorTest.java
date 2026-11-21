package com.chipmunks.ocrlab;

import org.junit.Test;
import java.util.Arrays;
import static org.junit.Assert.*;

public final class LabelRegionDetectorTest {
    private static final int W = 640, H = 480;
    private static final int PAPER = 0xffe8e9ee, BACKGROUND = 0xff60482b;

    @Test public void findsPerspectiveSheetAndOrdersItsCorners() {
        double[] corners = {120, 100, 510, 85, 540, 345, 95, 365};
        int[] pixels = canvas(W, H, BACKGROUND);
        polygon(pixels, W, H, corners, PAPER);
        LabelRegionDetector.Detection result = LabelRegionDetector.detect(pixels, W, H);
        assertNotNull(result);
        assertCorners(corners, result.corners, 5);
        assertTrue(result.areaFraction > 0.30 && result.areaFraction < 0.42);
    }

    @Test public void tiltedSheetWithTextHolesKeepsFullPaperBoundary() {
        double[] corners = {150, 75, 525, 145, 480, 395, 105, 325};
        int[] pixels = canvas(W, H, BACKGROUND);
        polygon(pixels, W, H, corners, PAPER);
        for (int row = 0; row < 5; row++) {
            rect(pixels, W, H, 190, 150 + row * 32, 345, 158 + row * 32, 0xff151515);
        }
        LabelRegionDetector.Detection result = LabelRegionDetector.detect(pixels, W, H);
        assertNotNull(result);
        assertCorners(corners, result.corners, 5);
    }

    @Test public void roundedCornersAreExtrapolatedToStraightPaperSides() {
        int[] pixels = canvas(W, H, BACKGROUND);
        for (int y = 90; y < 370; y++) for (int x = 100; x < 540; x++) {
            int cx = Math.max(128, Math.min(511, x)), cy = Math.max(118, Math.min(341, y));
            if ((x - cx) * (x - cx) + (y - cy) * (y - cy) <= 28 * 28) pixels[y * W + x] = PAPER;
        }
        LabelRegionDetector.Detection result = LabelRegionDetector.detect(pixels, W, H);
        assertNotNull(result);
        assertCorners(new double[] {100, 90, 539, 90, 539, 369, 100, 369}, result.corners, 6);
    }

    @Test public void largeNeutralShadowUsesWholeSheetInsteadOfOnlyBrightHalf() {
        int[] pixels = canvas(W, H, BACKGROUND);
        rect(pixels, W, H, 100, 90, 540, 370, PAPER);
        rect(pixels, W, H, 100, 90, 540, 170, 0xff76797e);
        LabelRegionDetector.Detection result = LabelRegionDetector.detect(pixels, W, H);
        assertNotNull(result);
        assertCorners(new double[] {100, 90, 539, 90, 539, 369, 100, 369}, result.corners, 5);
    }

    @Test public void fullWidthDarkPrintThatSplitsPaperMustNotCropOffHeading() {
        int[] pixels = canvas(W, H, BACKGROUND);
        rect(pixels, W, H, 100, 90, 540, 370, PAPER);
        rect(pixels, W, H, 100, 140, 540, 170, 0xff151515);
        assertNull(LabelRegionDetector.detect(pixels, W, H));
    }

    @Test public void fullHeightDarkPrintThatSplitsPaperMustNotCropOffSide() {
        int[] pixels = canvas(W, H, BACKGROUND);
        rect(pixels, W, H, 100, 90, 540, 370, PAPER);
        rect(pixels, W, H, 170, 90, 195, 370, 0xff151515);
        assertNull(LabelRegionDetector.detect(pixels, W, H));
    }

    @Test public void fullWidthBandWithVisibleSidesPreservesTheWholeRotatedLabel() {
        assertVisibleBandPreservesLabel(0xff0e0e0e, 0xff222222);
    }

    @Test public void bandDarkerThanTheDeskAlsoPreservesTheWholeRotatedLabel() {
        assertVisibleBandPreservesLabel(0xff303030, 0xff121212);
    }

    private static void assertVisibleBandPreservesLabel(int desk, int band) {
        for (double angle : new double[] {0, 20, -20, 45}) {
            int[] pixels = canvas(W, H, desk);
            rotatedRect(pixels, 110, 125, 530, 335, angle, PAPER);
            rotatedRect(pixels, 110, 217, 530, 242, angle, band);
            LabelRegionDetector.Detection result = LabelRegionDetector.detectOnLine(pixels, W, H);
            assertNotNull("visible dark band at " + angle + " degrees", result);
            double[] corners = rotatedCorners(110, 125, 529, 334, angle);
            for (int i = 0; i < 8; i += 2) {
                double closest = Double.POSITIVE_INFINITY;
                for (int j = 0; j < 8; j += 2) {
                    closest = Math.min(closest, Math.hypot(corners[i] - result.corners[j], corners[i + 1] - result.corners[j + 1]));
                }
                assertTrue("recovered both paper fragments at " + angle + " degrees", closest <= 5);
            }
        }
    }

    @Test public void bandWithOneInvisibleEndDoesNotTriggerCropping() {
        int[] pixels = canvas(W, H, 0xff303030);
        rect(pixels, W, H, 110, 125, 530, 335, PAPER);
        rect(pixels, W, H, 110, 217, 530, 242, 0xff121212);
        rect(pixels, W, H, 110, 217, 153, 242, 0xff303030);
        assertNull(LabelRegionDetector.detect(pixels, W, H));
    }

    @Test public void aBlackGapBetweenAlignedLabelsDoesNotCreateOneLabel() {
        int[] pixels = canvas(W, H, 0xff0e0e0e);
        rect(pixels, W, H, 110, 125, 530, 217, PAPER);
        rect(pixels, W, H, 110, 242, 530, 335, PAPER);
        assertNull(LabelRegionDetector.detect(pixels, W, H));
    }

    @Test public void visibleDarkHeaderOnDarkDeskCannotBeCroppedOff() {
        int[] pixels = canvas(W, H, 0xff303030);
        rect(pixels, W, H, 110, 125, 530, 335, PAPER);
        rect(pixels, W, H, 110, 125, 530, 165, 0xff121212);
        assertNull(LabelRegionDetector.detectOnLine(pixels, W, H));
    }

    @Test public void solidDarkHeadingWithNoWhiteMarginAboveMustNotBeCroppedOff() {
        int[] pixels = canvas(W, H, BACKGROUND);
        rect(pixels, W, H, 100, 90, 540, 370, PAPER);
        rect(pixels, W, H, 100, 90, 540, 160, 0xff151515);
        assertNull(LabelRegionDetector.detect(pixels, W, H));
    }

    @Test public void paperOnDarkDeskStillHasAnIsolatedLightBoundary() {
        int[] pixels = canvas(W, H, 0xff252525);
        rect(pixels, W, H, 100, 90, 540, 370, PAPER);
        LabelRegionDetector.Detection result = LabelRegionDetector.detect(pixels, W, H);
        assertNotNull(result);
        assertCorners(new double[] {100, 90, 539, 90, 539, 369, 100, 369}, result.corners, 5);
    }

    @Test public void rotatedHorizontalPrintBandsCannotHideBehindOverlappingImageBounds() {
        for (double angle : new double[] {10, 15, -15}) {
            int[] pixels = canvas(W, H, BACKGROUND);
            rotatedRect(pixels, 100, 90, 540, 370, angle, PAPER);
            rotatedRect(pixels, 100, 140, 540, 170, angle, 0xff151515);
            assertNull("horizontal band rotation " + angle, LabelRegionDetector.detect(pixels, W, H));
        }
    }

    @Test public void rotatedVerticalPrintBandsCannotHideBehindOverlappingImageBounds() {
        for (double angle : new double[] {10, 15, -15}) {
            int[] pixels = canvas(W, H, BACKGROUND);
            rotatedRect(pixels, 100, 90, 540, 370, angle, PAPER);
            rotatedRect(pixels, 170, 90, 195, 370, angle, 0xff151515);
            assertNull("vertical band rotation " + angle, LabelRegionDetector.detect(pixels, W, H));
        }
    }

    @Test public void rotatedSolidDarkHeadingCannotBeCroppedOff() {
        for (double angle : new double[] {10, 15, -15}) {
            int[] pixels = canvas(W, H, BACKGROUND);
            rotatedRect(pixels, 100, 90, 540, 370, angle, PAPER);
            rotatedRect(pixels, 100, 90, 540, 160, angle, 0xff151515);
            assertNull("solid heading rotation " + angle, LabelRegionDetector.detect(pixels, W, H));
        }
    }

    @Test public void tiltedPaperAndSmallUnalignedDarkObjectAreStillDetected() {
        int[] pixels = canvas(W, H, BACKGROUND);
        rotatedRect(pixels, 100, 90, 540, 370, 15, PAPER);
        rect(pixels, W, H, 25, 350, 75, 420, 0xff151515);
        LabelRegionDetector.Detection result = LabelRegionDetector.detect(pixels, W, H);
        assertNotNull(result);
        assertTrue(result.areaFraction > 0.38 && result.areaFraction < 0.42);
    }

    @Test public void twoSimilarlySizedLabelsAreAmbiguous() {
        int[] pixels = canvas(W, H, BACKGROUND);
        rect(pixels, W, H, 35, 100, 290, 330, PAPER);
        rect(pixels, W, H, 355, 110, 610, 340, PAPER);
        assertNull(LabelRegionDetector.detect(pixels, W, H));
        assertNull(LabelRegionDetector.detectOnLine(pixels, W, H));
    }

    @Test public void cameraLineSelectsTargetWithoutChangingAlbumDetection() {
        int[] pixels = canvas(W, H, BACKGROUND);
        rect(pixels, W, H, 40, 7, 600, 72, PAPER);
        rect(pixels, W, H, 195, 165, 445, 275, PAPER);
        for (int y : new int[] {184, 216, 248}) {
            rect(pixels, W, H, 215, y, 350, y + 6, 0xff151515);
        }
        // The full-image album path conservatively reports multiple possible sheets.
        assertNull(LabelRegionDetector.detect(pixels, W, H));
        LabelRegionDetector.Detection target = LabelRegionDetector.detectOnLine(pixels, W, H);
        assertNotNull(target);
        assertCorners(new double[] {195, 165, 444, 165, 444, 274, 195, 274}, target.corners, 5);
    }

    @Test public void cameraKeepsOriginalWhenTheLineOnlyCrossesPartOfThePaper() {
        int[] pixels = canvas(W, H, BACKGROUND);
        rect(pixels, W, H, 100, 48, 540, 360, PAPER);
        rect(pixels, W, H, 100, 48, 540, 102, 0xff151515);
        assertNull(LabelRegionDetector.detectOnLine(pixels, W, H));
    }

    @Test public void cameraPrefersLabelOnLineToLargerObjectAboveIt() {
        int[] pixels = canvas(W, H, BACKGROUND);
        rect(pixels, W, H, 60, 25, 550, 160, PAPER);
        rect(pixels, W, H, 245, 220, 440, 357, PAPER);
        LabelRegionDetector.Detection target = LabelRegionDetector.detectOnLine(pixels, W, H);
        assertNotNull(target);
        assertCorners(new double[] {245, 220, 439, 220, 439, 356, 245, 356}, target.corners, 5);
    }

    @Test public void smallPaperIsNotPromotedJustBecauseItCrossesTheLine() {
        int[] pixels = canvas(W, H, BACKGROUND);
        rect(pixels, W, H, 230, 175, 390, 242, PAPER);
        assertNull(LabelRegionDetector.detect(pixels, W, H));
        assertNull(LabelRegionDetector.detectOnLine(pixels, W, H));
    }

    @Test public void cameraIgnoresPaperEntirelyAboveTheLine() {
        int[] pixels = canvas(W, H, BACKGROUND);
        rect(pixels, W, H, 40, 7, 600, 72, PAPER);
        assertNotNull(LabelRegionDetector.detect(pixels, W, H));
        assertNull(LabelRegionDetector.detectOnLine(pixels, W, H));
    }

    @Test public void cameraCanRectifyWholeLabelToOneSideOfTheScreen() {
        int[] pixels = canvas(W, H, BACKGROUND);
        rect(pixels, W, H, 20, 50, 278, 410, PAPER);
        LabelRegionDetector.Detection target = LabelRegionDetector.detectOnLine(pixels, W, H);
        assertNotNull(target);
        assertCorners(new double[] {20, 50, 277, 50, 277, 409, 20, 409}, target.corners, 5);
        LabelPerspective.Result rectified = LabelPerspective.rectify(pixels, W, H, target.corners, 1600);
        assertTrue(rectified.width < W && rectified.height < H);
    }

    @Test public void whiteCircleIsNotRectangularPaper() {
        int[] pixels = canvas(W, H, BACKGROUND);
        for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) {
            if ((x - 320) * (x - 320) + (y - 240) * (y - 240) < 160 * 160) pixels[y * W + x] = PAPER;
        }
        assertNull(LabelRegionDetector.detect(pixels, W, H));
    }

    @Test public void concaveBrightObjectIsRejected() {
        int[] pixels = canvas(W, H, BACKGROUND);
        polygon(pixels, W, H, new double[] {80, 100, 540, 100, 540, 160,
                180, 160, 180, 380, 80, 380}, PAPER);
        assertNull(LabelRegionDetector.detect(pixels, W, H));
    }

    @Test public void smallQrLikeSquareIsNotMistakenForWholeLabel() {
        int[] pixels = canvas(W, H, BACKGROUND);
        rect(pixels, W, H, 250, 170, 310, 230, PAPER);
        assertNull(LabelRegionDetector.detect(pixels, W, H));
    }

    @Test public void croppedOrNearlyCroppedSheetKeepsOriginalImage() {
        for (int x : new int[] {-20, 0, 1}) {
            int[] pixels = canvas(W, H, BACKGROUND);
            rect(pixels, W, H, x, 80, 450, 360, PAPER);
            assertNull(LabelRegionDetector.detect(pixels, W, H));
        }
    }

    @Test public void wholeImageAndTransparentBackgroundHaveNoIsolatedOutline() {
        assertNull(LabelRegionDetector.detect(canvas(W, H, PAPER), W, H));
        assertNull(LabelRegionDetector.detect(canvas(W, H, 0), W, H));
        assertNull(LabelRegionDetector.detect(canvas(W, H, BACKGROUND), W, H));
    }

    @Test public void invalidDimensionsAreRejectedWithoutReadingPixels() {
        assertNull(LabelRegionDetector.detect(null, W, H));
        assertNull(LabelRegionDetector.detect(new int[1], 100000, 100000));
        assertNull(LabelRegionDetector.detect(new int[1], -1, -1));
        assertNull(LabelRegionDetector.detect(new int[16], 4, 4));
    }

    @Test(timeout = 3000) public void megapixelInputIsBoundedAndCoordinatesReturnToSourcePixels() {
        int w = 3200, h = 2400;
        int[] pixels = canvas(w, h, BACKGROUND);
        rect(pixels, w, h, 500, 450, 2700, 1850, PAPER);
        LabelRegionDetector.Detection result = LabelRegionDetector.detect(pixels, w, h);
        assertNotNull(result);
        assertCorners(new double[] {500, 450, 2699, 450, 2699, 1849, 500, 1849}, result.corners, 12);
    }

    private static int[] canvas(int w, int h, int colour) {
        int[] pixels = new int[w * h]; Arrays.fill(pixels, colour); return pixels;
    }

    private static void rect(int[] pixels, int w, int h, int l, int t, int r, int b, int colour) {
        for (int y = Math.max(0, t); y < Math.min(h, b); y++) {
            for (int x = Math.max(0, l); x < Math.min(w, r); x++) pixels[y * w + x] = colour;
        }
    }

    private static void polygon(int[] pixels, int w, int h, double[] p, int colour) {
        for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) {
            boolean inside = false;
            for (int i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
                if ((p[i + 1] > y) != (p[j + 1] > y)
                        && x < (p[j] - p[i]) * (y - p[i + 1]) / (p[j + 1] - p[i + 1]) + p[i]) inside = !inside;
            }
            if (inside) pixels[y * w + x] = colour;
        }
    }

    private static void rotatedRect(int[] pixels, double l, double t, double r, double b,
                                    double degrees, int colour) {
        polygon(pixels, W, H, rotatedCorners(l, t, r, b, degrees), colour);
    }

    private static double[] rotatedCorners(double l, double t, double r, double b, double degrees) {
        double[] p = {l, t, r, t, r, b, l, b};
        double cosine = Math.cos(Math.toRadians(degrees)), sine = Math.sin(Math.toRadians(degrees));
        for (int i = 0; i < p.length; i += 2) {
            double x = p[i] - 320, y = p[i + 1] - 230;
            p[i] = 320 + cosine * x - sine * y;
            p[i + 1] = 230 + sine * x + cosine * y;
        }
        return p;
    }

    private static void assertCorners(double[] expected, double[] actual, double tolerance) {
        assertEquals(8, actual.length);
        for (int i = 0; i < 8; i++) assertEquals("corner coordinate " + i, expected[i], actual[i], tolerance);
    }
}
