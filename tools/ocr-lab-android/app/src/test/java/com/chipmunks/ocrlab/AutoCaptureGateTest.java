package com.chipmunks.ocrlab;

import org.junit.Test;
import java.util.Arrays;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import static org.junit.Assert.*;

public final class AutoCaptureGateTest {
    private static final int WIDTH = 192, HEIGHT = 128;
    private static final int PAPER = gray(230), BACKGROUND = gray(65), INK = gray(40);

    @Test public void startupAcceptsOneLabelFrameAndReturnsItsOutline() {
        AutoCaptureGate gate = new AutoCaptureGate(1000);
        assertEquals(AutoCaptureGate.State.SETTLING, frame(gate, 900, label(0)).state);
        assertEquals(AutoCaptureGate.State.SETTLING, frame(gate, 1199, label(7)).state);
        AutoCaptureGate.Result detected = frame(gate, 1200, label(11));
        assertEquals(AutoCaptureGate.State.READY, detected.state);
        assertArrayEquals(new double[] {41, 25, 160, 25, 160, 101, 41, 101}, detected.corners, 2);
        assertEquals(AutoCaptureGate.State.CAPTURING, frame(gate, 1201, label(0)).state);
    }

    @Test public void texturedBackgroundNeverStartsCapture() {
        AutoCaptureGate gate = new AutoCaptureGate(0);
        int[] frame = background();
        for (int y = 0; y < HEIGHT; y++) for (int x = 0; x < WIDTH; x++) {
            frame[y * WIDTH + x] = ((x / 12 + y / 12) & 1) == 0 ? 0xffd2b384 : 0xff513d30;
        }
        for (long time = 200; time <= 3000; time += 80) {
            AutoCaptureGate.Result result = frame(gate, time, frame);
            assertEquals(AutoCaptureGate.State.NEED_LABEL, result.state);
            assertNull(result.corners);
        }
        assertEquals(AutoCaptureGate.State.READY, frame(gate, 3001, label(9)).state);
    }

    @Test public void blankPaperWithUnevenLightingIsNotALabel() {
        int[] blank = background();
        for (int y = 25; y < 102; y++) for (int x = 30; x < 150; x++) {
            blank[y * WIDTH + x] = gray(154 + (x - 30) * 78 / 120);
        }
        assertNotNull(LabelRegionDetector.detect(blank, WIDTH, HEIGHT));
        assertEquals(AutoCaptureGate.State.NEED_LABEL, frame(new AutoCaptureGate(0), 200, blank).state);
    }

    @Test public void picksUpLitPrintedLabelOnDarkTableWhileIgnoringBlankPaper() {
        int[] table = uniform(gray(3));
        int[] blank = table.clone();
        for (int y = 41; y < 87; y++) Arrays.fill(blank, y * WIDTH + 67, y * WIDTH + 125, PAPER);
        int[] printed = table.clone();
        paintLabel(printed, 67, 41, 125, 87);

        AutoCaptureGate gate = new AutoCaptureGate(0);
        assertEquals(AutoCaptureGate.State.TOO_DARK, frame(gate, 200, table).state);
        assertEquals(AutoCaptureGate.State.TOO_DARK, frame(gate, 280, blank).state);
        AutoCaptureGate.Result captured = frame(gate, 360, printed);
        assertEquals(AutoCaptureGate.State.READY, captured.state);
        assertArrayEquals(new double[]{67, 41, 124, 41, 124, 86, 67, 86}, captured.corners, 1);
    }

    @Test public void smallPrintedObjectDoesNotTriggerEvenIfItsOutlineIsDetected() {
        int[] small = background();
        paintLabel(small, 75, 47, 109, 82);
        assertNotNull(LabelRegionDetector.detect(small, WIDTH, HEIGHT));
        assertEquals(AutoCaptureGate.State.NEED_LABEL, frame(new AutoCaptureGate(0), 200, small).state);
    }

