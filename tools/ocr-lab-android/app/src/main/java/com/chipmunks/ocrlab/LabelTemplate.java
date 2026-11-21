package com.chipmunks.ocrlab;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.Arrays;
import java.util.Collections;
import java.util.EnumMap;
import java.util.EnumSet;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;

final class LabelTemplate {
    static final String GENERAL_ID = "general11";
    static final String COMPACT_ID = "compact4";
    final String id;
    final String name;
    final String supplier;
    final Set<LabelFields.Field> selected;
    final Map<LabelFields.Field, String> hints;
    final String sampleImageName;
    final Map<LabelFields.Field, TemplateAnnotation> annotations;

    LabelTemplate(String id, String name, String supplier, EnumSet<LabelFields.Field> selected,
                  Map<LabelFields.Field, String> hints) {
        this(id, name, supplier, selected, hints, "", Collections.emptyMap());
    }

    LabelTemplate(String id, String name, String supplier, EnumSet<LabelFields.Field> selected,
                  Map<LabelFields.Field, String> hints, String sampleImageName,
                  Map<LabelFields.Field, TemplateAnnotation> annotations) {
        if (id == null || !id.matches("[A-Za-z0-9_-]{1,80}")) throw new IllegalArgumentException("模板标识无效");
        checkText(name, 60, false);
        checkText(supplier, 120, true);
        if (selected == null || selected.isEmpty()) throw new IllegalArgumentException("请至少选择一个字段");
        this.id = id;
        this.name = name;
        this.supplier = supplier;
        this.selected = Collections.unmodifiableSet(EnumSet.copyOf(selected));
        EnumMap<LabelFields.Field, String> copiedHints = new EnumMap<>(LabelFields.Field.class);
        if (hints == null) throw new IllegalArgumentException("字段提示无效");
        for (Map.Entry<LabelFields.Field, String> entry : hints.entrySet()) {
            if (!selected.contains(entry.getKey())) throw new IllegalArgumentException("提示只能用于已选字段");
            checkText(entry.getValue(), 256, true);
            if (!entry.getValue().isEmpty()) copiedHints.put(entry.getKey(), entry.getValue());
        }
        this.hints = Collections.unmodifiableMap(copiedHints);
        if (annotations == null || sampleImageName == null) throw new IllegalArgumentException("样图标注无效");
        EnumMap<LabelFields.Field, TemplateAnnotation> copiedAnnotations = new EnumMap<>(LabelFields.Field.class);
        for (Map.Entry<LabelFields.Field, TemplateAnnotation> entry : annotations.entrySet()) {
            if (!selected.contains(entry.getKey()) || entry.getValue() == null) {
                throw new IllegalArgumentException("标注只能用于已选字段");
            }
            for (TemplateAnnotation existing : copiedAnnotations.values()) if (existing.overlaps(entry.getValue())) {
                throw new IllegalArgumentException("同一文字内容不能重复指定字段，请先拆分或移除冲突标注");
            }
            copiedAnnotations.put(entry.getKey(), entry.getValue());
        }
        if (copiedAnnotations.isEmpty() ? !sampleImageName.isEmpty() : !validSampleImageName(sampleImageName)) {
            throw new IllegalArgumentException("样图与字段标注不匹配");
        }
        this.sampleImageName = sampleImageName;
        this.annotations = Collections.unmodifiableMap(copiedAnnotations);
    }
    EnumSet<LabelFields.Field> selectedFields() { return EnumSet.copyOf(selected); }
    boolean isBuiltin() { return GENERAL_ID.equals(id) || COMPACT_ID.equals(id); }
    static List<LabelTemplate> builtins() {
        return Collections.unmodifiableList(Arrays.asList(
                new LabelTemplate(GENERAL_ID, "通用 11 字段", "", EnumSet.allOf(LabelFields.Field.class), Collections.emptyMap()),
                new LabelTemplate(COMPACT_ID, "精简 4 字段", "", EnumSet.of(LabelFields.Field.MODEL,
                        LabelFields.Field.BATCH, LabelFields.Field.QUANTITY, LabelFields.Field.DATE_CODE), Collections.emptyMap())));
    }
    JSONObject toJson() throws JSONException {
        JSONObject json = new JSONObject().put("id", id).put("name", name).put("supplier", supplier);
        JSONArray fields = new JSONArray();
        JSONObject descriptions = new JSONObject();
        for (LabelFields.Field field : selected) {
            fields.put(field.key);
            if (hints.containsKey(field)) descriptions.put(field.key, hints.get(field));
        }
        json.put("selected", fields).put("hints", descriptions);
        if (!annotations.isEmpty()) {
            JSONObject marked = new JSONObject();
            for (Map.Entry<LabelFields.Field, TemplateAnnotation> entry : annotations.entrySet()) {
                marked.put(entry.getKey().key, entry.getValue().toJson());
            }
            json.put("sampleImageName", sampleImageName).put("annotations", marked);
        }
        return json;
    }
    static LabelTemplate fromJson(JSONObject json) throws JSONException {
        try {
            checkKeys(json, "id", "name", "supplier", "selected", "hints", "sampleImageName", "annotations");
            Object id = json.get("id"), name = json.get("name"), supplier = json.get("supplier");
            if (!(id instanceof String) || !(name instanceof String) || !(supplier instanceof String)) throw new IllegalArgumentException();
            JSONArray fields = json.getJSONArray("selected");
            EnumSet<LabelFields.Field> selected = EnumSet.noneOf(LabelFields.Field.class);
            for (int index = 0; index < fields.length(); index++) {
                Object key = fields.get(index);
                if (!(key instanceof String) || !selected.add(LabelFields.Field.fromKey((String) key))) throw new IllegalArgumentException();
            }
            JSONObject descriptions = json.getJSONObject("hints");
            EnumMap<LabelFields.Field, String> hints = new EnumMap<>(LabelFields.Field.class);
            Iterator<String> keys = descriptions.keys();
            while (keys.hasNext()) {
                String key = keys.next();
                Object hint = descriptions.get(key);
                if (!(hint instanceof String)) throw new IllegalArgumentException();
                hints.put(LabelFields.Field.fromKey(key), (String) hint);
            }
            String sampleName = "";
            EnumMap<LabelFields.Field, TemplateAnnotation> annotations = new EnumMap<>(LabelFields.Field.class);
            if (json.has("sampleImageName") || json.has("annotations")) {
                Object storedName = json.get("sampleImageName");
                if (!(storedName instanceof String)) throw new IllegalArgumentException();
                sampleName = (String) storedName;
                JSONObject marked = json.getJSONObject("annotations");
                Iterator<String> fieldsWithAnnotations = marked.keys();
                while (fieldsWithAnnotations.hasNext()) {
                    String key = fieldsWithAnnotations.next();
                    annotations.put(LabelFields.Field.fromKey(key), TemplateAnnotation.fromJson(marked.getJSONObject(key)));
                }
            }
            return new LabelTemplate((String) id, (String) name, (String) supplier, selected, hints, sampleName, annotations);
        } catch (IllegalArgumentException error) { throw new JSONException("模板内容无效"); }
    }
    static LabelTemplate fromJson(String json) throws JSONException { return fromJson(StrictJson.object(json)); }
    static boolean validSampleImageName(String name) {
        return name != null && name.matches("template-sample-[0-9a-f]{64}\\.jpg");
    }
    static void checkKeys(JSONObject json, String... allowed) throws JSONException {
        Set<String> keys = new HashSet<>(Arrays.asList(allowed));
        Iterator<String> iterator = json.keys();
        while (iterator.hasNext()) if (!keys.contains(iterator.next())) throw new JSONException("JSON 字段无效");
    }
    private static void checkText(String text, int maxLength, boolean allowEmpty) {
        if (text == null || text.length() > maxLength || StrictJson.hasControls(text)
                || (!allowEmpty && text.trim().isEmpty())) throw new IllegalArgumentException("模板文本为空、过长或包含控制字符");
    }
}
