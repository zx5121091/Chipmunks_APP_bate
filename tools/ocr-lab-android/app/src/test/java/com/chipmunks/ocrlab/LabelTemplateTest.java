package com.chipmunks.ocrlab;

import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

import java.util.Collections;
import java.util.EnumMap;
import java.util.EnumSet;

import static org.junit.Assert.*;

public final class LabelTemplateTest {
    @Test public void builtinsHaveElevenAndFourCorrectFields() {
        assertEquals(2, LabelTemplate.builtins().size());
        assertEquals(11, LabelTemplate.builtins().get(0).selected.size());
        LabelTemplate compact = LabelTemplate.builtins().get(1);
        assertEquals(EnumSet.of(LabelFields.Field.MODEL, LabelFields.Field.BATCH, LabelFields.Field.QUANTITY,
                LabelFields.Field.DATE_CODE), compact.selected);
        assertTrue(compact.isBuiltin());
    }
    @Test public void customTemplateRoundTripsAndCopiesMutableInputs() throws Exception {
        EnumSet<LabelFields.Field> selected = EnumSet.of(LabelFields.Field.MODEL, LabelFields.Field.DATE_CODE);
        EnumMap<LabelFields.Field,String> hints = new EnumMap<>(LabelFields.Field.class);
        hints.put(LabelFields.Field.DATE_CODE, "标签右下角 D/C");
        LabelTemplate original = new LabelTemplate("supplier_a", "供应商 A", "某某公司", selected, hints);
        selected.clear(); hints.clear();
        LabelTemplate copy = LabelTemplate.fromJson(original.toJson().toString());
        assertEquals("supplier_a", copy.id);
        assertEquals(original.selected, copy.selected);
        assertEquals("标签右下角 D/C", copy.hints.get(LabelFields.Field.DATE_CODE));
        copy.selectedFields().clear();
        assertEquals(2, copy.selected.size());
        assertFalse(copy.isBuiltin());
        try { copy.selected.clear(); fail(); } catch (UnsupportedOperationException expected) { /* expected */ }
    }
    @Test public void rejectsInvalidTemplateTextAndHintAssignments() {
        for (String name : new String[] {"", " ", "A\nB", repeat('A',61)}) invalid(name, "", Collections.emptyMap());
        invalid("A", repeat('S',121), Collections.emptyMap());
        EnumMap<LabelFields.Field,String> hints = new EnumMap<>(LabelFields.Field.class);
        hints.put(LabelFields.Field.MODEL, repeat('h',257)); invalid("A", "", hints);
        hints.put(LabelFields.Field.MODEL, "hint\u007f"); invalid("A", "", hints);
        hints.clear(); hints.put(LabelFields.Field.BATCH, "LOT"); invalid("A", "", hints);
    }
    @Test public void rejectsDuplicatesUnknownFieldsAndUnsafeStoredTypes() throws Exception {
        String valid = new LabelTemplate("custom", "A", "", EnumSet.of(LabelFields.Field.MODEL), Collections.emptyMap()).toJson().toString();
        for (String raw : new String[] {valid.replace("\"selected\":[\"model\"]", "\"selected\":[\"model\",\"model\"]"),
                valid.substring(0,valid.length()-1)+",\"unexpected\":1}",
                "{\"id\":\"a\",\"id\":\"b\",\"name\":\"A\",\"supplier\":\"\",\"selected\":[\"model\"],\"hints\":{}}"}) {
            try { LabelTemplate.fromJson(raw); fail(); } catch (JSONException expected) { /* expected */ }
        }
        JSONObject wrong = new JSONObject(valid).put("name", 5);
        try { LabelTemplate.fromJson(wrong); fail(); } catch (JSONException expected) { /* expected */ }
    }
    @Test public void limitsCustomTemplatesAndProtectsBuiltinAndDuplicateIds() {
        java.util.List<LabelTemplate> custom = new java.util.ArrayList<>();
        for (int i=0;i<20;i++) custom.add(new LabelTemplate("custom_"+i,"A","",EnumSet.of(LabelFields.Field.MODEL),Collections.emptyMap()));
        TemplateStore.validateCustomTemplates(custom);
        custom.add(new LabelTemplate("custom_20","A","",EnumSet.of(LabelFields.Field.MODEL),Collections.emptyMap()));
        try { TemplateStore.validateCustomTemplates(custom); fail(); } catch (IllegalArgumentException expected) { /* expected */ }
        custom.clear(); custom.add(LabelTemplate.builtins().get(0));
        try { TemplateStore.validateCustomTemplates(custom); fail(); } catch (IllegalArgumentException expected) { /* expected */ }
        custom.clear();
        LabelTemplate duplicate=new LabelTemplate("same","A","",EnumSet.of(LabelFields.Field.MODEL),Collections.emptyMap());
        custom.add(duplicate); custom.add(duplicate);
        try { TemplateStore.validateCustomTemplates(custom); fail(); } catch (IllegalArgumentException expected) { /* expected */ }
    }
    @Test public void annotatedTemplateRoundTripsWithoutChangingOldTemplateFormat() throws Exception {
        LabelTemplate old = new LabelTemplate("custom", "A", "", EnumSet.of(LabelFields.Field.MODEL), Collections.emptyMap());
        assertEquals(5, old.toJson().length());
        LabelTemplate oldRead = LabelTemplate.fromJson(old.toJson().toString());
        assertEquals("", oldRead.sampleImageName);
        assertTrue(oldRead.annotations.isEmpty());
        EnumMap<LabelFields.Field, TemplateAnnotation> annotations = new EnumMap<>(LabelFields.Field.class);
        TextLine line = new TextLine("P/N: DVC1110-22", 100, 200, 800, 280);
        annotations.put(LabelFields.Field.MODEL, new TemplateAnnotation(line));
        LabelTemplate original = annotated(annotations);
        annotations.clear();
        LabelTemplate restored = LabelTemplate.fromJson(original.toJson().toString());
        assertEquals(sampleName(), restored.sampleImageName);
        assertEquals(line, restored.annotations.get(LabelFields.Field.MODEL).line);
        assertEquals(7, restored.toJson().length());
        try { restored.annotations.clear(); fail(); } catch (UnsupportedOperationException expected) { /* expected */ }
    }
    @Test public void rejectsAnnotationForUnselectedFieldAndAmbiguousLineAssignments() {
        EnumMap<LabelFields.Field, TemplateAnnotation> annotations = new EnumMap<>(LabelFields.Field.class);
        TemplateAnnotation line = new TemplateAnnotation(new TextLine("A", 0, 0, 100, 100));
        annotations.put(LabelFields.Field.BATCH, line);
        try { annotated(annotations); fail(); } catch (IllegalArgumentException expected) { /* expected */ }
        annotations.clear(); annotations.put(LabelFields.Field.MODEL, line);
        annotations.put(LabelFields.Field.DATE_CODE, new TemplateAnnotation(new TextLine("B", 0, 0, 100, 100)));
        try { annotated(annotations); fail(); } catch (IllegalArgumentException expected) { /* expected */ }
        annotations.clear(); annotations.put(LabelFields.Field.MODEL, null);
        try { annotated(annotations); fail(); } catch (IllegalArgumentException expected) { /* expected */ }
    }
    @Test public void rejectsUnsafeOrInconsistentImageReferences() throws Exception {
        EnumMap<LabelFields.Field, TemplateAnnotation> annotations = new EnumMap<>(LabelFields.Field.class);
        annotations.put(LabelFields.Field.MODEL, new TemplateAnnotation(new TextLine("A", 0, 0, 100, 100)));
        for (String image : new String[] {"", "../sample.jpg", "template-sample-a.jpg", sampleName().toUpperCase()}) {
            try { new LabelTemplate("custom", "A", "", EnumSet.of(LabelFields.Field.MODEL), Collections.emptyMap(), image, annotations); fail(); }
            catch (IllegalArgumentException expected) { /* expected */ }
        }
        try { new LabelTemplate("custom", "A", "", EnumSet.of(LabelFields.Field.MODEL), Collections.emptyMap(), sampleName(), Collections.emptyMap()); fail(); }
        catch (IllegalArgumentException expected) { /* expected */ }
        JSONObject valid = annotated(annotations).toJson();
        for (String missing : new String[] {"sampleImageName", "annotations"}) {
            JSONObject invalid = new JSONObject(valid.toString()); invalid.remove(missing);
            try { LabelTemplate.fromJson(invalid); fail(); } catch (JSONException expected) { /* expected */ }
        }
        valid.getJSONObject("annotations").put("unknown", annotations.get(LabelFields.Field.MODEL).toJson());
        try { LabelTemplate.fromJson(valid); fail(); } catch (JSONException expected) { /* expected */ }
    }
    @Test public void splitLineCanMapDifferentPartsToDifferentFieldsAndRoundTrip() throws Exception {
        TextLine source = new TextLine("MODEL_A/LOT_B", 100, 200, 900, 260);
        EnumMap<LabelFields.Field, TemplateAnnotation> annotations = new EnumMap<>(LabelFields.Field.class);
        annotations.put(LabelFields.Field.MODEL, new TemplateAnnotation(TextLineSelection.of(source, "/", 0)));
        annotations.put(LabelFields.Field.BATCH, new TemplateAnnotation(TextLineSelection.of(source, "/", 1)));
        LabelTemplate template = new LabelTemplate("split", "分段标签", "", EnumSet.of(LabelFields.Field.MODEL, LabelFields.Field.BATCH),
                Collections.emptyMap(), sampleName(), annotations);
        LabelTemplate read = LabelTemplate.fromJson(template.toJson().toString());
        assertEquals("MODEL_A", read.annotations.get(LabelFields.Field.MODEL).line.text);
        assertEquals("LOT_B", read.annotations.get(LabelFields.Field.BATCH).line.text);
        assertEquals(1, read.annotations.get(LabelFields.Field.BATCH).selection.partIndex);
        assertEquals(source, read.annotations.get(LabelFields.Field.BATCH).sourceLine());
        annotations.put(LabelFields.Field.BATCH, new TemplateAnnotation(source));
        try {
            new LabelTemplate("split", "分段标签", "", EnumSet.of(LabelFields.Field.MODEL, LabelFields.Field.BATCH),
                    Collections.emptyMap(), sampleName(), annotations); fail();
        } catch (IllegalArgumentException expected) { /* whole-source and selected-part conflict */ }
        annotations.put(LabelFields.Field.BATCH, new TemplateAnnotation(TextLineSelection.of(source, "/", 0)));
        try {
            new LabelTemplate("split", "分段标签", "", EnumSet.of(LabelFields.Field.MODEL, LabelFields.Field.BATCH),
                    Collections.emptyMap(), sampleName(), annotations); fail();
        } catch (IllegalArgumentException expected) { /* one part cannot mean two fields */ }
    }
    private static LabelTemplate annotated(java.util.Map<LabelFields.Field, TemplateAnnotation> annotations) {
        return new LabelTemplate("custom", "A", "", EnumSet.of(LabelFields.Field.MODEL, LabelFields.Field.DATE_CODE),
                Collections.emptyMap(), sampleName(), annotations);
    }
    private static String sampleName() { return "template-sample-" + repeat('a', 64) + ".jpg"; }
    private static void invalid(String name,String supplier,java.util.Map<LabelFields.Field,String> hints) {
        try { new LabelTemplate("custom",name,supplier,EnumSet.of(LabelFields.Field.MODEL),hints); fail(); }
        catch (IllegalArgumentException expected) { /* expected */ }
    }
    private static String repeat(char character,int count) {
        char[] chars=new char[count]; java.util.Arrays.fill(chars,character); return new String(chars);
    }
}