    @Test public void lineCanCrossNearEitherEdgeOfAnOffCenterLabel() {
        int[] upperLeft = background();
        paintLabel(upperLeft, 6, 7, 79, 67);
        int[] lowerRight = background();
        paintLabel(lowerRight, 111, 61, 187, 121);
        assertEquals(AutoCaptureGate.State.READY, frame(new AutoCaptureGate(0), 200, upperLeft).state);
        assertEquals(AutoCaptureGate.State.READY, frame(new AutoCaptureGate(0), 200, lowerRight).state);
    }

    @Test public void fullyVisiblePrintedLabelMustCrossTheGreenLineToTrigger() {
        int[] above = background();
        paintLabel(above, 9, 5, 125, 63);
        int[] below = background();
        paintLabel(below, 9, 65, 125, 122);
        AutoCaptureGate gate = new AutoCaptureGate(0);
        assertEquals(AutoCaptureGate.State.NEED_LABEL, frame(gate, 200, above).state);
        assertEquals(AutoCaptureGate.State.NEED_LABEL, frame(gate, 280, below).state);
        assertEquals(AutoCaptureGate.State.READY, frame(gate, 360, label(0)).state);
    }

    @Test public void crossingTheDarkPrintStripCanTriggerOnABlackTable() {
        int[] scene = uniform(gray(10));
        paintLabel(scene, 26, 15, 161, 112);
        for (int y = 58; y < 69; y++) Arrays.fill(scene, y * WIDTH + 26, y * WIDTH + 161, gray(39));
        AutoCaptureGate.Result result = frame(new AutoCaptureGate(0), 200, scene);
        assertEquals(AutoCaptureGate.State.READY, result.state);
        assertArrayEquals(new double[] {26, 15, 160, 15, 160, 111, 26, 111}, result.corners, 2);
    }

    @Test public void partlyVisibleLabelDoesNotTrigger() {
        int[] partial = background();
        paintLabel(partial, -14, 25, 106, 102);
        assertEquals(AutoCaptureGate.State.NEED_LABEL, frame(new AutoCaptureGate(0), 200, partial).state);
    }

    @Test public void softlyBlurredPrintedLabelCanTriggerWithoutAStableFrameHistory() {
        AutoCaptureGate gate = new AutoCaptureGate(0);
        assertEquals(AutoCaptureGate.State.NEED_LABEL, frame(gate, 200, background()).state);
        int[] blurred = blur(blur(label(9), 2), 2);
        assertEquals(AutoCaptureGate.State.READY, frame(gate, 285, blurred).state);
    }

    @Test public void similarlySizedLabelsDoNotChooseOneArbitrarily() {
        int[] scene = background();
        paintLabel(scene, 17, 28, 84, 103);
        paintLabel(scene, 107, 28, 174, 103);
        assertEquals(AutoCaptureGate.State.NEED_LABEL, frame(new AutoCaptureGate(0), 200, scene).state);
    }

    @Test public void unusableBackgroundsAndInvalidFramesCannotLatch() {
        AutoCaptureGate gate = new AutoCaptureGate(0);
        assertEquals(AutoCaptureGate.State.TOO_DARK, frame(gate, 200, uniform(gray(20))).state);
        assertEquals(AutoCaptureGate.State.TOO_BRIGHT, frame(gate, 201, uniform(gray(255))).state);
        assertEquals(AutoCaptureGate.State.NEED_LABEL, frame(gate, 202, uniform(gray(150))).state);
        assertEquals(AutoCaptureGate.State.NEED_LABEL, frame(gate, 203, null).state);
        assertEquals(AutoCaptureGate.State.NEED_LABEL, frame(gate, 204, new int[1]).state);
        assertEquals(AutoCaptureGate.State.NEED_LABEL, gate.evaluate(205, new int[0], 65536, 65536).state);
        assertEquals(AutoCaptureGate.State.READY, frame(gate, 206, label(0)).state);
    }

