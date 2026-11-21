package com.chipmunks.ocrlab;

import android.content.SharedPreferences;

import org.junit.Test;

import java.util.ArrayList;
import java.util.Collections;
import java.util.EnumMap;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.junit.Assert.*;

/** Exercises the production store and its serialized JSON, without Android disk or a device. */
public final class TemplateStoreTest {
    @Test public void locatingTextAndSavingOnlyFieldHintsDoesNotCreateAnAutomaticCandidate() {
        MemoryPreferences preferences = new MemoryPreferences();
        TemplateStore store = store(preferences);
        // Located lines are only a teaching aid until the user assigns a field.
        new TextLines(Collections.singletonList(new TextLine("A/B", 100, 100, 900, 150)));
        assertTrue(store.getAutomaticCandidates().isEmpty());
        EnumMap<LabelFields.Field, String> hints = new EnumMap<>(LabelFields.Field.class);
        hints.put(LabelFields.Field.MODEL, "标签左上方 P/N");
        store.save(new LabelTemplate("text_only", "只有字段提示", "", EnumSet.of(LabelFields.Field.MODEL), hints));
        TemplateStore reopened = store(preferences);
        assertEquals(3, reopened.getAll().size());
        assertTrue(reopened.getAutomaticCandidates().isEmpty());
        assertFalse(reopened.isAutoMatching());
        assertFalse(preferences.contains("auto_match"));
    }

    @Test public void savedWholeLineAndSplitTemplatesRemainCandidatesAfterReopening() {
        MemoryPreferences preferences = new MemoryPreferences();
        TemplateStore store = store(preferences);
        store.save(whole("whole", "P/N: A"));
        store.save(split("split"));
        assertTrue(preferences.getString("custom", "").contains("selection"));
        TemplateStore reopened = store(preferences);
        List<LabelTemplate> candidates = reopened.getAutomaticCandidates();
        assertEquals(2, candidates.size());
        assertEquals("whole", candidates.get(0).id);
        assertEquals("split", candidates.get(1).id);
        assertNull(candidates.get(0).annotations.get(LabelFields.Field.MODEL).selection);
        TemplateAnnotation part = candidates.get(1).annotations.get(LabelFields.Field.BATCH);
        assertEquals("LOT_B", part.line.text);
        assertEquals("MODEL_A/LOT_B", part.sourceLine().text);
        assertEquals("/", part.selection.delimiter);
        assertEquals(1, part.selection.partIndex);
        assertEquals(2, part.selection.partCount);
        assertTrue(reopened.isAutoMatching());
        try { candidates.clear(); fail(); } catch (UnsupportedOperationException expected) { /* snapshot */ }
    }

    @Test public void manualModeChangesSelectionWithoutRemovingAutomaticCandidates() {
        MemoryPreferences preferences = new MemoryPreferences();
        TemplateStore store = store(preferences);
        store.save(whole("a", "A")); store.save(split("b"));
        store.select("a"); store.setAutoMatching(false);
        TemplateStore reopened = store(preferences);
        assertFalse(reopened.isAutoMatching());
        assertEquals("a", reopened.getSelected().id);
        assertEquals(2, reopened.getAutomaticCandidates().size());
        reopened.setAutoMatching(true);
        assertTrue(store(preferences).isAutoMatching());
        assertEquals(2, store(preferences).getAutomaticCandidates().size());
    }

    @Test public void updatingAndDeletingTemplatesRefreshPersistedCandidatesWithoutDuplicates() {
        MemoryPreferences preferences = new MemoryPreferences();
        TemplateStore store = store(preferences);
        store.save(whole("a", "OLD")); store.save(split("b"));
        store.save(whole("a", "NEW"));
        assertEquals(2, store(preferences).getAutomaticCandidates().size());
        assertEquals("NEW", store(preferences).getAutomaticCandidates().get(0).annotations.get(LabelFields.Field.MODEL).line.text);
        store.save(new LabelTemplate("a", "已移除标注", "", EnumSet.of(LabelFields.Field.MODEL), Collections.emptyMap()));
        assertEquals(1, store(preferences).getAutomaticCandidates().size());
        assertEquals("b", store(preferences).getAutomaticCandidates().get(0).id);
        store.select("b"); store.delete("b");
        assertTrue(store(preferences).getAutomaticCandidates().isEmpty());
        assertEquals(LabelTemplate.GENERAL_ID, store(preferences).getSelected().id);
        assertEquals(3, store(preferences).getAll().size());
    }

