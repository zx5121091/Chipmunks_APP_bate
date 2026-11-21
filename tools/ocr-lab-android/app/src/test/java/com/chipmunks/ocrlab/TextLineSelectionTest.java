package com.chipmunks.ocrlab;

import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

import java.util.List;

import static org.junit.Assert.*;

public final class TextLineSelectionTest {
    @Test public void splitsLiteralDelimiterAndKeepsTrimmedPartAndOriginalPositions() {
        TextLine source = new TextLine(" A || B || C ", 100, 200, 900, 260);
        List<TextLineSelection> parts = TextLineSelection.split(source, "||");
        assertEquals(3, parts.size());
        assertEquals("A", parts.get(0).line.text);
        assertEquals("B", parts.get(1).line.text);
        assertEquals("C", parts.get(2).line.text);
        assertSame(source, parts.get(1).sourceLine);
        assertEquals("||", parts.get(1).delimiter);
        assertEquals(1, parts.get(1).partIndex);
        assertEquals(3, parts.get(1).partCount);
        assertEquals(200, parts.get(1).line.top);
        assertEquals(260, parts.get(1).line.bottom);
        assertTrue(parts.get(0).line.left > source.left);
        assertTrue(parts.get(0).line.right < parts.get(1).line.left);
        assertTrue(parts.get(2).line.right < source.right);
        try { parts.clear(); fail(); } catch (UnsupportedOperationException expected) { /* immutable */ }
    }

    @Test public void preservesEmptySegmentIndexesWithoutOfferingThemAsValues() {
        TextLine source = new TextLine("/ A // B /", 0, 100, 1000, 150);
        List<TextLineSelection> parts = TextLineSelection.split(source, "/");
        assertEquals(2, parts.size());
        assertEquals(1, parts.get(0).partIndex);
        assertEquals(3, parts.get(1).partIndex);
        assertEquals(5, parts.get(1).partCount);
        assertEquals("B", TextLineSelection.of(source, "/", 3).line.text);
        for (int index : new int[] {-1, 0, 2, 4, 5}) {
            try { TextLineSelection.of(source, "/", index); fail(); }
            catch (IllegalArgumentException expected) { /* out-of-bounds or blank */ }
        }
    }

    @Test public void estimatesBoxesByCodePointsAndPreservesSupplementaryCharacters() {
        TextLine source = new TextLine("🙂/B", 100, 200, 1000, 260);
        List<TextLineSelection> parts = TextLineSelection.split(source, "/");
        assertEquals("🙂", parts.get(0).line.text);
        assertEquals(100, parts.get(0).line.left);
        assertEquals(400, parts.get(0).line.right);
        assertEquals(700, parts.get(1).line.left);
        assertEquals(1000, parts.get(1).line.right);
        TextLine emojiSeparator = new TextLine("甲🙂乙🙂丙", 0, 0, 1000, 100);
        assertEquals("乙", TextLineSelection.of(emojiSeparator, "🙂", 1).line.text);
        TextLine unicodeSpace = new TextLine("\u3000甲\u00a0/\u2003乙\u3000", 0, 0, 1000, 100);
        assertEquals("甲", TextLineSelection.of(unicodeSpace, "/", 0).line.text);
        assertEquals("乙", TextLineSelection.of(unicodeSpace, "/", 1).line.text);
    }

    @Test public void rejectsMissingInvalidOrEmptySelections() {
        TextLine source = new TextLine("A/B", 0, 0, 1000, 100);
        for (String delimiter : new String[] {null, "", "-", "\n", "a\u007f", "123456789", "\ud83d", "\ude42"}) {
            try { TextLineSelection.split(source, delimiter); fail(); }
            catch (IllegalArgumentException expected) { /* invalid */ }
        }
        try { TextLineSelection.split(null, "/"); fail(); }
        catch (IllegalArgumentException expected) { /* invalid source */ }
        try { TextLineSelection.split(new TextLine("/ /", 0, 0, 1000, 100), "/"); fail(); }
        catch (IllegalArgumentException expected) { /* no nonempty parts */ }
    }

