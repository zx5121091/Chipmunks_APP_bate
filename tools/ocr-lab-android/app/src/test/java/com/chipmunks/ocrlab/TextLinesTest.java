package com.chipmunks.ocrlab;

import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

import static org.junit.Assert.*;

public final class TextLinesTest {
    @Test public void roundTripsTextAndNormalizedCoordinates() throws Exception {
        TextLine line = new TextLine("D/C: 2606", 20, 700, 400, 790);
        TextLines result = TextLines.parseContent("{\"lines\":[" + line.toJson() + "]}");
        assertEquals(Arrays.asList(line), result.lines);
        assertEquals(result.lines, TextLines.parseContent(result.toJson().toString()).lines);
        assertTrue(line.contains(20, 700));
        assertTrue(line.contains(399, 789));
        assertFalse(line.contains(401, 750));
        assertFalse(line.contains(100, 699));
        assertTrue(TextLines.parseContent("{\"lines\":[]}").lines.isEmpty());
    }

    @Test public void copiesInputAndPreventsDuplicateBoxes() {
        TextLine line = new TextLine("A", 0, 0, 1000, 1000);
        List<TextLine> input = new ArrayList<>();
        input.add(line);
        TextLines copied = new TextLines(input);
        input.clear();
        assertEquals(1, copied.lines.size());
        try { copied.lines.clear(); fail(); } catch (UnsupportedOperationException expected) { /* expected */ }
        try { new TextLines(Arrays.asList(line, new TextLine("B", 0, 0, 1000, 1000))); fail(); }
        catch (IllegalArgumentException expected) { /* expected */ }
        input.add(null);
        try { new TextLines(input); fail(); } catch (IllegalArgumentException expected) { /* expected */ }
    }

    @Test public void rejectsIncorrectCloudShapeAndDuplicateKeys() throws Exception {
        String line = new TextLine("A", 0, 0, 100, 100).toJson().toString();
        for (String raw : new String[] {
                "{}", "{\"lines\":null}", "{\"lines\":{}}", "{\"lines\":[null]}",
                "{\"lines\":[],\"extra\":true}", "{\"lines\":[],\"lines\":[]}",
                "{\"lines\":[" + line + "," + line + "]}",
                "{\"lines\":[" + line.substring(0, line.length() - 1) + ",\"text\":\"B\"}]}",
                "{\"lines\":[" + line.substring(0, line.length() - 1) + ",\"extra\":1}]}"
        }) invalid(raw);
        for (Object value : new Object[] {"20", 0.5, JSONObject.NULL, true, -1, 1001}) {
            JSONObject bad = new TextLine("A", 0, 0, 100, 100).toJson().put("left", value);
            invalid("{\"lines\":[" + bad + "]}");
        }
        JSONObject noArea = new TextLine("A", 0, 0, 100, 100).toJson().put("right", 0);
        invalid("{\"lines\":[" + noArea + "]}");
        JSONObject wrongText = new TextLine("A", 0, 0, 100, 100).toJson().put("text", 12);
        invalid("{\"lines\":[" + wrongText + "]}");
    }

    @Test public void rejectsInvalidLineTextAndBounds() {
        for (String text : new String[] {null, "", "  ", "A\nB", "A\u007f", repeat('a', 257)}) {
            try { new TextLine(text, 0, 0, 100, 100); fail(); }
            catch (IllegalArgumentException expected) { /* expected */ }
        }
        for (int[] box : new int[][] {{-1,0,100,100}, {0,-1,100,100}, {0,0,1001,100},
                {0,0,100,1001}, {50,0,50,10}, {0,50,10,50}, {100,0,50,10}}) {
            try { new TextLine("A", box[0], box[1], box[2], box[3]); fail(); }
            catch (IllegalArgumentException expected) { /* expected */ }
        }
    }

    @Test public void enforcesLineCountAndPayloadLimits() throws Exception {
        List<TextLine> maximum = new ArrayList<>();
        for (int i = 0; i < TextLines.MAX_LINES; i++) maximum.add(new TextLine("A", 0, i, 100, i + 1));
        TextLines accepted = new TextLines(maximum);
        assertEquals(80, TextLines.parseContent(accepted.toJson().toString()).lines.size());
        maximum.add(new TextLine("A", 0, 100, 100, 101));
        try { new TextLines(maximum); fail(); } catch (IllegalArgumentException expected) { /* expected */ }
        org.json.JSONArray array = new org.json.JSONArray();
        for (TextLine line : maximum) array.put(line.toJson());
        invalid(new JSONObject().put("lines", array).toString());
        invalid("{\"lines\":[]}" + repeat(' ', 65536));
    }

    private static void invalid(String raw) {
        try { TextLines.parseContent(raw); fail("Expected invalid cloud result"); }
        catch (JSONException expected) { /* expected */ }
    }

    private static String repeat(char character, int count) {
        char[] chars = new char[count];
        Arrays.fill(chars, character);
        return new String(chars);
    }
}
