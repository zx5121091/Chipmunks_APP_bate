package com.chipmunks.ocrlab;

import org.junit.Test;

import static org.junit.Assert.*;

public final class AutoFocusCaptureTest {
    private static final AutoFocusCapture.Target TO_THE_LEFT = target(33, 171, 100, 60);

    @Test public void requiresFocusAndANewFrameBeforeCapturingOnlyOnce() {
        AutoFocusCapture flow = new AutoFocusCapture();
        AutoFocusCapture.Attempt attempt = flow.begin(200, TO_THE_LEFT);
        assertNotNull(attempt);
        assertNull(flow.begin(300, TO_THE_LEFT));
        assertEquals(AutoFocusCapture.Decision.WAIT, flow.confirm(350, 355, TO_THE_LEFT));
        assertTrue(flow.focused(attempt, 400));
        assertEquals(AutoFocusCapture.Decision.WAIT, flow.confirm(397, 410, TO_THE_LEFT));
        assertEquals(AutoFocusCapture.Decision.CAPTURE, flow.confirm(410, 415, target(38, 172, 105, 62)));
        assertEquals(AutoFocusCapture.Decision.WAIT, flow.confirm(480, 487, TO_THE_LEFT));
    }

    @Test public void targetChangeOrDistanceChangeRequiresAnotherLock() {
        for (AutoFocusCapture.Target changed : new AutoFocusCapture.Target[]{
                target(210, 170, 100, 60), target(55, 181, 55, 33)}) {
            AutoFocusCapture flow = new AutoFocusCapture();
            AutoFocusCapture.Attempt attempt = flow.begin(200, TO_THE_LEFT);
            assertTrue(flow.focused(attempt, 400));
            assertEquals(AutoFocusCapture.Decision.REFOCUS, flow.confirm(410, 420, changed));
        }
    }

    @Test public void timeoutAndFailureNeverGrantCaptureAndIgnoreLateCallbacks() {
        AutoFocusCapture flow = new AutoFocusCapture();
        AutoFocusCapture.Attempt timedOut = flow.begin(200, TO_THE_LEFT);
        assertFalse(flow.focused(timedOut, 200 + AutoFocusCapture.FOCUS_TIMEOUT_MS));
        flow.fail(2000);
        assertEquals(AutoFocusCapture.Decision.WAIT, flow.confirm(2050, 2060, TO_THE_LEFT));
        assertNull(flow.begin(2050, TO_THE_LEFT));
        AutoFocusCapture.Attempt next = flow.begin(2800, TO_THE_LEFT);
        assertNotNull(next);
        assertFalse(flow.focused(timedOut, 2810));
        assertTrue(flow.focused(next, 2820));
        assertEquals(AutoFocusCapture.Decision.REFOCUS, flow.confirm(3500, 3510, TO_THE_LEFT));
    }

    @Test public void resetInvalidatesAnInFlightAttempt() {
        AutoFocusCapture flow = new AutoFocusCapture();
        AutoFocusCapture.Attempt old = flow.begin(200, TO_THE_LEFT);
        flow.reset();
        AutoFocusCapture.Attempt next = flow.begin(500, TO_THE_LEFT);
        assertFalse(flow.focused(old, 501));
        assertEquals(AutoFocusCapture.Decision.WAIT, flow.confirm(502, 503, TO_THE_LEFT));
        assertTrue(flow.focused(next, 504));
        assertEquals(AutoFocusCapture.Decision.CAPTURE, flow.confirm(505, 506, TO_THE_LEFT));
    }

    private static AutoFocusCapture.Target target(float x, float y, float w, float h) {
        return new AutoFocusCapture.Target(new float[]{x, y, x + w, y, x + w, y + h, x, y + h});
    }
}
