package com.chipmunks.ocrlab;

import org.json.JSONException;
import org.json.JSONObject;

/** A user-selected sample text line; the sample value is never a fixed extraction value. */
final class TemplateAnnotation {
    final TextLine line;
    final TextLineSelection selection;

    TemplateAnnotation(TextLine line) {
        if (line == null) throw new IllegalArgumentException("请选择样图上的文字行");
        this.line = line;
        this.selection = null;
    }

    TemplateAnnotation(TextLineSelection selection) {
        if (selection == null) throw new IllegalArgumentException("请选择要指定的分段");
        this.line = selection.line;
        this.selection = selection;
    }

    TextLine sourceLine() { return selection == null ? line : selection.sourceLine; }

    boolean overlaps(TemplateAnnotation other) {
        if (other == null) return false;
        TextLine source = sourceLine(), otherSource = other.sourceLine();
        if (source.boxKey().equals(otherSource.boxKey())) {
            if (selection == null || other.selection == null || !source.text.equals(otherSource.text)) return true;
            // Compare the original spans rather than rounded estimated boxes.
            return selection.startOffset < other.selection.endOffset && other.selection.startOffset < selection.endOffset;
        }
        return line.boxKey().equals(other.line.boxKey());
    }

    JSONObject toJson() throws JSONException {
        JSONObject json = line.toJson();
        if (selection != null) json.put("selection", selection.toJson());
        return json;
    }

    static TemplateAnnotation fromJson(JSONObject json) throws JSONException {
        LabelTemplate.checkKeys(json, "text", "left", "top", "right", "bottom", "selection");
        JSONObject selected = new JSONObject();
        for (String key : new String[] {"text", "left", "top", "right", "bottom"}) selected.put(key, json.get(key));
        TextLine line = TextLine.fromJson(selected);
        if (!json.has("selection")) return new TemplateAnnotation(line);
        TextLineSelection selection = TextLineSelection.fromJson(json.getJSONObject("selection"));
        if (!selection.line.equals(line)) throw new JSONException("分段与原文字行不一致");
        return new TemplateAnnotation(selection);
    }
}
