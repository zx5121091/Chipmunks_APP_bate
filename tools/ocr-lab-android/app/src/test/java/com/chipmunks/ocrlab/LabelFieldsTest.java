package com.chipmunks.ocrlab;

import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

import java.util.EnumSet;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

public final class LabelFieldsTest {
    @Test public void preservesExactCodesAndSeparatesDateCodeFromProductionDate() throws Exception {
        LabelFields fields = LabelFields.parseCloud("{\"model\":\"MOT3114G\",\"boxNo\":\"0005\",\"dateCode\":\"2644\",\"productionDate\":null,\"quantity\":\"5000\"}",
                EnumSet.of(LabelFields.Field.MODEL, LabelFields.Field.BOX_NO, LabelFields.Field.DATE_CODE,
                        LabelFields.Field.PRODUCTION_DATE, LabelFields.Field.QUANTITY));
        assertEquals("0005", fields.text(LabelFields.Field.BOX_NO));
        assertEquals("2644", fields.text(LabelFields.Field.DATE_CODE));
        assertTrue(fields.values.isNull("productionDate"));
        assertTrue(fields.values.isNull("traceNo"));
        assertEquals(5000, fields.values.get("quantity"));
        assertEquals(4, fields.fieldCount());
    }
    @Test public void normalizesOnlyTheSelectedQuantityToLocalInteger() throws Exception {
        LabelFields fields = LabelFields.parseCloud("{\"quantity\":\"0005\"}", EnumSet.of(LabelFields.Field.QUANTITY));
        assertEquals(5, fields.values.get("quantity"));
        assertTrue(fields.invalid.isEmpty());
        assertEquals(LabelFields.Field.values().length, fields.values.length());
    }
    @Test public void rejectsUnsafeTypesNumbersAndWholeInvalidResults() {
        for (String quantity : new String[] {"5", "true", "[]", "{}", "\"5 PCS\"", "\"-5\"", "\"5.0\"", "\"2147483648\""}) {
            rejects("{\"quantity\":" + quantity + "}", EnumSet.of(LabelFields.Field.QUANTITY));
        }
        for (String value : new String[] {"5", "true", "[]", "{}"}) {
            rejects("{\"model\":" + value + "}", EnumSet.of(LabelFields.Field.MODEL));
        }
    }
    @Test public void rejectsDuplicatesUnknownMissingNestedTrailingAndControls() {
        EnumSet<LabelFields.Field> selected = EnumSet.of(LabelFields.Field.MODEL);
        for (String raw : new String[] {
                "{\"model\":\"A\",\"model\":\"B\"}", "{\"model\":\"A\",\"other\":null}",
                "{\"model\":\"A\",\"batch\":null}", "{}", "{\"model\":{\"model\":\"A\"}}",
                "{\"model\":\"A\"} {}", "```json\n{\"model\":\"A\"}\n```", "{'model':'A'}",
                "{\"model\":\"A\\nB\"}", "{\"model\":\"A\\u007fB\"}", "{\"model\":\" A\"}",
                "{\"model\":\"\"}", "{\"model\":0005}", "{\"model\":\"\\ud800\"}", "{\"model\":\"A\",}"}) {
            rejects(raw, selected);
        }
    }
    @Test public void acceptsNullAndIntegerLimits() throws Exception {
        assertEquals(0, LabelFields.parseCloud("{\"quantity\":\"0\"}", EnumSet.of(LabelFields.Field.QUANTITY)).values.get("quantity"));
        assertEquals(Integer.MAX_VALUE, LabelFields.parseCloud("{\"quantity\":\"2147483647\"}", EnumSet.of(LabelFields.Field.QUANTITY)).values.get("quantity"));
        assertEquals(0, LabelFields.parseCloud("{\"model\":null}", EnumSet.of(LabelFields.Field.MODEL)).fieldCount());
    }
    @Test public void editValidationKeepsCodeZerosAndNulls() {
        assertEquals(JSONObject.NULL, LabelFields.validateEdit(LabelFields.Field.BATCH, " "));
        assertEquals("0005", LabelFields.validateEdit(LabelFields.Field.BOX_NO, "0005"));
        assertEquals("2644", LabelFields.validateEdit(LabelFields.Field.DATE_CODE, "2644"));
        assertEquals(5000, LabelFields.validateEdit(LabelFields.Field.QUANTITY, "5000"));
        for (String quantity : new String[] {"1.5", "-1", "2147483648", "5 PCS"}) {
            try { LabelFields.validateEdit(LabelFields.Field.QUANTITY, quantity); fail(); }
            catch (IllegalArgumentException expected) { /* expected */ }
        }
    }
    private static void rejects(String raw, EnumSet<LabelFields.Field> selected) {
        try { LabelFields.parseCloud(raw, selected); fail("Accepted invalid cloud fields"); }
        catch (JSONException expected) { /* expected */ }
    }
}
