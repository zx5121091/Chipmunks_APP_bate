package com.chipmunks.ocrlab;

import java.io.IOException;
import java.util.function.LongSupplier;

import okhttp3.Call;
import okhttp3.EventListener;

/** Per-call elapsed durations only. Never retains request content, URLs or credentials. */
final class RequestTiming extends EventListener {
    private static final int START = 0, UPLOAD_START = 1, UPLOAD_END = 2,
            RESPONSE_START = 3, RESPONSE_END = 4;
    private final LongSupplier nanoTime;
    private final long[] timestamps = new long[5];
    private int observed;
    private boolean failed;

    RequestTiming() { this(System::nanoTime); }

    RequestTiming(LongSupplier nanoTime) {
        if (nanoTime == null) throw new IllegalArgumentException("A monotonic clock is required");
        this.nanoTime = nanoTime;
    }

    static final class Snapshot {
        /** Includes connection acquisition, DNS/TLS when needed, and request headers. */
        final long setupMs;
        final long uploadMs;
        /** Includes service processing and network latency; this is not pure inference time. */
        final long waitMs;
        final long downloadMs;

        private Snapshot(long setupMs, long uploadMs, long waitMs, long downloadMs) {
            this.setupMs = setupMs;
            this.uploadMs = uploadMs;
            this.waitMs = waitMs;
            this.downloadMs = downloadMs;
        }
    }

    @Override public void callStart(Call call) { mark(START); }
    @Override public void requestBodyStart(Call call) { mark(UPLOAD_START); }
    @Override public void requestBodyEnd(Call call, long byteCount) { mark(UPLOAD_END); }
    @Override public void responseHeadersStart(Call call) { mark(RESPONSE_START); }
    @Override public void responseBodyEnd(Call call, long byteCount) { mark(RESPONSE_END); }

    @Override public synchronized void callFailed(Call call, IOException error) { failed = true; }

    /**
     * Call after the response has been fully consumed. If OkHttp has not emitted a body-end
     * callback, this invocation supplies the explicit observation endpoint. Missing or
     * backwards events are reported as -1, rather than fabricated zero-duration phases.
     * Pooled connections naturally work without DNS or connection callbacks.
     */
    synchronized Snapshot snapshot() {
        long finished = has(RESPONSE_END) ? timestamps[RESPONSE_END] : nanoTime.getAsLong();
        long download = has(RESPONSE_START) && (has(RESPONSE_END) || !failed)
                ? elapsed(timestamps[RESPONSE_START], finished) : -1;
        return new Snapshot(phase(START, UPLOAD_START), phase(UPLOAD_START, UPLOAD_END),
                phase(UPLOAD_END, RESPONSE_START), download);
    }

    // Every marker uses only this trace's short monitor; no external locks or I/O.
    // Keep the first event so unexpected follow-ups cannot overwrite an earlier phase.
    private synchronized void mark(int event) {
        if (has(event)) return;
        timestamps[event] = nanoTime.getAsLong();
        observed |= 1 << event;
    }

    private boolean has(int event) { return (observed & (1 << event)) != 0; }

    private long phase(int start, int end) {
        return has(start) && has(end) ? elapsed(timestamps[start], timestamps[end]) : -1;
    }

    private static long elapsed(long start, long end) {
        // nanoTime has an arbitrary origin and may be negative or wrap. Subtraction
        // remains valid for these short intervals; only a negative delta is invalid.
        long delta = end - start;
        return delta < 0 ? -1 : delta / 1_000_000L;
    }
}
