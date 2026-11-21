package com.chipmunks.ocrlab;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

import java.util.Collections;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.EnumMap;
import java.util.EnumSet;
import java.util.List;

import static org.junit.Assert.*;

public final class CloudLabelClientTest {
    private final LabelTemplate template = LabelTemplate.builtins().get(1);
    private final String fields = "{\"model\":\"0005-A\",\"batch\":null,\"quantity\":\"1250\",\"dateCode\":\"2644\"}";
    @Test public void schemaRequiresAllChosenNullableStringsAndNoExtraProperties() throws Exception {
        JSONObject schema = CloudLabelClient.schema(template);
        assertEquals(4, schema.getJSONArray("required").length());
        assertFalse(schema.getBoolean("additionalProperties"));
        JSONObject properties=schema.getJSONObject("properties");
        for (LabelFields.Field field:template.selected) {
            JSONArray type=properties.getJSONObject(field.key).getJSONArray("type");
            assertEquals("string",type.getString(0)); assertEquals("null",type.getString(1));
        }
        assertFalse(properties.has("productionDate"));
    }
    @Test public void requestDisablesThinkingAndPreservesDateAndTraceSemantics() throws Exception {
        CloudConfig config=new CloudConfig("https://dashscope.aliyuncs.com/compatible-mode/v1","qwen3.8-flash","fake-test-only");
        JSONObject request=CloudLabelClient.requestJson(config,template,"data:image/jpeg;base64,FAKE");
        assertFalse(request.getBoolean("enable_thinking")); assertFalse(request.getBoolean("stream"));
        assertFalse(request.has("max_tokens"));
        assertEquals("json_schema",request.getJSONObject("response_format").getString("type"));
        String prompt=request.getJSONArray("messages").getJSONObject(0).getString("content");
        assertTrue(prompt.contains("Date Code 2644")); assertTrue(prompt.contains("默认不得放入 traceNo"));
        assertFalse(request.toString().contains("fake-test-only"));
    }
    @Test public void closingDuringDecodePreventsUploadWithoutClosingOtherTasks() throws Exception {
        CloudConfig config=new CloudConfig("https://dashscope.aliyuncs.com/compatible-mode/v1","qwen3.8-flash","fake-test-only");
        CloudLabelClient canceled=new CloudLabelClient();
        canceled.close();
        canceled.close();
        try {
            canceled.recognize(null,config,template);
            fail("A task canceled before image decoding completed must never start a request");
        } catch (CloudLabelClient.CloudException expected) {
            assertEquals("识别服务已关闭",expected.getMessage());
        }
        try (CloudLabelClient next=new CloudLabelClient()) {
            try {
                next.recognize(null,config,template);
                fail("Invalid input must not reach the network");
            } catch (CloudLabelClient.CloudException expected) {
                assertEquals("图片无效，请重新选择图片",expected.getMessage());
            }
        }
    }
    @Test public void parsesSingleCompleteResultAndUsageWithoutNetwork() throws Exception {
        CloudLabelClient.Result result=CloudLabelClient.parseResponse(envelope(fields).toString(),template,123,456);
        assertEquals("2644",result.fields.text(LabelFields.Field.DATE_CODE));
        assertEquals("0005-A",result.fields.text(LabelFields.Field.MODEL));
        assertEquals(1250,result.fields.values.getInt("quantity"));
        assertEquals(123,result.requestMs);assertEquals(456,result.jpegBytes);
        assertEquals(101,result.inputTokens);assertEquals(20,result.outputTokens);
    }
    @Test public void rejectsTruncatedMultipleRefusedAndWrongTypedResults() throws Exception {
        JSONObject truncated=envelope(fields);truncated.getJSONArray("choices").getJSONObject(0).put("finish_reason","length");reject(truncated.toString());
        JSONObject multiple=envelope(fields);multiple.getJSONArray("choices").put(multiple.getJSONArray("choices").get(0));reject(multiple.toString());
        JSONObject refused=envelope(fields);refused.getJSONArray("choices").getJSONObject(0).getJSONObject("message").put("refusal","refused");reject(refused.toString());
        JSONObject typed=envelope(fields);typed.getJSONArray("choices").getJSONObject(0).getJSONObject("message").put("content",new JSONObject());reject(typed.toString());
        JSONObject usage=envelope(fields);usage.getJSONObject("usage").put("prompt_tokens","101");reject(usage.toString());
        reject(envelope(fields.replace("\"1250\"","1250")).toString());
        reject(envelope(fields.replace("\"batch\":null","\"batch\":null,\"batch\":\"A\"")).toString());
        reject(envelope(fields).toString()+"{}");
    }
    @Test public void rejectsDuplicateEnvelopeKeysAndOversizedResponses() throws Exception {
        String raw=envelope(fields).toString();
        reject("{\"choices\":[],"+raw.substring(1));
        char[] chars=new char[CloudLabelClient.MAX_RESPONSE_BYTES+1];java.util.Arrays.fill(chars,' ');reject(new String(chars));
    }
    @Test public void textLocationUsesBoundedCoordinatesWithoutChoosingBusinessFields() throws Exception {
        CloudConfig config=config();
        JSONObject request=CloudLabelClient.textLinesRequestJson(config,"data:image/jpeg;base64,CURRENT");
        JSONObject format=request.getJSONObject("response_format").getJSONObject("json_schema");
        assertEquals("label_text_lines",format.getString("name")); assertTrue(format.getBoolean("strict"));
        JSONObject schema=format.getJSONObject("schema");
        assertFalse(schema.getBoolean("additionalProperties"));
        JSONObject lines=schema.getJSONObject("properties").getJSONObject("lines");
        assertEquals(80,lines.getInt("maxItems"));
        JSONObject line=lines.getJSONObject("items");
        assertEquals(5,line.getJSONArray("required").length());
        assertFalse(line.getBoolean("additionalProperties"));
        for(String coordinate:new String[]{"left","top","right","bottom"}) {
            JSONObject property=line.getJSONObject("properties").getJSONObject(coordinate);
            assertEquals("integer",property.getString("type"));
            assertEquals(0,property.getInt("minimum"));assertEquals(1000,property.getInt("maximum"));
        }
        String prompt=request.getJSONArray("messages").getJSONObject(0).getString("content");
        assertTrue(prompt.contains("不判断业务字段含义"));assertTrue(prompt.contains("不解码条形码或二维码"));
        assertTrue(prompt.contains("不同列的文字即使高度相同也分开"));
        assertTrue(prompt.contains("连续印刷的A/B"));assertTrue(prompt.contains("大片留白"));
        assertFalse(request.toString().contains(config.apiKey));
        assertFalse(request.has("max_tokens"));assertFalse(request.getBoolean("enable_thinking"));
        assertEquals("data:image/jpeg;base64,CURRENT",request.getJSONArray("messages").getJSONObject(1)
                .getJSONArray("content").getJSONObject(0).getJSONObject("image_url").getString("url"));
    }
    @Test public void readsVisibleLinesAndAllowsNoTextWithoutInventingAny() throws Exception {
        String text="{\"lines\":[{\"text\":\"D/C: 2606\",\"left\":100,\"top\":200,\"right\":500,\"bottom\":260}]}";
        CloudLabelClient.LinesResult result=CloudLabelClient.parseTextLinesResponse(envelope(text).toString(),123,456);
        assertEquals(1,result.lines.size());assertEquals("D/C: 2606",result.lines.get(0).text);
        assertEquals(100,result.lines.get(0).left);assertEquals(260,result.lines.get(0).bottom);
        assertEquals(101,result.inputTokens);assertEquals(20,result.outputTokens);
        assertEquals(123,result.requestMs);assertEquals(456,result.jpegBytes);
        assertTrue(CloudLabelClient.parseTextLinesResponse(envelope("{\"lines\":[]}").toString(),0,0).lines.isEmpty());
        try {result.lines.clear();fail("Cloud lines must be immutable");}
        catch(UnsupportedOperationException expected) { /* expected */ }
    }
    @Test public void rejectsUnreliableLocationGeometryAndIncompleteEnvelope() throws Exception {
        String line="{\"text\":\"D/C: 2606\",\"left\":100,\"top\":200,\"right\":500,\"bottom\":260}";
        rejectLines(envelope("{\"lines\":["+line.replace("500","100")+"]}").toString());
        rejectLines(envelope("{\"lines\":["+line.replace("500","1001")+"]}").toString());
        rejectLines(envelope("{\"lines\":["+line.replace("100","100.5")+"]}").toString());
        rejectLines(envelope("{\"lines\":["+line+","+line+"]}").toString());
        rejectLines(envelope("{\"lines\":[],\"model\":\"fabricated\"}").toString());
        rejectLines(envelope("{\"lines\":[],\"lines\":[]}").toString());
        JSONObject truncated=envelope("{\"lines\":[]}");
        truncated.getJSONArray("choices").getJSONObject(0).put("finish_reason","length");rejectLines(truncated.toString());
        JSONObject refused=envelope("{\"lines\":[]}");
        refused.getJSONArray("choices").getJSONObject(0).getJSONObject("message").put("refusal","refused");rejectLines(refused.toString());
    }
    @Test public void annotationsCarrySampleAndCurrentImagesInExplicitOrderWithCurrentOnlyValues() throws Exception {
        LabelTemplate annotated=annotatedTemplate();
        JSONObject request=CloudLabelClient.requestJson(config(),annotated,"data:image/jpeg;base64,CURRENT","data:image/jpeg;base64,SAMPLE");
        JSONArray content=request.getJSONArray("messages").getJSONObject(1).getJSONArray("content");
        assertEquals("text",content.getJSONObject(0).getString("type"));
        assertEquals("data:image/jpeg;base64,SAMPLE",content.getJSONObject(1).getJSONObject("image_url").getString("url"));
        assertTrue(content.getJSONObject(2).getString("text").contains("referenceFieldAnnotations"));
        assertTrue(content.getJSONObject(2).getString("text").contains("D/C: 2606"));
        assertTrue(content.getJSONObject(2).getString("text").contains("dateCode"));
        assertTrue(content.getJSONObject(3).getString("text").contains("本次唯一待识别图片"));
        assertEquals("data:image/jpeg;base64,CURRENT",content.getJSONObject(4).getJSONObject("image_url").getString("url"));
        assertEquals(5,content.length());
        assertEquals(2,imageCount(content));
        String prompt=request.getJSONArray("messages").getJSONObject(0).getString("content");
        assertTrue(prompt.contains("绝不能照抄参考图"));assertTrue(prompt.contains("应在当前图重新定位标签"));
        assertTrue(prompt.contains("D/C 不得换算为生产日期"));
        JSONObject resultContent=new JSONObject().put("dateCode","2701").put("productionDate",JSONObject.NULL);
        CloudLabelClient.Result result=CloudLabelClient.parseResponse(envelope(resultContent.toString()).toString(),annotated,0,0);
        assertEquals("2701",result.fields.text(LabelFields.Field.DATE_CODE));
        assertTrue(result.fields.values.isNull("productionDate"));
    }
    @Test public void annotationRequestsRequireReferenceWhilePlainTemplatesNeverUploadOne() throws Exception {
        try {CloudLabelClient.requestJson(config(),annotatedTemplate(),"CURRENT");fail("Missing reference must not silently degrade");}
        catch(JSONException expected) {assertEquals("模板参考图缺失",expected.getMessage());}
        JSONObject plain=CloudLabelClient.requestJson(config(),template,"CURRENT","UNUSED_SAMPLE");
        JSONArray content=plain.getJSONArray("messages").getJSONObject(1).getJSONArray("content");
        assertEquals(1,imageCount(content));assertFalse(plain.toString().contains("UNUSED_SAMPLE"));
        try(CloudLabelClient client=new CloudLabelClient()) {
            try {client.recognize(null,config(),annotatedTemplate());fail("Reference must be present before any request");}
            catch(CloudLabelClient.CloudException expected) {assertTrue(expected.getMessage().contains("模板参考图缺失"));}
        }
    }
    @Test public void ordinaryRequestsOmitUnusedReferenceAndSplitRulesButRetainCoreSemantics() throws Exception {
        JSONObject request=CloudLabelClient.requestJson(config(),template,"CURRENT");
        String prompt=request.getJSONArray("messages").getJSONObject(0).getString("content");
        assertFalse(prompt.contains("partIndex"));assertFalse(prompt.contains("模板参考图"));
        assertTrue(prompt.contains("绝不猜测"));assertTrue(prompt.contains("原样保留编码"));
        assertTrue(prompt.contains("不得推断、转换为生产日期"));
        assertEquals(1,imageCount(request.getJSONArray("messages").getJSONObject(1).getJSONArray("content")));
    }
    @Test public void wholeLineReferencesRetainSlashAndCurrentValueRulesWithoutLongSplitInstructions() throws Exception {
        JSONObject manual=CloudLabelClient.requestJson(config(),annotatedTemplate(),"CURRENT","SAMPLE");
        JSONObject automatic=CloudLabelClient.autoRequestJson(config(),Collections.singletonList(annotatedTemplate()),
                "CURRENT",Collections.singletonList("SAMPLE"));
        for(JSONObject request:Arrays.asList(manual,automatic)) {
            String prompt=request.getJSONArray("messages").getJSONObject(0).getString("content");
            assertFalse(prompt.contains("partIndex"));assertTrue(prompt.contains("无selection"));
            assertTrue(prompt.contains("值内/等符号按原文保留"));assertTrue(prompt.contains("去除明确字段标题"));
            assertTrue(prompt.contains("不能作为本次"));
        }
        String autoPrompt=automatic.getJSONArray("messages").getJSONObject(0).getString("content");
        assertTrue(autoPrompt.contains("轻微手抖或虚焦不等于模板不匹配"));
        assertTrue(autoPrompt.contains("无法可靠辨认版式"));
        assertTrue(autoPrompt.contains("不清楚也必须为null"));
    }
    @Test public void automaticMixedCandidatesKeepSplitRulesEvenWhenOnlyLastCandidateHasSegments() throws Exception {
        JSONObject request=CloudLabelClient.autoRequestJson(config(),Arrays.asList(annotatedTemplate(),segmentedTemplate()),
                "CURRENT",Arrays.asList("WHOLE_SAMPLE","SPLIT_SAMPLE"));
        String prompt=request.getJSONArray("messages").getJSONObject(0).getString("content");
        assertTrue(prompt.contains("partIndex从0开始"));assertTrue(prompt.contains("partCount包含空段"));
        assertTrue(prompt.contains("绝不能作为本次结果回填"));
        assertEquals(3,imageCount(request.getJSONArray("messages").getJSONObject(1).getJSONArray("content")));
    }
    @Test public void manualSelectionPayloadPreservesTwoSegmentsFromTheSameSourceAndOnlyAcceptsCurrentValues() throws Exception {
        LabelTemplate segmented=segmentedTemplate();
        JSONObject request=CloudLabelClient.requestJson(config(),segmented,"CURRENT","SAMPLE");
        JSONArray content=request.getJSONArray("messages").getJSONObject(1).getJSONArray("content");
        JSONObject metadata=trailingJson(content.getJSONObject(2).getString("text"));
        JSONObject marks=metadata.getJSONObject("referenceFieldAnnotations");
        assertSegmentMetadata(marks.getJSONObject("model"),"OLD-MODEL",0);
        assertSegmentMetadata(marks.getJSONObject("batch"),"OLD-BATCH",1);
        assertEquals(2,imageCount(content));
        JSONObject schema=request.getJSONObject("response_format").getJSONObject("json_schema").getJSONObject("schema");
        assertEquals(2,schema.getJSONArray("required").length());
        assertFalse(schema.getJSONObject("properties").has("selection"));
        String prompt=request.getJSONArray("messages").getJSONObject(0).getString("content");
        assertTrue(prompt.contains("partIndex从0开始"));assertTrue(prompt.contains("不是正则表达式"));
        assertTrue(prompt.contains("不得按参考文字的字符绝对位置"));assertTrue(prompt.contains("批次A/B不能擅自拆"));
        JSONObject current=new JSONObject().put("model","NEW-MODEL-123").put("batch","NEW-BATCH-007");
        CloudLabelClient.Result result=CloudLabelClient.parseResponse(envelope(current.toString()).toString(),segmented,1,2);
        assertEquals("NEW-MODEL-123",result.fields.text(LabelFields.Field.MODEL));
        assertEquals("NEW-BATCH-007",result.fields.text(LabelFields.Field.BATCH));
        CloudLabelClient.Result missing=CloudLabelClient.parseResponse(envelope(new JSONObject()
                .put("model",JSONObject.NULL).put("batch",JSONObject.NULL).toString()).toString(),segmented,0,0);
        assertTrue(missing.fields.values.isNull("model"));assertTrue(missing.fields.values.isNull("batch"));
    }
    @Test public void automaticSelectionMetadataKeepsSegmentOrderWithoutAddingOutputFieldsOrSampleFallback() throws Exception {
        LabelTemplate segmented=segmentedTemplate();
        JSONObject request=CloudLabelClient.autoRequestJson(config(),Collections.singletonList(segmented),"CURRENT",Collections.singletonList("SAMPLE"));
        JSONArray content=request.getJSONArray("messages").getJSONObject(1).getJSONArray("content");
        JSONObject metadata=trailingJson(content.getJSONObject(2).getString("text"));
        assertEquals("segmented_sample",metadata.getString("templateId"));
        assertEquals(2,metadata.getJSONArray("selectedFields").length());
        JSONObject marks=metadata.getJSONObject("referenceFieldAnnotations");
        assertSegmentMetadata(marks.getJSONObject("model"),"OLD-MODEL",0);
        assertSegmentMetadata(marks.getJSONObject("batch"),"OLD-BATCH",1);
        String prompt=request.getJSONArray("messages").getJSONObject(0).getString("content");
        assertTrue(prompt.contains("同一原行可有多个标注"));assertTrue(prompt.contains("选中段为空"));
        assertTrue(prompt.contains("绝不能作为本次结果回填"));
        JSONObject schema=request.getJSONObject("response_format").getJSONObject("json_schema").getJSONObject("schema");
        assertEquals(11,schema.getJSONObject("properties").getJSONObject("fields").getJSONArray("required").length());
        JSONObject current=nullFields().put("model","M-0008").put("batch",JSONObject.NULL);
        CloudLabelClient.AutoResult result=CloudLabelClient.parseAutoResponse(autoEnvelope("segmented_sample",current),
                Collections.singletonList(segmented),0,0);
        assertSame(segmented,result.template);assertEquals("M-0008",result.result.fields.text(LabelFields.Field.MODEL));
        assertTrue(result.result.fields.values.isNull("batch"));
    }
    @Test public void legacyWholeLineAnnotationDoesNotGainImplicitDelimiterSelection() throws Exception {
        JSONObject request=CloudLabelClient.requestJson(config(),annotatedTemplate(),"CURRENT","SAMPLE");
        JSONObject metadata=trailingJson(request.getJSONArray("messages").getJSONObject(1).getJSONArray("content")
                .getJSONObject(2).getString("text"));
        JSONObject mark=metadata.getJSONObject("referenceFieldAnnotations").getJSONObject("dateCode");
        assertEquals(5,mark.length());assertEquals("D/C: 2606",mark.getString("text"));
        assertFalse(mark.has("selection"));
    }
    @Test public void segmentTitlesDefineTheFieldButAreExcludedFromValuesWithoutStrippingCodePunctuation() throws Exception {
        TextLine source=new TextLine("MODEL: OLD-MODEL/LOT: OLD-BATCH",100,200,900,260);
        EnumMap<LabelFields.Field,TemplateAnnotation> marks=new EnumMap<>(LabelFields.Field.class);
        marks.put(LabelFields.Field.MODEL,new TemplateAnnotation(TextLineSelection.of(source,"/",0)));
        marks.put(LabelFields.Field.BATCH,new TemplateAnnotation(TextLineSelection.of(source,"/",1)));
        LabelTemplate labeled=new LabelTemplate("labeled_segments","Labeled segments","",
                EnumSet.of(LabelFields.Field.MODEL,LabelFields.Field.BATCH),Collections.emptyMap(),
                "template-sample-0000000000000000000000000000000000000000000000000000000000000000.jpg",marks);
        JSONObject request=CloudLabelClient.requestJson(config(),labeled,"CURRENT","SAMPLE");
        String prompt=request.getJSONArray("messages").getJSONObject(0).getString("content");
        assertTrue(prompt.contains("选中段只界定字段范围"));
        assertTrue(prompt.contains("MODEL: NEW-MODEL只能返回NEW-MODEL"));
        assertTrue(prompt.contains("LOT: NEW-BATCH只能返回NEW-BATCH"));
        assertTrue(prompt.contains("不能盲目删除编码本身的标点"));
        JSONObject metadata=trailingJson(request.getJSONArray("messages").getJSONObject(1).getJSONArray("content")
                .getJSONObject(2).getString("text"));
        assertEquals("MODEL: OLD-MODEL",metadata.getJSONObject("referenceFieldAnnotations").getJSONObject("model").getString("text"));
        assertEquals("LOT: OLD-BATCH",metadata.getJSONObject("referenceFieldAnnotations").getJSONObject("batch").getString("text"));
        // Parsing must preserve real code punctuation; a local replace/split
        // sanitizer could corrupt these even if the model followed the prompt.
        CloudLabelClient.Result parsed=CloudLabelClient.parseResponse(envelope(new JSONObject()
                .put("model","AB:CD-03").put("batch","LOT-A:007").toString()).toString(),labeled,0,0);
        assertEquals("AB:CD-03",parsed.fields.text(LabelFields.Field.MODEL));
        assertEquals("LOT-A:007",parsed.fields.text(LabelFields.Field.BATCH));
        JSONObject automatic=CloudLabelClient.autoRequestJson(config(),Collections.singletonList(labeled),"CURRENT",Collections.singletonList("SAMPLE"));
        assertTrue(automatic.getJSONArray("messages").getJSONObject(0).getString("content")
                .contains("LOT: NEW-BATCH只能返回NEW-BATCH"));
    }
    @Test public void canceledTextLocationNeverDecodesOrStartsARequest() throws Exception {
        CloudLabelClient client=new CloudLabelClient();client.close();
        try {client.locateText(null,config());fail("Closed location task must not start");}
        catch(CloudLabelClient.CloudException expected) {assertEquals("识别服务已关闭",expected.getMessage());}
        try(CloudLabelClient next=new CloudLabelClient()) {
            try {next.locateText(null,config());fail("Invalid image must not reach network");}
            catch(CloudLabelClient.CloudException expected) {assertEquals("图片无效，请重新选择图片",expected.getMessage());}
        }
    }
    @Test public void autoRequestUsesOneCurrentAndEachOrderedSampleWithMetadataInSinglePayload() throws Exception {
        List<LabelTemplate> candidates=Arrays.asList(annotatedTemplate(),modelTemplate("model_sample"));
        JSONObject request=CloudLabelClient.autoRequestJson(config(),candidates,"CURRENT",Arrays.asList("DATE_SAMPLE","MODEL_SAMPLE"));
        JSONArray messages=request.getJSONArray("messages");
        assertEquals(2,messages.length());
        JSONArray content=messages.getJSONObject(1).getJSONArray("content");
        assertEquals(3,imageCount(content));
        assertTrue(content.getJSONObject(0).getString("text").contains("本次唯一"));
        assertEquals("CURRENT",content.getJSONObject(1).getJSONObject("image_url").getString("url"));
        assertTrue(content.getJSONObject(2).getString("text").contains("\"templateId\":\"sample\""));
        assertTrue(content.getJSONObject(2).getString("text").contains("referenceFieldAnnotations"));
        assertTrue(content.getJSONObject(2).getString("text").contains("D/C: 2606"));
        assertEquals("DATE_SAMPLE",content.getJSONObject(3).getJSONObject("image_url").getString("url"));
        assertTrue(content.getJSONObject(4).getString("text").contains("\"templateId\":\"model_sample\""));
        assertEquals("MODEL_SAMPLE",content.getJSONObject(5).getJSONObject("image_url").getString("url"));
        String prompt=messages.getJSONObject(0).getString("content");
        assertTrue(prompt.contains("不能强行选择"));assertTrue(prompt.contains("多个模板都可能适用"));
        assertTrue(prompt.contains("不得输出猜测的相似度"));assertTrue(prompt.contains("仅从第一张当前图读值"));
        assertFalse(request.toString().contains(config().apiKey));
        assertFalse(request.getBoolean("stream"));assertFalse(request.getBoolean("enable_thinking"));
        assertEquals(640,CloudLabelClient.REFERENCE_EDGE);assertEquals(75,CloudLabelClient.REFERENCE_QUALITY);
    }
    @Test public void autoSchemaRequiresCandidateIdOrNullAndAllElevenNullableFields() throws Exception {
        JSONObject schema=CloudLabelClient.autoSchema(Collections.singletonList(annotatedTemplate()));
        assertFalse(schema.getBoolean("additionalProperties"));assertEquals(2,schema.getJSONArray("required").length());
        JSONObject properties=schema.getJSONObject("properties");
        JSONArray ids=properties.getJSONObject("templateId").getJSONArray("enum");
        assertEquals(2,ids.length());assertTrue(ids.isNull(0));assertEquals("sample",ids.getString(1));
        JSONObject fields=properties.getJSONObject("fields");
        assertFalse(fields.getBoolean("additionalProperties"));assertEquals(11,fields.getJSONArray("required").length());
        for(LabelFields.Field field:LabelFields.Field.values()) {
            JSONArray type=fields.getJSONObject("properties").getJSONObject(field.key).getJSONArray("type");
            assertEquals("string",type.getString(0));assertEquals("null",type.getString(1));
        }
    }
    @Test public void autoResponseSelectsExactTemplateAndKeepsCurrentValuesAndUsage() throws Exception {
        LabelTemplate dateTemplate=annotatedTemplate(), modelTemplate=modelTemplate("model_sample");
        JSONObject fields=nullFields().put("dateCode","2701");
        String raw=envelope(new JSONObject().put("templateId","sample").put("fields",fields).toString()).toString();
        CloudLabelClient.AutoResult parsed=CloudLabelClient.parseAutoResponse(raw,Arrays.asList(modelTemplate,dateTemplate),123,456);
        assertSame(dateTemplate,parsed.template);assertEquals("2701",parsed.result.fields.text(LabelFields.Field.DATE_CODE));
        assertTrue(parsed.result.fields.values.isNull("model"));assertTrue(parsed.result.fields.values.isNull("productionDate"));
        assertEquals(123,parsed.result.requestMs);assertEquals(456,parsed.result.jpegBytes);
        assertEquals(101,parsed.result.inputTokens);assertEquals(20,parsed.result.outputTokens);
    }
    @Test public void autoResponseRejectsUnknownIdsInventedFieldsAndUnselectedValues() throws Exception {
        List<LabelTemplate> candidates=Collections.singletonList(annotatedTemplate());
        rejectAuto(autoEnvelope("outside",nullFields()),candidates);
        rejectAuto(autoEnvelope("sample",nullFields().put("model","COPIED_OLD_MODEL")),candidates);
        rejectAuto(autoEnvelope(JSONObject.NULL,nullFields().put("dateCode","2606")),candidates);
        JSONObject missing=nullFields();missing.remove("boxNo");rejectAuto(autoEnvelope("sample",missing),candidates);
        rejectAuto(autoEnvelope("sample",nullFields().put("extra","fabricated")),candidates);
        rejectAuto(autoEnvelope(1,nullFields()),candidates);
        rejectAuto(autoEnvelope("sample",nullFields().put("dateCode",2606)),candidates);
        String duplicate="{\"templateId\":\"sample\",\"templateId\":null,\"fields\":"+nullFields()+"}";
        rejectAuto(envelope(duplicate).toString(),candidates);
        JSONObject truncated=envelope(new JSONObject().put("templateId","sample").put("fields",nullFields()).toString());
        truncated.getJSONArray("choices").getJSONObject(0).put("finish_reason","length");rejectAuto(truncated.toString(),candidates);
    }
    @Test public void noConfidentAutomaticMatchGivesExplicitErrorWithoutGeneralFallback() throws Exception {
        try {
            CloudLabelClient.parseAutoResponse(autoEnvelope(JSONObject.NULL,nullFields()),Collections.singletonList(annotatedTemplate()),0,0);
            fail("An unmatched photo must not silently run the general template");
        } catch(CloudLabelClient.CloudException expected) {
            assertEquals("未找到明确匹配的模板，请补充样图或调整模板",expected.getMessage());
        }
    }
    @Test public void automaticRequestsRejectInvalidCandidatesAndImagePairingBeforeNetwork() throws Exception {
        rejectAutoRequest(Collections.emptyList(),"CURRENT",Collections.emptyList());
        rejectAutoRequest(Collections.singletonList(template),"CURRENT",Collections.singletonList("REFERENCE"));
        LabelTemplate noSample=new LabelTemplate("plain_custom","Plain","",EnumSet.of(LabelFields.Field.MODEL),Collections.emptyMap());
        rejectAutoRequest(Collections.singletonList(noSample),"CURRENT",Collections.singletonList("REFERENCE"));
        rejectAutoRequest(Arrays.asList(annotatedTemplate(),annotatedTemplate()),"CURRENT",Arrays.asList("A","B"));
        rejectAutoRequest(Collections.singletonList(annotatedTemplate()),"CURRENT",Collections.emptyList());
        rejectAutoRequest(Collections.singletonList(annotatedTemplate()),"CURRENT",Collections.singletonList(null));
        rejectAutoRequest(Collections.singletonList(annotatedTemplate()),"",Collections.singletonList("A"));
        List<LabelTemplate> tooMany=new ArrayList<>();List<String> references=new ArrayList<>();
        for(int index=0;index<21;index++){tooMany.add(modelTemplate("sample_"+index));references.add("REFERENCE");}
        rejectAutoRequest(tooMany,"CURRENT",references);
        char[] oversized=new char[CloudLabelClient.MAX_AUTO_REQUEST_BYTES+1];Arrays.fill(oversized,'A');
        rejectAutoRequest(Collections.singletonList(annotatedTemplate()),new String(oversized),Collections.singletonList("A"));
    }
    @Test public void canceledAutomaticRecognitionAndMissingReferenceNeverUpload() throws Exception {
        CloudLabelClient client=new CloudLabelClient();client.close();
        try {client.autoRecognize(null,config(),Collections.singletonList(annotatedTemplate()),Collections.singletonList(null));fail("Closed task");}
        catch(CloudLabelClient.CloudException expected){assertEquals("识别服务已关闭",expected.getMessage());}
        try(CloudLabelClient next=new CloudLabelClient()) {
            try {next.autoRecognize(null,config(),Collections.emptyList(),Collections.emptyList());fail("Missing candidates");}
            catch(CloudLabelClient.CloudException expected){assertTrue(expected.getMessage().contains("至少一个"));}
            try {next.autoRecognize(null,config(),Collections.singletonList(annotatedTemplate()),Collections.emptyList());fail("Missing reference");}
            catch(CloudLabelClient.CloudException expected){assertTrue(expected.getMessage().contains("数量不一致"));}
            try {next.autoRecognize(null,config(),Collections.singletonList(annotatedTemplate()),Collections.singletonList(null));fail("Missing reference");}
            catch(CloudLabelClient.CloudException expected){assertTrue(expected.getMessage().contains("参考图缺失"));}
        }
    }
    private static JSONObject nullFields() throws JSONException {
        JSONObject fields=new JSONObject();
        for(LabelFields.Field field:LabelFields.Field.values()) fields.put(field.key,JSONObject.NULL);
        return fields;
    }
    private static String autoEnvelope(Object id,JSONObject fields) throws Exception {
        return envelope(new JSONObject().put("templateId",id).put("fields",fields).toString()).toString();
    }
    private static void rejectAuto(String raw,List<LabelTemplate> candidates) throws Exception {
        try {CloudLabelClient.parseAutoResponse(raw,candidates,0,0);fail("Accepted invalid automatic result");}
        catch(JSONException expected){ /* expected */ }
    }
    private static void rejectAutoRequest(List<LabelTemplate> candidates,String current,List<String> references) {
        try {CloudLabelClient.autoRequestJson(config(),candidates,current,references);fail("Accepted invalid automatic request");}
        catch(JSONException expected){ /* expected */ }
    }
    private static LabelTemplate modelTemplate(String id) {
        EnumMap<LabelFields.Field,TemplateAnnotation> annotations=new EnumMap<>(LabelFields.Field.class);
        annotations.put(LabelFields.Field.MODEL,new TemplateAnnotation(new TextLine("P/N: OLD_MODEL",100,100,800,200)));
        return new LabelTemplate(id,"Model sample","",EnumSet.of(LabelFields.Field.MODEL),Collections.emptyMap(),
                "template-sample-0000000000000000000000000000000000000000000000000000000000000000.jpg",annotations);
    }
    private static LabelTemplate segmentedTemplate() {
        TextLine source=new TextLine("OLD-MODEL/OLD-BATCH",100,200,900,260);
        EnumMap<LabelFields.Field,TemplateAnnotation> annotations=new EnumMap<>(LabelFields.Field.class);
        annotations.put(LabelFields.Field.MODEL,new TemplateAnnotation(TextLineSelection.of(source,"/",0)));
        annotations.put(LabelFields.Field.BATCH,new TemplateAnnotation(TextLineSelection.of(source,"/",1)));
        return new LabelTemplate("segmented_sample","Segmented sample","",EnumSet.of(LabelFields.Field.MODEL,LabelFields.Field.BATCH),
                Collections.emptyMap(),"template-sample-0000000000000000000000000000000000000000000000000000000000000000.jpg",annotations);
    }
    private static JSONObject trailingJson(String metadata) throws JSONException {
        return new JSONObject(metadata.substring(metadata.indexOf('{')));
    }
    private static void assertSegmentMetadata(JSONObject annotation,String text,int partIndex) throws JSONException {
        assertEquals(text,annotation.getString("text"));
        JSONObject selection=annotation.getJSONObject("selection");
        assertEquals("/",selection.getString("delimiter"));assertEquals(partIndex,selection.getInt("partIndex"));
        assertEquals(2,selection.getInt("partCount"));
        assertEquals("OLD-MODEL/OLD-BATCH",selection.getJSONObject("sourceLine").getString("text"));
        assertEquals(100,selection.getJSONObject("sourceLine").getInt("left"));
        assertEquals(900,selection.getJSONObject("sourceLine").getInt("right"));
        assertTrue(annotation.getInt("right")-annotation.getInt("left")<800);
    }
    private static int imageCount(JSONArray content) throws JSONException {
        int count=0;
        for(int index=0;index<content.length();index++) if("image_url".equals(content.getJSONObject(index).getString("type"))) count++;
        return count;
    }
    private static CloudConfig config() {
        return new CloudConfig("https://dashscope.aliyuncs.com/compatible-mode/v1","qwen3.8-flash","fake-test-only");
    }
    private static LabelTemplate annotatedTemplate() {
        EnumMap<LabelFields.Field,TemplateAnnotation> annotations=new EnumMap<>(LabelFields.Field.class);
        annotations.put(LabelFields.Field.DATE_CODE,new TemplateAnnotation(new TextLine("D/C: 2606",100,200,500,260)));
        return new LabelTemplate("sample","Sample label","",EnumSet.of(LabelFields.Field.DATE_CODE,LabelFields.Field.PRODUCTION_DATE),
                Collections.emptyMap(),"template-sample-0000000000000000000000000000000000000000000000000000000000000000.jpg",annotations);
    }
    private static void rejectLines(String raw) {
        try {CloudLabelClient.parseTextLinesResponse(raw,0,0);fail("Accepted invalid location response");}
        catch(JSONException expected) { /* expected */ }
    }
    private static JSONObject envelope(String content) throws Exception {
        return new JSONObject().put("choices",new JSONArray().put(new JSONObject().put("finish_reason","stop")
                .put("message",new JSONObject().put("role","assistant").put("content",content).put("refusal",JSONObject.NULL))))
                .put("usage",new JSONObject().put("prompt_tokens",101).put("completion_tokens",20));
    }
    private void reject(String raw) {
        try {CloudLabelClient.parseResponse(raw,template,0,0);fail("Accepted invalid response");}
        catch (JSONException expected) { /* expected */ }
    }
}
