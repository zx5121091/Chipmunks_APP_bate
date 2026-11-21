package com.chipmunks.ocrlab;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.nio.charset.StandardCharsets;

final class TemplateStore {
    static final int MAX_CUSTOM_TEMPLATES = 20;
    private static final int MAX_STORED_BYTES = 256 * 1024;
    interface SampleImageValidator { boolean exists(String name); }
    private final SharedPreferences preferences;
    private final SampleImageValidator images;
    TemplateStore(Context context) {
        this(context.getApplicationContext().getSharedPreferences("label_templates_v1", Context.MODE_PRIVATE),
                new TemplateImageStore(context)::exists);
    }
    TemplateStore(SharedPreferences preferences, SampleImageValidator images) {
        if (preferences == null || images == null) throw new IllegalArgumentException("模板存储配置无效");
        this.preferences = preferences;
        this.images = images;
    }
    synchronized List<LabelTemplate> getAll() {
        List<LabelTemplate> all = new ArrayList<>(LabelTemplate.builtins());
        try {
            String raw = preferences.getString("custom", "{\"templates\":[]}");
            if (raw == null || raw.getBytes(StandardCharsets.UTF_8).length > MAX_STORED_BYTES) throw new JSONException("模板数据过大");
            JSONObject document = StrictJson.object(raw);
            LabelTemplate.checkKeys(document, "templates");
            JSONArray saved = document.getJSONArray("templates");
            if (saved.length() > MAX_CUSTOM_TEMPLATES) throw new JSONException("模板过多");
            Set<String> ids = new HashSet<>();
            for (int index = 0; index < saved.length(); index++) {
                LabelTemplate template = LabelTemplate.fromJson(saved.getJSONObject(index));
                if (template.isBuiltin() || !ids.add(template.id)) throw new JSONException("模板标识重复");
                all.add(template);
            }
            return Collections.unmodifiableList(all);
        } catch (JSONException error) { throw new IllegalStateException("本地模板数据无效，请检查模板设置"); }
    }
    synchronized LabelTemplate getSelected() {
        String selected = preferences.getString("selected", LabelTemplate.GENERAL_ID);
        List<LabelTemplate> all = getAll();
        for (LabelTemplate template : all) if (template.id.equals(selected)) return template;
        return all.get(0);
    }
    synchronized List<LabelTemplate> getAutomaticCandidates() {
        List<LabelTemplate> candidates = new ArrayList<>();
        for (LabelTemplate template : getAll()) {
            if (!template.isBuiltin() && !template.annotations.isEmpty()) candidates.add(template);
        }
        return Collections.unmodifiableList(candidates);
    }
    synchronized boolean isAutoMatching() {
        // Preserve existing text-only templates. A first annotated template enables
        // automatic matching unless the user explicitly selected manual mode.
        return preferences.getBoolean("auto_match", !getAutomaticCandidates().isEmpty());
    }
    synchronized void setAutoMatching(boolean enabled) {
        if (enabled && getAutomaticCandidates().isEmpty()) {
            throw new IllegalStateException("没有可用的标注模板，请先指定至少一个字段，确认标注并保存模板");
        }
        if (!preferences.edit().putBoolean("auto_match", enabled).commit()) {
            throw new IllegalStateException("识别模式保存失败");
        }
    }
    synchronized void save(LabelTemplate template) {
        if (template == null || template.isBuiltin()) throw new IllegalArgumentException("内置模板请另存为新模板");
        if (!template.annotations.isEmpty() && !images.exists(template.sampleImageName)) {
            throw new IllegalArgumentException("模板样图不存在或已损坏，请重新标注");
        }
        List<LabelTemplate> custom = custom();
        int existing = -1;
        for (int i = 0; i < custom.size(); i++) if (custom.get(i).id.equals(template.id)) existing = i;
        if (existing >= 0) custom.set(existing, template);
        else {
            if (custom.size() >= MAX_CUSTOM_TEMPLATES) throw new IllegalArgumentException("最多保存 20 个自定义模板");
            custom.add(template);
        }
        write(custom, null);
    }
    synchronized void select(String id) {
        for (LabelTemplate template : getAll()) if (template.id.equals(id)) {
            if (!preferences.edit().putString("selected", id).commit()) throw new IllegalStateException("模板保存失败");
            return;
        }
        throw new IllegalArgumentException("模板不存在");
    }
    synchronized void delete(String id) {
        for (LabelTemplate builtin : LabelTemplate.builtins()) if (builtin.id.equals(id)) throw new IllegalArgumentException("内置模板不能删除");
        List<LabelTemplate> custom = custom();
        boolean removed = false;
        for (int index = custom.size() - 1; index >= 0; index--) if (custom.get(index).id.equals(id)) { custom.remove(index); removed = true; }
        if (!removed) throw new IllegalArgumentException("模板不存在");
        write(custom, id.equals(preferences.getString("selected", "")) ? LabelTemplate.GENERAL_ID : null);
    }
    private List<LabelTemplate> custom() {
        List<LabelTemplate> custom = new ArrayList<>();
        for (LabelTemplate template : getAll()) if (!template.isBuiltin()) custom.add(template);
        return custom;
    }
    private void write(List<LabelTemplate> custom, String selected) {
        try {
            validateCustomTemplates(custom);
            JSONArray array = new JSONArray();
            for (LabelTemplate template : custom) array.put(template.toJson());
            String encoded = new JSONObject().put("templates", array).toString();
            if (encoded.getBytes(StandardCharsets.UTF_8).length > MAX_STORED_BYTES) {
                throw new IllegalArgumentException("模板提示或标注内容过多，请精简后再保存");
            }
            SharedPreferences.Editor editor = preferences.edit().putString("custom", encoded);
            if (selected != null) editor.putString("selected", selected);
            if (preferences.contains("auto_match") && preferences.getBoolean("auto_match", false)) {
                boolean hasCandidate = false;
                for (LabelTemplate template : custom) {
                    if (!template.annotations.isEmpty()) { hasCandidate = true; break; }
                }
                // Persist the mode with the candidate change, so no saved state
                // can explicitly enable automatic matching with zero candidates.
                if (!hasCandidate) editor.putBoolean("auto_match", false);
            }
            if (!editor.commit()) throw new IllegalStateException();
        } catch (JSONException | IllegalStateException error) { throw new IllegalStateException("模板保存失败"); }
    }
    static void validateCustomTemplates(List<LabelTemplate> custom) {
        if (custom == null || custom.size() > MAX_CUSTOM_TEMPLATES) throw new IllegalArgumentException("最多保存 20 个自定义模板");
        Set<String> ids = new HashSet<>();
        for (LabelTemplate template : custom) {
            if (template == null || template.isBuiltin() || !ids.add(template.id)) throw new IllegalArgumentException("自定义模板标识无效或重复");
        }
    }
}
