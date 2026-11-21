package com.chipmunks.ocrlab;

/** Coordinates one auto focus attempt, on the camera screen's main thread. */
final class AutoFocusCapture {
    static final long FOCUS_TIMEOUT_MS = 1800;
    static final long CONFIRM_TIMEOUT_MS = 650;
    private static final long RETRY_DELAY_MS = 650;

    enum Decision { WAIT, REFOCUS, CAPTURE }

    static final class Target {
        final float x, y, width, height;

        Target(float[] corners) {
            float left = corners[0], top = corners[1], right = left, bottom = top;
            float sumX = 0, sumY = 0;
            for (int i = 0; i < corners.length; i += 2) {
                left = Math.min(left, corners[i]);
                right = Math.max(right, corners[i]);
                top = Math.min(top, corners[i + 1]);
                bottom = Math.max(bottom, corners[i + 1]);
                sumX += corners[i];
                sumY += corners[i + 1];
            }
            x = sumX / 4; y = sumY / 4;
            width = right - left; height = bottom - top;
        }

        private boolean stillMatches(Target next) {
            return Math.abs(x - next.x) <= Math.min(width, next.width) * 0.30
                    && Math.abs(y - next.y) <= Math.min(height, next.height) * 0.30
                    && Math.min(width, next.width) >= Math.max(width, next.width) * 0.65
                    && Math.min(height, next.height) >= Math.max(height, next.height) * 0.65;
        }
    }

    static final class Attempt {
        final Target target;
        final long beganAt;
        private long focusedAt = -1;
        private boolean committed;

        private Attempt(Target target, long beganAt) {
            this.target = target;
            this.beganAt = beganAt;
        }
    }

    private Attempt current;
    private long retryAt;

    Attempt current() { return current; }

    Attempt begin(long now, Target target) {
        if (current != null || now < retryAt) return null;
        current = new Attempt(target, now);
        return current;
    }

    boolean focused(Attempt attempt, long now) {
        if (current != attempt || attempt.focusedAt >= 0 || now - attempt.beganAt >= FOCUS_TIMEOUT_MS) return false;
        attempt.focusedAt = now;
        return true;
    }

    Decision confirm(long observedAt, long now, Target target) {
        Attempt attempt = current;
        if (attempt == null || attempt.focusedAt < 0 || attempt.committed
                || observedAt <= attempt.focusedAt) return Decision.WAIT;
        if (now - attempt.focusedAt >= CONFIRM_TIMEOUT_MS || !attempt.target.stillMatches(target)) {
            return Decision.REFOCUS;
        }
        attempt.committed = true;
        return Decision.CAPTURE;
    }

    void fail(long now) {
        current = null;
        retryAt = now + RETRY_DELAY_MS;
    }

    void reset() {
        current = null;
        retryAt = 0;
    }
}
