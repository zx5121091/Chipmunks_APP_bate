package com.chipmunks.ocrlab;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** Validated cloud line locations used only while teaching a template. */
final class TextLines {
    static final int MAX_LINES = 80;
    final List<TextLine> lines;

    TextLines(List<TextLine> lines) {
        if (lines == null || lines.size() > MAX_LINES) throw new IllegalArgumentException("文字行数量无效");
        List<TextLine> copied = new ArrayList<>();
        Set<String> boxes = new HashSet<>();
        for (TextLine line : lines) {
            if (line == null || !boxes.add(line.boxKey())) throw new IllegalArgumentException("文字行坐标重复");
            copied.add(line);
        }
        this.lines = Collections.unmodifiableList(copied);
    }

    static TextLines parseContent(String raw) throws JSONException {
        if (raw == null || raw.getBytes(StandardCharsets.UTF_8).length > 64 * 1024) {
            throw new JSONException("文字定位结果过大");
        }
        JSONObject json = StrictJson.object(raw);
        LabelTemplate.checkKeys(json, "lines");
        JSONArray entries = json.getJSONArray("lines");
        if (entries.length() > MAX_LINES) throw new JSONException("文字行数量过多");
        List<TextLine> lines = new ArrayList<>();
        for (int index = 0; index < entries.length(); index++) {
            lines.add(TextLine.fromJson(entries.getJSONObject(index)));
        }
        try { return new TextLines(lines); }
        catch (IllegalArgumentException error) { throw new JSONException("文字定位结果无效"); }
    }

    JSONObject toJson() throws JSONException {
        JSONArray entries = new JSONArray();
        for (TextLine line : lines) entries.put(line.toJson());
        return new JSONObject().put("lines", entries);
    }
}
