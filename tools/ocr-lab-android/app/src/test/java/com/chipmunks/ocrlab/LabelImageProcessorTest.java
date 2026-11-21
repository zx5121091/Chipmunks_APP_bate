package com.chipmunks.ocrlab;

import java.util.Arrays;

import org.junit.Test;

import static com.chipmunks.ocrlab.LabelImageProcessor.Source.AUTOMATIC_CAMERA;
import static com.chipmunks.ocrlab.LabelImageProcessor.Source.MANUAL_CAMERA;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

public final class LabelImageProcessorTest {
    @Test public void savedCameraPhotoMustHavePrintBeforeSelectingPaperForCropping() {
        int width = 480, height = 640;
        int[] pixels = new int[width * height];
        Arrays.fill(pixels, 0xff6d4c30);
        for (int y = 194; y < 430; y++) {
            Arrays.fill(pixels, y * width + 70, y * width + 408, 0xffeceef0);
        }

        assertNotNull(LabelRegionDetector.detect(pixels, width, height));
        assertNull(LabelImageProcessor.detectCameraLabel(pixels, width, height, AUTOMATIC_CAMERA));

        for (int row = 0; row < 5; row++) {
            for (int y = 226 + row * 37; y < 242 + row * 37; y++) {
                for (int x = 105; x < 352; x += 22) {
                    Arrays.fill(pixels, y * width + x, y * width + x + 11, 0xff25292b);
                }
            }
        }
        assertNotNull(LabelImageProcessor.detectCameraLabel(pixels, width, height, AUTOMATIC_CAMERA));
    }

    @Test public void savedPhotoCanCropThinPrintBetweenPreviewSamples() {
        int width = 1280, height = 960;
        int[] pixels = new int[width * height];
        Arrays.fill(pixels, 0xff6b4e2f);
        for (int y = 210; y < 658; y++) {
            Arrays.fill(pixels, y * width + 200, y * width + 1015, 0xffeaebec);
        }
        for (int row : new int[] {303, 353}) {
            for (int y = row; y < row + 4; y++) {
                for (int x = 300; x < 575; x += 12) {
                    Arrays.fill(pixels, y * width + x, y * width + x + 6, 0xff202225);
                }
            }
        }

        LabelRegionDetector.Detection paper = LabelRegionDetector.detect(pixels, width, height);
        assertNotNull(paper);
        assertFalse(AutoCaptureGate.hasPrintedDetail(pixels, width, paper.corners));
        assertNotNull(LabelImageProcessor.detectCameraLabel(pixels, width, height, AUTOMATIC_CAMERA));
    }

    @Test public void automaticPhotoPreservesTheFrameWhenTheLabelLeavesTheLine() {
        int width = 480, height = 640;
        int[] pixels = new int[width * height];
        Arrays.fill(pixels, 0xff312d27);
        for (int y = 339; y < 550; y++) {
            Arrays.fill(pixels, y * width + 14, y * width + 222, 0xffeceef0);
            if (y >= 382 && y < 514 && y % 24 < 7) {
                for (int x = 34; x < 200; x += 16) {
                    Arrays.fill(pixels, y * width + x, y * width + x + 7, 0xff25292b);
                }
            }
        }
        assertNull(LabelImageProcessor.detectCameraLabel(pixels, width, height, AUTOMATIC_CAMERA));
        LabelRegionDetector.Detection manual = LabelImageProcessor.detectCameraLabel(pixels, width, height, MANUAL_CAMERA);
        assertNotNull(manual);
        assertTrue(manual.corners[1] > 320);
    }
}
