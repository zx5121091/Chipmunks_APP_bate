package com.chipmunks.ocrlab;

import org.junit.Test;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public final class ScanLineTest {
    @Test public void lineOnlyCountsInteriorInsideItsVisibleEnds() {
        // On this grid the line is y=50, and it begins near x=12.
        assertTrue(ScanLine.crosses(new double[]{10, 5, 90, 33, 82, 61, 5, 34}, 300, 101));
        assertFalse(ScanLine.crosses(new double[]{0, 5, 10, 5, 10, 85, 0, 85}, 300, 101));
        assertFalse(ScanLine.crosses(new double[]{10, 50, 90, 50, 90, 85, 10, 85}, 300, 101));
        assertFalse(ScanLine.crosses(new double[]{20, 20, 60, 5, 140, 34, 100, 50}, 300, 101));
    }
}
