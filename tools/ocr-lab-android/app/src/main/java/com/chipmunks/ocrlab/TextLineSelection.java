package com.chipmunks.ocrlab;

import org.json.JSONException;
import org.json.JSONObject;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/** A semantic split of a sample line. Sub-boxes are estimates, not OCR character positions. */
final class TextLineSelection {
    final TextLine sourceLine;
    final String delimiter;
    final int partIndex;
    final int partCount;
    final TextLine line;
    // UTF-16 boundaries are retained only to compare overlap in the same source;
    // geometry uses Unicode code points so a surrogate pair is never split.
    final int startOffset;
    final int endOffset;

    private TextLineSelection(TextLine sourceLine, String delimiter, int partIndex, int partCount,
                              int startOffset, int endOffset) {
        this.sourceLine = sourceLine;
        this.delimiter = delimiter;
        this.partIndex = partIndex;
        this.partCount = partCount;
        this.startOffset = startOffset;
        this.endOffset = endOffset;
        int total = sourceLine.text.codePointCount(0, sourceLine.text.length());
        int start = sourceLine.text.codePointCount(0, startOffset);
        int end = sourceLine.text.codePointCount(0, endOffset);
        int width = sourceLine.right - sourceLine.left;
        int left = sourceLine.left + (int) ((long) width * start / total);
        int right = sourceLine.left + (int) (((long) width * end + total - 1) / total);
        // At the normalized resolution two very short parts can share a visual
        // pixel. Their semantic identities remain their original character spans.
        right = Math.min(sourceLine.right, Math.max(left + 1, right));
        this.line = new TextLine(sourceLine.text.substring(startOffset, endOffset),
                left, sourceLine.top, right, sourceLine.bottom);
    }

    /** Empty parts are hidden, but partIndex and partCount keep the original split positions. */
    static List<TextLineSelection> split(TextLine source, String delimiter) {
        if (source == null) throw new IllegalArgumentException("请选择样图上的文字行");
        validateDelimiter(delimiter);
        if (!source.text.contains(delimiter)) throw new IllegalArgumentException("这行文字中没有该分隔符");
        List<int[]> spans = new ArrayList<>();
        int start = 0, next;
        while ((next = source.text.indexOf(delimiter, start)) >= 0) {
            spans.add(new int[] {start, next});
            start = next + delimiter.length();
        }
        spans.add(new int[] {start, source.text.length()});
        List<TextLineSelection> parts = new ArrayList<>();
        for (int index = 0; index < spans.size(); index++) {
            int left = trimStart(source.text, spans.get(index)[0], spans.get(index)[1]);
            int right = trimEnd(source.text, left, spans.get(index)[1]);
            if (left < right) parts.add(new TextLineSelection(source, delimiter, index, spans.size(), left, right));
        }
        if (parts.isEmpty()) throw new IllegalArgumentException("分隔后没有可选择的文字");
        return Collections.unmodifiableList(parts);
    }

    static TextLineSelection of(TextLine source, String delimiter, int partIndex) {
        List<TextLineSelection> parts = split(source, delimiter);
        if (partIndex < 0 || partIndex >= parts.get(0).partCount) throw new IllegalArgumentException("分段序号无效");
        for (TextLineSelection part : parts) if (part.partIndex == partIndex) return part;
        throw new IllegalArgumentException("不能选择空白分段");
    }

    JSONObject toJson() throws JSONException {
        return new JSONObject().put("sourceLine", sourceLine.toJson())
                .put("delimiter", delimiter).put("partIndex", partIndex);
    }

    static TextLineSelection fromJson(JSONObject json) throws JSONException {
        try {
            LabelTemplate.checkKeys(json, "sourceLine", "delimiter", "partIndex");
            Object delimiter = json.get("delimiter"), index = json.get("partIndex");
            if (!(delimiter instanceof String) || !(index instanceof Number)) throw new IllegalArgumentException();
            int partIndex;
            try { partIndex = new BigDecimal(index.toString()).intValueExact(); }
            catch (ArithmeticException | NumberFormatException error) { throw new IllegalArgumentException(); }
            return of(TextLine.fromJson(json.getJSONObject("sourceLine")), (String) delimiter, partIndex);
        } catch (IllegalArgumentException error) { throw new JSONException("分段标注内容无效"); }
    }

    private static void validateDelimiter(String delimiter) {
        if (delimiter == null || delimiter.isEmpty() || StrictJson.hasControls(delimiter)
                || delimiter.codePointCount(0, delimiter.length()) > 8) {
            throw new IllegalArgumentException("请输入 1 至 8 个字符的分隔符，不含控制字符");
        }
        for (int index = 0; index < delimiter.length(); index++) {
            char value = delimiter.charAt(index);
            if (Character.isHighSurrogate(value)) {
                if (++index >= delimiter.length() || !Character.isLowSurrogate(delimiter.charAt(index))) {
                    throw new IllegalArgumentException("分隔符包含无效字符");
                }
            } else if (Character.isLowSurrogate(value)) throw new IllegalArgumentException("分隔符包含无效字符");
        }
    }

    private static boolean whitespace(int codePoint) {
        return Character.isWhitespace(codePoint) || Character.isSpaceChar(codePoint);
    }
    private static int trimStart(String text, int start, int end) {
        while (start < end && whitespace(text.codePointAt(start))) start += Character.charCount(text.codePointAt(start));
        return start;
    }
    private static int trimEnd(String text, int start, int end) {
        while (end > start && whitespace(text.codePointBefore(end))) end -= Character.charCount(text.codePointBefore(end));
        return end;
    }
}
