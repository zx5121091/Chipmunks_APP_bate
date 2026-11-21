package com.chipmunks.ocrlab;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.math.BigDecimal;
import java.util.HashSet;
import java.util.Set;

/** RFC 8259 parser: Android JSONTokener also accepts non-JSON and duplicate keys. */
final class StrictJson {
    private final String source;
    private int cursor;
    private StrictJson(String source) { this.source = source; }
    static JSONObject object(String source) throws JSONException {
        if (source == null) throw invalid();
        StrictJson parser = new StrictJson(source);
        Object result = parser.value(0);
        parser.space();
        if (!(result instanceof JSONObject) || parser.cursor != source.length()) throw invalid();
        return (JSONObject) result;
    }
    static boolean hasControls(String text) {
        for (int i = 0; i < text.length(); i++) if (Character.isISOControl(text.charAt(i))) return true;
        return false;
    }
    private static JSONException invalid() { return new JSONException("JSON 格式无效"); }
    private void space() {
        while (cursor < source.length() && " \t\r\n".indexOf(source.charAt(cursor)) >= 0) cursor++;
    }
    private boolean take(char c) {
        space();
        if (cursor < source.length() && source.charAt(cursor) == c) { cursor++; return true; }
        return false;
    }
    private Object value(int depth) throws JSONException {
        if (depth > 16) throw invalid();
        space();
        if (cursor >= source.length()) throw invalid();
        char c = source.charAt(cursor);
        if (c == '"') return string();
        if (c == '{') {
            cursor++;
            JSONObject object = new JSONObject();
            Set<String> keys = new HashSet<>();
            if (take('}')) return object;
            do {
                space();
                if (cursor >= source.length() || source.charAt(cursor) != '"') throw invalid();
                String key = string();
                if (!keys.add(key) || !take(':')) throw invalid();
                object.put(key, value(depth + 1));
                if (take('}')) return object;
            } while (take(','));
            throw invalid();
        }
        if (c == '[') {
            cursor++;
            JSONArray array = new JSONArray();
            if (take(']')) return array;
            do {
                array.put(value(depth + 1));
                if (take(']')) return array;
            } while (take(','));
            throw invalid();
        }
        for (String literal : new String[] {"null", "true", "false"}) {
            if (source.startsWith(literal, cursor)) {
                cursor += literal.length();
                return literal.equals("null") ? JSONObject.NULL : Boolean.valueOf(literal);
            }
        }
        int start = cursor;
        while (cursor < source.length() && " \t\r\n,]}".indexOf(source.charAt(cursor)) < 0) cursor++;
        String number = source.substring(start, cursor);
        if (!number.matches("-?(0|[1-9][0-9]*)(\\.[0-9]+)?([eE][+-]?[0-9]+)?") || number.length() > 128) throw invalid();
        try { return new BigDecimal(number); } catch (NumberFormatException error) { throw invalid(); }
    }
    private String string() throws JSONException {
        if (source.charAt(cursor++) != '"') throw invalid();
        StringBuilder result = new StringBuilder();
        boolean ended = false;
        while (cursor < source.length()) {
            char c = source.charAt(cursor++);
            if (c == '"') { ended = true; break; }
            if (c == '\\') {
                if (cursor >= source.length()) throw invalid();
                char escape = source.charAt(cursor++);
                switch (escape) {
                    case '"': case '\\': case '/': c = escape; break;
                    case 'b': c = '\b'; break;
                    case 'f': c = '\f'; break;
                    case 'n': c = '\n'; break;
                    case 'r': c = '\r'; break;
                    case 't': c = '\t'; break;
                    case 'u':
                        if (cursor + 4 > source.length()) throw invalid();
                        String hex = source.substring(cursor, cursor + 4);
                        if (!hex.matches("[0-9a-fA-F]{4}")) throw invalid();
                        c = (char) Integer.parseInt(hex, 16); cursor += 4; break;
                    default: throw invalid();
                }
            } else if (c < 0x20) throw invalid();
            result.append(c);
        }
        if (!ended) throw invalid();
        String text = result.toString();
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (Character.isHighSurrogate(c)) {
                if (++i >= text.length() || !Character.isLowSurrogate(text.charAt(i))) throw invalid();
            } else if (Character.isLowSurrogate(c)) throw invalid();
        }
        return text;
    }
}