    @Test public void serializesLegacyLinesUnchangedAndSegmentRulesWithProvenance() throws Exception {
        TextLine source = new TextLine("A/B", 0, 0, 900, 100);
        TemplateAnnotation legacy = new TemplateAnnotation(source);
        assertEquals(5, legacy.toJson().length());
        TemplateAnnotation oldRead = TemplateAnnotation.fromJson(legacy.toJson());
        assertNull(oldRead.selection);
        assertEquals(source, oldRead.line);
        TemplateAnnotation annotation = new TemplateAnnotation(TextLineSelection.of(source, "/", 1));
        JSONObject json = annotation.toJson();
        assertEquals(6, json.length());
        JSONObject rule = json.getJSONObject("selection");
        assertEquals(3, rule.length());
        assertEquals("/", rule.getString("delimiter"));
        assertEquals(1, rule.getInt("partIndex"));
        assertEquals("A/B", rule.getJSONObject("sourceLine").getString("text"));
        TemplateAnnotation copy = TemplateAnnotation.fromJson(json);
        assertEquals("B", copy.line.text);
        assertEquals(annotation.line, copy.line);
        assertEquals(source, copy.sourceLine());
        assertEquals(2, copy.selection.partCount);
    }

    @Test public void rejectsTamperedSelectedTextBoundsAndSplitRules() throws Exception {
        TemplateAnnotation annotation = new TemplateAnnotation(TextLineSelection.of(new TextLine("A/B", 0, 0, 900, 100), "/", 0));
        for (String key : new String[] {"text", "left", "right", "extra"}) {
            JSONObject invalid = annotation.toJson();
            invalid.put(key, key.equals("text") ? "B" : 1);
            invalidAnnotation(invalid);
        }
        for (Object index : new Object[] {"0", 0.5, -1, 2, JSONObject.NULL, true}) {
            JSONObject invalid = annotation.toJson();
            invalid.getJSONObject("selection").put("partIndex", index);
            invalidAnnotation(invalid);
        }
        for (String missing : new String[] {"sourceLine", "delimiter", "partIndex"}) {
            JSONObject invalid = annotation.toJson();
            invalid.getJSONObject("selection").remove(missing);
            invalidAnnotation(invalid);
        }
        JSONObject invalid = annotation.toJson();
        invalid.getJSONObject("selection").put("partCount", 2);
        invalidAnnotation(invalid);
        invalid = annotation.toJson(); invalid.put("selection", JSONObject.NULL); invalidAnnotation(invalid);
    }

    @Test public void sameSourceDifferentPartsDoNotConflictButWholeLineAndOverlappingPartsDo() {
        TextLine source = new TextLine("A/B/C", 0, 0, 900, 100);
        TemplateAnnotation a = new TemplateAnnotation(TextLineSelection.of(source, "/", 0));
        TemplateAnnotation b = new TemplateAnnotation(TextLineSelection.of(source, "/", 1));
        TemplateAnnotation broad = new TemplateAnnotation(TextLineSelection.of(source, "B/", 0));
        TemplateAnnotation whole = new TemplateAnnotation(source);
        assertFalse(a.overlaps(b)); assertFalse(b.overlaps(a));
        assertTrue(a.overlaps(a)); assertTrue(a.overlaps(broad));
        assertTrue(whole.overlaps(a)); assertTrue(a.overlaps(whole));
        assertFalse(a.overlaps(null));
        TemplateAnnotation otherLine = new TemplateAnnotation(new TextLine("other", 0, 101, 900, 150));
        assertFalse(a.overlaps(otherLine));
    }

    @Test public void roundedSubBoxesDoNotCreateFalseConflictsOnNarrowSourceBoxes() {
        TextLine source = new TextLine("A/B", 10, 0, 11, 10);
        TemplateAnnotation a = new TemplateAnnotation(TextLineSelection.of(source, "/", 0));
        TemplateAnnotation b = new TemplateAnnotation(TextLineSelection.of(source, "/", 1));
        assertEquals(a.line.boxKey(), b.line.boxKey());
        assertFalse(a.overlaps(b));
    }

    private static void invalidAnnotation(JSONObject json) {
        try { TemplateAnnotation.fromJson(json); fail("Expected invalid annotation"); }
        catch (JSONException expected) { /* strict persisted representation */ }
    }
}
