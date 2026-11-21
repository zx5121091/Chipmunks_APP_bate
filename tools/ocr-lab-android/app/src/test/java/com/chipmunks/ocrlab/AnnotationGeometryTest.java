package com.chipmunks.ocrlab;

import org.junit.Test;
import java.util.Arrays;
import java.util.Collections;
import static org.junit.Assert.*;

public final class AnnotationGeometryTest {
    @Test public void letterboxAreaNeverSelectsALine() {
        AnnotationGeometry.Placement image = AnnotationGeometry.place(1920, 1080, 360, 360, 1, 0, 0);
        TextLine fullImage = new TextLine("label", 0, 0, 1000, 1000);
        assertNull(AnnotationGeometry.hit(image, Collections.singletonList(fullImage), 180, 70, 20));
        assertSame(fullImage, AnnotationGeometry.hit(image, Collections.singletonList(fullImage), 180, 180, 6));
    }

    @Test public void hitRemainsOnTheSameTextAfterZoomAndPan() {
        TextLine line = new TextLine("D/C:2606", 450, 400, 600, 470);
        AnnotationGeometry.Placement image = AnnotationGeometry.place(1920, 1080, 360, 360, 2.5f, -90, 40);
        float x = image.left + image.width() * .525f, y = image.top + image.height() * .435f;
        assertSame(line, AnnotationGeometry.hit(image, Collections.singletonList(line), x, y, 6));
        assertNull(AnnotationGeometry.hit(image, Collections.singletonList(line), x + 150, y, 6));
    }

    @Test public void panCannotExposeExtraBlankMargins() {
        AnnotationGeometry.Placement image = AnnotationGeometry.place(1920, 1080, 360, 360, 2.5f, 900, -900);
        assertEquals(0, image.left, .01f); assertEquals(360, image.bottom, .01f);
        assertEquals(270, image.panX, .01f); assertEquals(-73.125f, image.panY, .01f);
    }

    @Test public void exactHitWinsOverNearbySmallExpandedTarget() {
        TextLine small = new TextLine("quantity", 100, 100, 120, 120);
        TextLine actual = new TextLine("batch", 123, 100, 400, 150);
        AnnotationGeometry.Placement image = AnnotationGeometry.place(1000, 1000, 1000, 1000, 1, 0, 0);
        assertSame(actual, AnnotationGeometry.hit(image, Arrays.asList(small, actual), 124, 110, 6));
        assertSame(small, AnnotationGeometry.hit(image, Collections.singletonList(small), 124, 110, 6));
    }

    @Test public void restoringScaleRemovesPanAndBlankSpaceDoesNotGuess() {
        AnnotationGeometry.Placement image = AnnotationGeometry.place(1920, 1080, 360, 360, 1, 100, -100);
        assertEquals(0, image.panX, .01f); assertEquals(0, image.panY, .01f);
        TextLine line = new TextLine("MODEL", 400, 400, 600, 450);
        assertNull(AnnotationGeometry.hit(image, Collections.singletonList(line), 20, 180, 6));
        assertNull(AnnotationGeometry.hit(AnnotationGeometry.place(0, 0, 360, 360, 1, 0, 0),
                Collections.singletonList(line), 0, 0, 6));
    }
}
