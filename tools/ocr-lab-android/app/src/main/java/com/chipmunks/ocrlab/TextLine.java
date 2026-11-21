package com.chipmunks.ocrlab;

import org.json.JSONException;
import org.json.JSONObject;

import java.math.BigDecimal;
import java.util.Objects;

/** A single visible text line in the prepared image, using a 0..1000 coordinate space. */
final class TextLine {
    final String text;
    final int left;
    final int top;
    final int right;
    final int bottom;

    TextLine(String text, int left, int top, int right, int bottom) {
        if (text == null || text.length() > 256 || text.trim().isEmpty() || StrictJson.hasControls(text)) {
            throw new IllegalArgumentException("文字行为空、过长或包含控制字符");
        }
        if (left < 0 || top < 0 || right > 1000 || bottom > 1000 || right <= left || bottom <= top) {
            throw new IllegalArgumentException("文字行坐标无效");
        }
        this.text = text;
        this.left = left;
        this.top = top;
        this.right = right;
        this.bottom = bottom;
    }

    JSONObject toJson() throws JSONException {
        return new JSONObject().put("text", text).put("left", left).put("top", top)
                .put("right", right).put("bottom", bottom);
    }

    static TextLine fromJson(JSONObject json) throws JSONException {
        try {
            LabelTemplate.checkKeys(json, "text", "left", "top", "right", "bottom");
            Object text = json.get("text");
            if (!(text instanceof String)) throw new IllegalArgumentException();
            return new TextLine((String) text, coordinate(json.get("left")), coordinate(json.get("top")),
                    coordinate(json.get("right")), coordinate(json.get("bottom")));
        } catch (IllegalArgumentException error) {
            throw new JSONException("文字行内容或坐标无效");
        }
    }

    private static int coordinate(Object value) {
        if (!(value instanceof Number)) throw new IllegalArgumentException();
        try { return new BigDecimal(value.toString()).intValueExact(); }
        catch (ArithmeticException | NumberFormatException error) { throw new IllegalArgumentException(); }
    }

    boolean contains(float x, float y) {
        return x >= left && x <= right && y >= top && y <= bottom;
    }

    String boxKey() { return left + ":" + top + ":" + right + ":" + bottom; }

    @Override public boolean equals(Object other) {
        if (!(other instanceof TextLine)) return false;
        TextLine line = (TextLine) other;
        return text.equals(line.text) && left == line.left && top == line.top
                && right == line.right && bottom == line.bottom;
    }

    @Override public int hashCode() { return Objects.hash(text, left, top, right, bottom); }
}