    @Test public void enablingWithoutCandidatesExplainsRequiredStepsAndDoesNotWriteTheMode() {
        MemoryPreferences preferences = new MemoryPreferences();
        TemplateStore store = store(preferences);
        try { store.setAutoMatching(true); fail(); }
        catch (IllegalStateException expected) {
            assertEquals("没有可用的标注模板，请先指定至少一个字段，确认标注并保存模板", expected.getMessage());
        }
        assertFalse(preferences.contains("auto_match"));
        assertFalse(store(preferences).isAutoMatching());
        store.setAutoMatching(false);
        try { store.setAutoMatching(true); fail(); } catch (IllegalStateException expected) { /* still no candidate */ }
        assertTrue(preferences.contains("auto_match"));
        assertFalse(preferences.getBoolean("auto_match", true));
        store.save(whole("valid", "A"));
        store.setAutoMatching(true);
        assertTrue(store(preferences).isAutoMatching());
    }

    @Test public void referenceValidationFailurePreservesExistingStoredTemplates() {
        MemoryPreferences preferences = new MemoryPreferences();
        TemplateStore store = store(preferences);
        store.save(whole("saved", "A"));
        String before = preferences.getString("custom", "");
        TemplateStore missingImages = new TemplateStore(preferences, name -> false);
        try { missingImages.save(split("new")); fail(); }
        catch (IllegalArgumentException expected) { assertTrue(expected.getMessage().contains("样图")); }
        assertEquals(before, preferences.getString("custom", ""));
        assertEquals(1, store(preferences).getAutomaticCandidates().size());
    }

    @Test public void deletingTheLastCandidateAlsoDisablesExplicitAutomaticMode() {
        MemoryPreferences preferences = new MemoryPreferences();
        TemplateStore store = store(preferences);
        store.save(whole("last", "A")); store.setAutoMatching(true);
        store.delete("last");
        TemplateStore reopened = store(preferences);
        assertTrue(reopened.getAutomaticCandidates().isEmpty());
        assertFalse(reopened.isAutoMatching());
        assertTrue(preferences.contains("auto_match"));
        assertFalse(preferences.getBoolean("auto_match", true));
    }

    @Test public void removingTheLastSavedAnnotationAlsoDisablesExplicitAutomaticMode() {
        MemoryPreferences preferences = new MemoryPreferences();
        TemplateStore store = store(preferences);
        store.save(whole("last", "A")); store.setAutoMatching(true);
        store.save(new LabelTemplate("last", "保留文字提示", "", EnumSet.of(LabelFields.Field.MODEL), Collections.emptyMap()));
        TemplateStore reopened = store(preferences);
        assertEquals(3, reopened.getAll().size());
        assertTrue(reopened.getAutomaticCandidates().isEmpty());
        assertFalse(reopened.isAutoMatching());
        assertFalse(preferences.getBoolean("auto_match", true));
    }


    private static TemplateStore store(MemoryPreferences preferences) { return new TemplateStore(preferences, name -> true); }

    private static String image() { return "template-sample-" + String.join("", Collections.nCopies(64, "a")) + ".jpg"; }

    private static LabelTemplate whole(String id, String text) {
        EnumMap<LabelFields.Field, TemplateAnnotation> annotations = new EnumMap<>(LabelFields.Field.class);
        annotations.put(LabelFields.Field.MODEL, new TemplateAnnotation(new TextLine(text, 100, 100, 900, 150)));
        return new LabelTemplate(id, id, "", EnumSet.of(LabelFields.Field.MODEL), Collections.emptyMap(), image(), annotations);
    }

