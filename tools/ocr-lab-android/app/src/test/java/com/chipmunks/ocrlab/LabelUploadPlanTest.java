package com.chipmunks.ocrlab;

import org.junit.Test;

import static org.junit.Assert.*;

public class LabelUploadPlanTest {
    @Test public void smallClearCropKeepsItsPixelsAndNeedsOneJpeg() {
        LabelUploadPlan plan = LabelUploadPlan.first(891, 383);
        assertEquals(891, plan.width);
        assertEquals(383, plan.height);
        assertEquals(85, plan.quality);
        assertFalse(plan.sharpen);
        assertNull(plan.afterOversize(46 * 1024));
    }

    @Test public void largePortraitUsesBoundedSecondPassAndKeepsAspectRatio() {
        LabelUploadPlan first = LabelUploadPlan.first(1152, 2048);
        assertEquals(648, first.width);
        assertEquals(1152, first.height);
        assertEquals(82, first.quality);
        assertTrue(first.sharpen);

        LabelUploadPlan second = first.afterOversize(174 * 1024);
        assertNotNull(second);
        assertEquals(540, second.width);
        assertEquals(960, second.height);
        assertEquals(76, second.quality);
        assertTrue(second.sharpen);
        assertNull(second.afterOversize(100 * 1024));
    }

    @Test public void slightOversizeOnlyReducesQuality() {
        LabelUploadPlan first = LabelUploadPlan.first(1000, 740);
        LabelUploadPlan second = first.afterOversize(90 * 1024);
        assertNotNull(second);
        assertEquals(first.width, second.width);
        assertEquals(first.height, second.height);
        assertTrue(second.quality < first.quality);
        assertFalse(second.sharpen);
    }

    @Test public void longNarrowLabelKeepsShortSidePixelsUnderThePreviousLimit() {
        LabelUploadPlan first = LabelUploadPlan.first(1600, 200);
        assertEquals(1280, first.width);
        assertEquals(160, first.height);
        LabelUploadPlan second = first.afterOversize(135 * 1024);
        assertNotNull(second);
        assertEquals(first.width, second.width);
        assertEquals(first.height, second.height);
        assertTrue(second.quality < first.quality);
    }
}
