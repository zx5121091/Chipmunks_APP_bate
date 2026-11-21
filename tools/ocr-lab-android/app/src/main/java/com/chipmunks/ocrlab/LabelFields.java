package com.chipmunks.ocrlab;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.Collections;
import java.util.EnumSet;
import java.util.Iterator;
import java.util.List;

final class LabelFields {
    private static final int MAX_VALUE_LENGTH = 256;

    enum Field {
        INVENTORY_CODE("inventoryCode", "存货编码"),
        MODEL("model", "型号"),
        MATERIAL_NAME("materialName", "物料名称"),
        VERSION("version", "版本号"),
        PACKAGE("package", "封装"),
        BATCH("batch", "批次"),
        QUANTITY("quantity", "数量"),
        DATE_CODE("dateCode", "日期代码"),
        PRODUCTION_DATE("productionDate", "生产日期"),
        TRACE_NO("traceNo", "追溯码"),
        BOX_NO("boxNo", "箱号");

        final String key;
        final String label;
        Field(String key, String label) { this.key = key; this.label = label; }
        static Field fromKey(String key) {
            for (Field field : values()) if (field.key.equals(key)) return field;
            throw new IllegalArgumentException("字段名称无效");
        }
    }

    final JSONObject values;
    final List<String> invalid;

    private LabelFields(JSONObject values) {
        this.values = values;
        this.invalid = Collections.emptyList();
    }

    static LabelFields parseCloud(String raw, EnumSet<Field> selected) throws JSONException {
        if (raw == null || raw.length() > 16384 || selected == null || selected.isEmpty()) {
            throw new JSONException("云端字段数据无效");
        }
        JSONObject parsed = StrictJson.object(raw);
        Iterator<String> keys = parsed.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            Field field;
            try { field = Field.fromKey(key); }
            catch (IllegalArgumentException error) { throw new JSONException("云端返回了未选择的字段"); }
            if (!selected.contains(field)) throw new JSONException("云端返回了未选择的字段");
        }
        JSONObject values = new JSONObject();
        for (Field field : Field.values()) {
            if (!selected.contains(field)) { values.put(field.key, JSONObject.NULL); continue; }
            if (!parsed.has(field.key)) throw new JSONException("云端返回的字段不完整");
            Object value = parsed.get(field.key);
            if (value == JSONObject.NULL) { values.put(field.key, JSONObject.NULL); continue; }
            if (!(value instanceof String)) throw new JSONException("云端字段类型无效");
            try {
                String text = (String) value;
                if (text.isEmpty() || !text.equals(text.trim())) throw new IllegalArgumentException();
                values.put(field.key, field == Field.QUANTITY ? parseQuantity(text) : validateText(text));
            } catch (IllegalArgumentException error) { throw new JSONException("云端字段值无效"); }
        }
        return new LabelFields(values);
    }

    String text(Field field) { return values.isNull(field.key) ? "" : values.optString(field.key, ""); }
    int fieldCount() {
        int count = 0;
        for (Field field : Field.values()) if (!values.isNull(field.key)) count++;
        return count;
    }
    static Object validateEdit(Field field, String value) {
        if (value == null || StrictJson.hasControls(value)) throw new IllegalArgumentException("字段值无效");
        String text = value.trim();
        if (text.isEmpty()) return JSONObject.NULL;
        return field == Field.QUANTITY ? parseQuantity(text) : validateText(text);
    }
    private static int parseQuantity(String value) {
        if (!value.matches("[0-9]{1,10}")) throw new IllegalArgumentException("数量必须为非负整数");
        try { return Integer.parseInt(value); }
        catch (NumberFormatException error) { throw new IllegalArgumentException("数量超出整数范围"); }
    }
    private static String validateText(String value) {
        if (value.length() > MAX_VALUE_LENGTH || StrictJson.hasControls(value)) {
            throw new IllegalArgumentException("字段必须为不超过 256 字的单行文本");
        }
        return value;
    }
}