    private static LabelTemplate split(String id) {
        TextLine line = new TextLine("MODEL_A/LOT_B", 100, 100, 900, 150);
        EnumMap<LabelFields.Field, TemplateAnnotation> annotations = new EnumMap<>(LabelFields.Field.class);
        annotations.put(LabelFields.Field.MODEL, new TemplateAnnotation(TextLineSelection.of(line, "/", 0)));
        annotations.put(LabelFields.Field.BATCH, new TemplateAnnotation(TextLineSelection.of(line, "/", 1)));
        return new LabelTemplate(id, id, "", EnumSet.of(LabelFields.Field.MODEL, LabelFields.Field.BATCH), Collections.emptyMap(), image(), annotations);
    }

    /** Snapshot semantics mirror SharedPreferences; sets cannot leak mutable references. */
    private static final class MemoryPreferences implements SharedPreferences {
        private final Map<String, Object> values = new HashMap<>();
        private final Set<OnSharedPreferenceChangeListener> listeners = new HashSet<>();
        @Override public synchronized Map<String, ?> getAll() {
            Map<String, Object> snapshot = new HashMap<>();
            for (Map.Entry<String, Object> entry : values.entrySet()) snapshot.put(entry.getKey(), copy(entry.getValue()));
            return snapshot;
        }
        @Override public synchronized String getString(String key, String fallback) { return values.containsKey(key) ? (String) values.get(key) : fallback; }
        @SuppressWarnings("unchecked") @Override public synchronized Set<String> getStringSet(String key, Set<String> fallback) {
            Set<String> result = values.containsKey(key) ? (Set<String>) values.get(key) : fallback;
            return result == null ? null : new HashSet<>(result);
        }
        @Override public synchronized int getInt(String key, int fallback) { return values.containsKey(key) ? (Integer) values.get(key) : fallback; }
        @Override public synchronized long getLong(String key, long fallback) { return values.containsKey(key) ? (Long) values.get(key) : fallback; }
        @Override public synchronized float getFloat(String key, float fallback) { return values.containsKey(key) ? (Float) values.get(key) : fallback; }
        @Override public synchronized boolean getBoolean(String key, boolean fallback) { return values.containsKey(key) ? (Boolean) values.get(key) : fallback; }
        @Override public synchronized boolean contains(String key) { return values.containsKey(key); }
        @Override public Editor edit() { return new MemoryEditor(); }
        @Override public synchronized void registerOnSharedPreferenceChangeListener(OnSharedPreferenceChangeListener listener) { listeners.add(listener); }
        @Override public synchronized void unregisterOnSharedPreferenceChangeListener(OnSharedPreferenceChangeListener listener) { listeners.remove(listener); }
        private static Object copy(Object value) { return value instanceof Set ? new HashSet<>((Set<?>) value) : value; }

        private final class MemoryEditor implements Editor {
            private final Map<String, Object> changes = new HashMap<>();
            private boolean clear;
            @Override public Editor putString(String key, String value) { changes.put(key, value); return this; }
            @Override public Editor putStringSet(String key, Set<String> value) { changes.put(key, copy(value)); return this; }
            @Override public Editor putInt(String key, int value) { changes.put(key, value); return this; }
            @Override public Editor putLong(String key, long value) { changes.put(key, value); return this; }
            @Override public Editor putFloat(String key, float value) { changes.put(key, value); return this; }
            @Override public Editor putBoolean(String key, boolean value) { changes.put(key, value); return this; }
            @Override public Editor remove(String key) { changes.put(key, null); return this; }
            @Override public Editor clear() { clear = true; return this; }
            @Override public boolean commit() {
                List<OnSharedPreferenceChangeListener> notify;
                synchronized (MemoryPreferences.this) {
                    if (clear) values.clear();
                    for (Map.Entry<String, Object> entry : changes.entrySet()) {
                        if (entry.getValue() == null) values.remove(entry.getKey());
                        else values.put(entry.getKey(), copy(entry.getValue()));
                    }
                    notify = new ArrayList<>(listeners);
                }
                for (String key : changes.keySet()) for (OnSharedPreferenceChangeListener listener : notify) {
                    listener.onSharedPreferenceChanged(MemoryPreferences.this, key);
                }
                return true;
            }
            @Override public void apply() { commit(); }
        }
    }
}
