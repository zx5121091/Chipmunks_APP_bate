package com.chipmunks.ocrlab;

import org.junit.Test;
import java.io.IOException;
import java.util.concurrent.atomic.AtomicLong;
import static org.junit.Assert.assertEquals;

public final class RequestTimingTest {
    @Test public void freshConnectionAndFullResponseAreSeparatedIntoFourPhases() {
        AtomicLong clock = new AtomicLong(1_000_000_000L);
        RequestTiming trace = new RequestTiming(clock::get);
        trace.callStart(null);
        advance(clock, 120); trace.requestBodyStart(null);
        advance(clock, 35); trace.requestBodyEnd(null, 9000);
        advance(clock, 2400); trace.responseHeadersStart(null);
        advance(clock, 16); trace.responseBodyEnd(null, 1234);
        advance(clock, 500); // Parsing/UI delay is not response download time.
        assertPhases(trace.snapshot(), 120, 35, 2400, 16);
    }

    @Test public void reusedConnectionNeedsNoDnsOrConnectCallbacks() {
        AtomicLong clock = new AtomicLong();
        RequestTiming trace = new RequestTiming(clock::get);
        trace.callStart(null);
        advance(clock, 2); trace.requestBodyStart(null);
        advance(clock, 4); trace.requestBodyEnd(null, 100);
        advance(clock, 890); trace.responseHeadersStart(null);
        advance(clock, 3); trace.responseBodyEnd(null, 200);
        assertPhases(trace.snapshot(), 2, 4, 890, 3);
    }

    @Test public void explicitSnapshotEndpointSupportsAnUnreportedBodyEnd() {
        AtomicLong clock = new AtomicLong();
        RequestTiming trace = new RequestTiming(clock::get);
        trace.callStart(null); trace.requestBodyStart(null); trace.requestBodyEnd(null, 1);
        advance(clock, 70); trace.responseHeadersStart(null);
        advance(clock, 9);
        RequestTiming.Snapshot first = trace.snapshot();
        assertPhases(first, 0, 0, 70, 9);
        advance(clock, 4);
        assertEquals(9, first.downloadMs); // Existing snapshots stay immutable.
        assertEquals(13, trace.snapshot().downloadMs);
    }

    @Test public void missingEventsRemainUnknownRatherThanAppearingInstantaneous() {
        AtomicLong clock = new AtomicLong(77);
        RequestTiming trace = new RequestTiming(clock::get);
        assertPhases(trace.snapshot(), -1, -1, -1, -1);
        trace.callStart(null);
        advance(clock, 500);
        assertPhases(trace.snapshot(), -1, -1, -1, -1);
        trace.responseHeadersStart(null);
        advance(clock, 8); trace.responseBodyEnd(null, 20);
        assertPhases(trace.snapshot(), -1, -1, -1, 8);
    }

    @Test public void failedCallDoesNotInventAResponseCompletion() {
        AtomicLong clock = new AtomicLong();
        RequestTiming trace = new RequestTiming(clock::get);
        trace.callStart(null); trace.requestBodyStart(null);
        advance(clock, 3); trace.requestBodyEnd(null, 12);
        advance(clock, 100); trace.responseHeadersStart(null);
        trace.callFailed(null, new IOException("test-only"));
        advance(clock, 1000);
        assertPhases(trace.snapshot(), 0, 3, 100, -1);
    }

    @Test public void repeatedEventsCannotReplaceTheFirstObservedPhases() {
        AtomicLong clock = new AtomicLong();
        RequestTiming trace = new RequestTiming(clock::get);
        trace.callStart(null);
        advance(clock, 10); trace.requestBodyStart(null);
        advance(clock, 20); trace.requestBodyEnd(null, 1);
        advance(clock, 30); trace.responseHeadersStart(null);
        advance(clock, 40); trace.responseBodyEnd(null, 1);
        advance(clock, 1000);
        trace.callStart(null); trace.requestBodyStart(null); trace.requestBodyEnd(null, 999);
        trace.responseHeadersStart(null); trace.responseBodyEnd(null, 999);
        assertPhases(trace.snapshot(), 10, 20, 30, 40);
    }

    @Test public void backwardsClockMakesOnlyAffectedPhasesUnknown() {
        AtomicLong clock = new AtomicLong(100_000_000L);
        RequestTiming trace = new RequestTiming(clock::get);
        trace.callStart(null);
        clock.set(90_000_000L); trace.requestBodyStart(null);
        clock.set(95_000_000L); trace.requestBodyEnd(null, 1);
        clock.set(94_000_000L); trace.responseHeadersStart(null);
        clock.set(96_000_000L); trace.responseBodyEnd(null, 1);
        assertPhases(trace.snapshot(), -1, 5, -1, 2);
    }

    @Test public void negativeNanoTimeOriginAndWrapAreValid() {
        AtomicLong clock = new AtomicLong(-5_000_000_000L);
        RequestTiming trace = new RequestTiming(clock::get);
        trace.callStart(null);
        advance(clock, 4); trace.requestBodyStart(null);
        advance(clock, 6); trace.requestBodyEnd(null, 1);
        advance(clock, 7); trace.responseHeadersStart(null);
        advance(clock, 8); trace.responseBodyEnd(null, 1);
        assertPhases(trace.snapshot(), 4, 6, 7, 8);

        clock.set(Long.MAX_VALUE - 5_000_000L);
        RequestTiming wrapped = new RequestTiming(clock::get);
        wrapped.callStart(null);
        advance(clock, 10); wrapped.requestBodyStart(null);
        assertEquals(10, wrapped.snapshot().setupMs);
    }

    @Test public void concurrentCallsNeverShareMarks() {
        AtomicLong firstClock = new AtomicLong(), secondClock = new AtomicLong();
        RequestTiming first = new RequestTiming(firstClock::get), second = new RequestTiming(secondClock::get);
        first.callStart(null); second.callStart(null);
        advance(firstClock, 5); first.requestBodyStart(null);
        advance(secondClock, 50); second.requestBodyStart(null);
        advance(firstClock, 10); first.requestBodyEnd(null, 1);
        assertPhases(first.snapshot(), 5, 10, -1, -1);
        assertPhases(second.snapshot(), 50, -1, -1, -1);
    }

    private static void advance(AtomicLong clock, long milliseconds) { clock.addAndGet(milliseconds * 1_000_000L); }
    private static void assertPhases(RequestTiming.Snapshot value, long setup, long upload, long wait, long download) {
        assertEquals(setup, value.setupMs); assertEquals(upload, value.uploadMs);
        assertEquals(wait, value.waitMs); assertEquals(download, value.downloadMs);
    }
}