    @Test public void manualCaptureBlocksFurtherAutoCaptureAndAReplacementGateCanStartAgain() {
        AutoCaptureGate old = new AutoCaptureGate(0);
        old.captureStarted();
        assertEquals(AutoCaptureGate.State.CAPTURING, frame(old, 500, label(0)).state);
        AutoCaptureGate replacement = new AutoCaptureGate(500);
        assertEquals(AutoCaptureGate.State.SETTLING, frame(replacement, 699, label(7)).state);
        assertEquals(AutoCaptureGate.State.READY, frame(replacement, 700, label(9)).state);
    }

    @Test public void expiredDetectionCanBeReplacedImmediatelyByANewFrame() {
        AutoCaptureGate gate = new AutoCaptureGate(0);
        assertEquals(AutoCaptureGate.State.READY, frame(gate, 200, label(0)).state);
        gate.discardDetection();
        assertEquals(AutoCaptureGate.State.NEED_LABEL, frame(gate, 201, background()).state);
        assertEquals(AutoCaptureGate.State.READY, frame(gate, 202, label(9)).state);
    }

    @Test(timeout = 5000) public void concurrentAnalysesCanFireOnlyOnce() throws Exception {
        AutoCaptureGate gate = new AutoCaptureGate(0);
        CountDownLatch start = new CountDownLatch(1);
        ExecutorService workers = Executors.newFixedThreadPool(2);
        try {
            Future<AutoCaptureGate.State> first = workers.submit(() -> {
                start.await(); return frame(gate, 200, label(0)).state;
            });
            Future<AutoCaptureGate.State> second = workers.submit(() -> {
                start.await(); return frame(gate, 200, label(3)).state;
            });
            start.countDown();
            AutoCaptureGate.State a = first.get(), b = second.get();
            assertTrue((a == AutoCaptureGate.State.READY && b == AutoCaptureGate.State.CAPTURING)
                    || (b == AutoCaptureGate.State.READY && a == AutoCaptureGate.State.CAPTURING));
        } finally { workers.shutdownNow(); }
    }

    private static AutoCaptureGate.Result frame(AutoCaptureGate gate, long time, int[] values) {
        return gate.evaluate(time, values, WIDTH, HEIGHT);
    }

    private static int[] label(int shift) {
        int[] pixels = background();
        paintLabel(pixels, 30 + shift, 25, 150 + shift, 102);
        return pixels;
    }

    private static int[] background() { return uniform(BACKGROUND); }

    private static int[] uniform(int value) {
        int[] pixels = new int[WIDTH * HEIGHT];
        Arrays.fill(pixels, value);
        return pixels;
    }

    private static void paintLabel(int[] pixels, int left, int top, int right, int bottom) {
        for (int y = top; y < bottom; y++) for (int x = Math.max(left, 0); x < right; x++) {
            boolean insidePrint = x >= left + 8 && x < right - 8 && y >= top + 8 && y < bottom - 8;
            boolean printedStroke = (x - left) % 11 < 5 && (y - top) % 14 < 6;
            pixels[y * WIDTH + x] = insidePrint && printedStroke ? INK : PAPER;
        }
    }

    private static int[] blur(int[] source, int radius) {
        int[] output = new int[source.length];
        for (int y = 0; y < HEIGHT; y++) for (int x = 0; x < WIDTH; x++) {
            int sum = 0, count = 0;
            for (int yy = Math.max(0, y - radius); yy <= Math.min(HEIGHT - 1, y + radius); yy++) {
                for (int xx = Math.max(0, x - radius); xx <= Math.min(WIDTH - 1, x + radius); xx++) {
                    sum += source[yy * WIDTH + xx] & 255;
                    count++;
                }
            }
            output[y * WIDTH + x] = gray(sum / count);
        }
        return output;
    }

    private static int gray(int value) { return 0xff000000 | value * 0x010101; }
}
