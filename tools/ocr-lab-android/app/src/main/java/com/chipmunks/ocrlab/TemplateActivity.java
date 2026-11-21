package com.chipmunks.ocrlab;

import android.graphics.Color;
import android.graphics.Typeface;
import android.content.Intent;
import android.os.Bundle;
import android.text.InputFilter;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.appcompat.widget.SwitchCompat;

import java.util.EnumMap;
import java.util.EnumSet;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;
import org.json.JSONObject;

/** One vertical scroller owns both the template list and each editing form. */
public final class TemplateActivity extends AppCompatActivity {
    static final String EXTRA_SAMPLE_IMAGE = "templateSampleImage";
    private static final ExecutorService WORKER = Executors.newSingleThreadExecutor();
    private final Map<LabelFields.Field, CheckBox> checks = new EnumMap<>(LabelFields.Field.class);
    private final Map<LabelFields.Field, EditText> hints = new EnumMap<>(LabelFields.Field.class);
    private TemplateStore store;
    private ScrollView scroll;
    private LinearLayout content;
    private LinearLayout footer;
    private TextView pageTitle;
    private Button backButton;
    private TextView status;
    private TextView formFeedback;
    private EditText name;
    private EditText supplier;
    private String editingId;
    private String draftBaseline = "";
    private String sampleImageName = "";
    private final EnumMap<LabelFields.Field, TemplateAnnotation> annotations = new EnumMap<>(LabelFields.Field.class);
    private TextView annotationStatus;
    private boolean saving;
    private boolean closed;

    private final ActivityResultLauncher<Intent> annotationEditor = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(), response -> {
                if (closed || isFinishing() || response.getResultCode() != RESULT_OK
                        || response.getData() == null || editingId == null) return;
                try {
                    LabelTemplate annotated = LabelTemplate.fromJson(response.getData().getStringExtra(AnnotationActivity.EXTRA_RESULT_TEMPLATE));
                    if (!editingId.equals(annotated.id)) throw new IllegalArgumentException("标注结果不属于当前模板");
                    sampleImageName = annotated.sampleImageName;
                    annotations.clear(); annotations.putAll(annotated.annotations);
                    for (LabelFields.Field field : annotations.keySet()) checks.get(field).setChecked(true);
                    refreshAnnotationStatus();
                    formFeedback.setText(annotations.isEmpty() ? "尚无字段标注，保存后仅可手动使用。"
                            : "已确认 " + annotations.size() + " 项标注，点击“保存模板”后可自动匹配。");
                } catch (JSONException | IllegalArgumentException error) {
                    formFeedback.setText("未能读取标注结果，原模板草稿仍保留。");
                }
            });

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING);
        store = new TemplateStore(this);
        buildScreen();
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                requestReturn();
            }
        });
        if (state != null && state.containsKey("editingId")) restoreDraft(state);
        else showList("");
    }

    private void buildScreen() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(LabUi.PAGE);
        LinearLayout page = new LinearLayout(this) {
            @Override protected void onMeasure(int widthSpec, int heightSpec) {
                int width = Math.min(View.MeasureSpec.getSize(widthSpec), LabUi.dp(TemplateActivity.this, 640));
                super.onMeasure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), heightSpec);
            }
        };
        page.setOrientation(LinearLayout.VERTICAL);
        root.addView(page, new FrameLayout.LayoutParams(-1, -1, Gravity.CENTER_HORIZONTAL));
        LinearLayout header = new LinearLayout(this);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(LabUi.dp(this, 14), LabUi.dp(this, 6), LabUi.dp(this, 14), LabUi.dp(this, 6));
        backButton = LabUi.button(this, "返回", false);
        backButton.setOnClickListener(view -> requestReturn());
        header.addView(backButton, new LinearLayout.LayoutParams(-2, -2));
        pageTitle = LabUi.text(this, "识别模板", 20);
        pageTitle.setTypeface(null, Typeface.BOLD);
        LinearLayout.LayoutParams titleParams = new LinearLayout.LayoutParams(0, -2, 1);
        titleParams.setMarginStart(LabUi.dp(this, 10));
        header.addView(pageTitle, titleParams);
        page.addView(header, new LinearLayout.LayoutParams(-1, -2));
        scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setFocusableInTouchMode(true);
        int padding = LabUi.dp(this, 14);
        content.setPadding(padding, padding, padding, padding);
        scroll.addView(content, new FrameLayout.LayoutParams(-1, -2, Gravity.TOP | Gravity.CENTER_HORIZONTAL));
        page.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
        footer = new LinearLayout(this);
        footer.setOrientation(LinearLayout.VERTICAL);
        footer.setPadding(padding, LabUi.dp(this, 6), padding, LabUi.dp(this, 6));
        footer.setBackgroundColor(Color.WHITE);
        page.addView(footer, new LinearLayout.LayoutParams(-1, -2));
        LabUi.setRoot(this, root);
    }

    private void reset(String heading) {
        content.removeAllViews();
        checks.clear();
        hints.clear();
        pageTitle.setText(heading);
        footer.removeAllViews();
        footer.setVisibility(View.GONE);
        formFeedback = null;
        status = LabUi.text(this, "", 14);
        status.setTextColor(LabUi.MUTED);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        add(content, status, 8);
        scroll.scrollTo(0, 0);
    }

    private void showList(String message) {
        editingId = null;
        hideKeyboard();
        reset("识别模板");
        status.setText(message.isEmpty() ? "选择需要提取的字段；自定义模板可填写供应商、字段别名与版面位置提示。" : message);
        SwitchCompat automatic = new SwitchCompat(this);
        automatic.setText("自动匹配模板"); automatic.setTextColor(LabUi.INK); automatic.setTextSize(15);
        automatic.setMinHeight(LabUi.dp(this, 48));
        add(content, automatic, 6);
        TextView modeHelp = LabUi.text(this, "自动匹配会在全部已保存标注的模板中选择。卡片可直接启用自动匹配；“手动使用”会切回手动模式。", 13);
        modeHelp.setTextColor(LabUi.MUTED); add(content, modeHelp, 2);
        Button create = LabUi.button(this, "新建模板", true);
        create.setOnClickListener(view -> edit(null, false));
        add(content, create, 10);
        try {
            LabelTemplate selected = store.getSelected();
            boolean autoMatching = store.isAutoMatching();
            int candidateCount = store.getAutomaticCandidates().size();
            modeHelp.setText("已保存 " + candidateCount + " 个可用标注模板。自动匹配会在它们之间选择。"
                    + "\n卡片可直接启用自动匹配；“手动使用”会切回手动模式。");
            automatic.setChecked(autoMatching);
            automatic.setOnCheckedChangeListener((button, checked) -> {
                try { store.setAutoMatching(checked); showList(checked ? "已开启自动匹配模板。" : "已切换为手动选择模板。"); }
                catch (IllegalStateException error) { showList(error.getMessage()); }
            });
            for (LabelTemplate template : store.getAll()) {
                LinearLayout card = new LinearLayout(this);
                card.setOrientation(LinearLayout.VERTICAL);
                card.setBackground(LabUi.background(this, Color.WHITE, LabUi.BORDER));
                int padding = LabUi.dp(this, 12);
                card.setPadding(padding, padding, padding, padding);
                boolean current = template.id.equals(selected.id);
                TextView title = LabUi.text(this, template.name + (current ? (autoMatching ? " · 手动备用" : " · 当前使用") : ""), 16);
                title.setTypeface(null, Typeface.BOLD);
                card.addView(title);
                StringBuilder fields = new StringBuilder();
                for (LabelFields.Field field : template.selected) {
                    if (fields.length() > 0) fields.append("、");
                    fields.append(field.label);
                }
                TextView detail = LabUi.text(this, (template.supplier.isEmpty() ? "" : "供应商：" + template.supplier + "\n")
                        + template.selected.size() + " 字段：" + fields
                        + (template.isBuiltin() ? "\n内置模板仅支持手动使用。"
                        : template.annotations.isEmpty() ? "\n尚未保存点图标注，暂不能自动匹配。"
                        : "\n已保存 " + template.annotations.size() + " 项标注 · "
                                + (autoMatching ? "已参与自动匹配" : "可启用自动匹配")), 13);
                detail.setTextColor(LabUi.MUTED);
                add(card, detail, 5);
                Button use = LabUi.button(this, current && !autoMatching ? "已选用" : "手动使用", !current);
                use.setEnabled(!current || autoMatching);
                use.setOnClickListener(view -> {
                    try { store.select(template.id); store.setAutoMatching(false); showList("已手动选用：" + template.name); }
                    catch (IllegalStateException | IllegalArgumentException error) { status.setText(error.getMessage()); }
                });
                Button edit = LabUi.button(this, template.isBuiltin() ? "另存新模板" : "编辑", false);
                edit.setOnClickListener(view -> edit(template, template.isBuiltin()));
                if (template.isBuiltin()) add(card, row(use, edit), 10);
                else {
                    Button remove = LabUi.button(this, "删除", false);
                    remove.setOnClickListener(view -> confirmDelete(template));
                    if (!template.annotations.isEmpty()) {
                        Button enableAuto = LabUi.button(this, autoMatching ? "已参与自动匹配" : "启用自动匹配", !autoMatching);
                        enableAuto.setEnabled(!autoMatching);
                        enableAuto.setOnClickListener(view -> {
                            try {
                                store.setAutoMatching(true);
                                showList("已开启自动匹配，将在 " + candidateCount + " 个已保存标注的模板中识别；无需逐个点击启用。");
                            } catch (IllegalStateException error) { status.setText(error.getMessage()); }
                        });
                        add(card, row(enableAuto, use), 10);
                        add(card, row(edit, remove), 6);
                    } else add(card, row(use, edit, remove), 10);
                }
                add(content, card, 10);
            }
        } catch (IllegalStateException error) {
            automatic.setEnabled(false); create.setEnabled(false); status.setText(error.getMessage());
        }
    }

    private void edit(LabelTemplate template, boolean copy) {
        hideKeyboard();
        editingId = template == null || copy ? "custom_" + UUID.randomUUID().toString().replace("-", "") : template.id;
        annotations.clear();
        if (template != null) annotations.putAll(template.annotations);
        sampleImageName = template != null && !template.sampleImageName.isEmpty()
                ? template.sampleImageName : getIntent().getStringExtra(EXTRA_SAMPLE_IMAGE);
        if (!LabelTemplate.validSampleImageName(sampleImageName)) sampleImageName = "";
        reset(template == null || copy ? "新建模板" : "编辑模板");
        status.setText("勾选需要的字段，提示中可填写标签上的字段别名、所在区域或相邻文字。未勾选字段不会提取或输出。"
                + "\n例如：型号提示“P/N，标签左上”；日期代码提示“D/C，原样保留 2644”。");
        name = input(60);
        name.setText(template == null ? "" : template.name + (copy ? " 副本" : ""));
        addField(content, "模板名称", name);
        supplier = input(120);
        supplier.setHint("可留空");
        supplier.setText(template == null ? "" : template.supplier);
        addField(content, "供应商", supplier);
        Button teach = LabUi.button(this, "点图指定字段", false);
        teach.setOnClickListener(view -> openAnnotations());
        add(content, teach, 12);
        annotationStatus = LabUi.text(this, "", 13);
        annotationStatus.setTextColor(LabUi.MUTED);
        add(content, annotationStatus, 5);
        EnumSet<LabelFields.Field> selected = template == null ? LabelTemplate.builtins().get(1).selectedFields() : template.selectedFields();
        for (LabelFields.Field field : LabelFields.Field.values()) {
            CheckBox check = new CheckBox(this);
            check.setText(field == LabelFields.Field.DATE_CODE ? "日期代码（D/C、周次，原样）"
                    : field == LabelFields.Field.PRODUCTION_DATE ? "生产日期（明确生产年月日）" : field.label);
            check.setTextSize(15);
            check.setTextColor(LabUi.INK);
            check.setMinHeight(LabUi.dp(this, 48));
            check.setSaveEnabled(false);
            check.setChecked(selected.contains(field));
            add(content, check, 10);
            EditText hint = input(256);
            hint.setHint("别名或版面提示，可留空");
            hint.setText(template == null || !template.hints.containsKey(field) ? "" : template.hints.get(field));
            hint.setEnabled(check.isChecked());
            hint.setContentDescription(field.label + "提示");
            check.setOnCheckedChangeListener((button, checked) -> {
                hint.setEnabled(checked);
                refreshAnnotationStatus();
            });
            add(content, hint, 2);
            checks.put(field, check);
            hints.put(field, hint);
        }
        formFeedback = LabUi.text(this, "", 14);
        formFeedback.setTextColor(LabUi.MUTED);
        formFeedback.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        footer.addView(formFeedback, new LinearLayout.LayoutParams(-1, -2));
        Button save = LabUi.button(this, "保存模板", true);
        save.setOnClickListener(view -> save());
        Button cancel = LabUi.button(this, "取消编辑", false);
        cancel.setOnClickListener(view -> requestReturn());
        add(footer, row(cancel, save), 6);
        footer.setVisibility(View.VISIBLE);
        refreshAnnotationStatus();
        draftBaseline = draftState();
    }

    private void save() {
        if (closed || saving || editingId == null || isFinishing()) return;
        try {
            LabelTemplate template = collectDraft(false);
            int dropped = annotations.size() - template.annotations.size();
            if (dropped > 0) {
                String expectedId = editingId;
                new AlertDialog.Builder(this).setTitle("有标注字段已取消勾选")
                        .setMessage("本次保存将移除 " + dropped + " 项未勾选字段的标注。"
                                + (template.annotations.isEmpty() ? "保存后此模板无法自动匹配，仅可手动使用。" : "其他标注会保留。"))
                        .setNegativeButton("继续编辑", null)
                        .setPositiveButton("确认保存", (dialog, which) -> {
                            if (!closed && !saving && !isFinishing() && expectedId.equals(editingId)) persistTemplate(template);
                        }).show();
            } else persistTemplate(template);
        } catch (IllegalArgumentException error) { formFeedback.setText(error.getMessage()); }
    }

    private void persistTemplate(LabelTemplate template) {
            saving = true;
            formFeedback.setText("正在保存模板…");
            setFormEnabled(content, false);
            setFormEnabled(footer, false);
            backButton.setEnabled(false);
            WORKER.execute(() -> {
                String message;
                boolean success = false;
                try {
                    store.save(template);
                    try {
                        boolean auto = store.isAutoMatching();
                        if (!auto) store.select(template.id);
                        message = "已保存：" + template.name + "。"
                                + (template.annotations.isEmpty() ? "没有字段标注，仅可手动使用。"
                                : "已保存 " + template.annotations.size() + " 项标注，"
                                    + (auto ? "已加入自动匹配。" : "可点击“启用自动匹配”。"));
                        success = true;
                    }
                    catch (IllegalStateException error) { message = "模板已保存，但未能切换，请重新选择。"; }
                } catch (IllegalArgumentException | IllegalStateException error) { message = error.getMessage(); }
                final String resultMessage = message;
                final boolean saved = success;
                runOnUiThread(() -> {
                    if (closed) return;
                    saving = false; setFormEnabled(content, true);
                    setFormEnabled(footer, true);
                    backButton.setEnabled(true);
                    for (LabelFields.Field field : LabelFields.Field.values()) hints.get(field).setEnabled(checks.get(field).isChecked());
                    if (saved) { showList(resultMessage); setResult(RESULT_OK); }
                    else formFeedback.setText(resultMessage);
                });
            });
    }

    private LabelTemplate collectDraft(boolean allowUnnamed) {
        EnumSet<LabelFields.Field> selected = EnumSet.noneOf(LabelFields.Field.class);
        EnumMap<LabelFields.Field, String> descriptions = new EnumMap<>(LabelFields.Field.class);
        for (LabelFields.Field field : LabelFields.Field.values()) if (checks.get(field).isChecked()) {
            selected.add(field);
            String hint = hints.get(field).getText().toString().trim();
            if (!hint.isEmpty()) descriptions.put(field, hint);
        }
        EnumMap<LabelFields.Field, TemplateAnnotation> enabled = new EnumMap<>(LabelFields.Field.class);
        for (LabelFields.Field field : selected) if (annotations.containsKey(field)) enabled.put(field, annotations.get(field));
        String draftName = name.getText().toString().trim();
        if (allowUnnamed && draftName.isEmpty()) draftName = "未命名草稿";
        if (allowUnnamed && selected.isEmpty()) selected.add(LabelFields.Field.MODEL);
        return new LabelTemplate(editingId, draftName, supplier.getText().toString().trim(), selected, descriptions,
                enabled.isEmpty() ? "" : sampleImageName, enabled);
    }

    private void openAnnotations() {
        hideKeyboard();
        try {
            annotationEditor.launch(new Intent(this, AnnotationActivity.class)
                    .putExtra(AnnotationActivity.EXTRA_TEMPLATE, collectDraft(true).toJson().toString())
                    .putExtra(AnnotationActivity.EXTRA_SAMPLE_IMAGE, sampleImageName));
        } catch (IllegalArgumentException | JSONException error) { formFeedback.setText(error.getMessage()); }
    }

    private void refreshAnnotationStatus() {
        if (annotationStatus == null) return;
        int active = 0;
        for (LabelFields.Field field : annotations.keySet()) {
            CheckBox check = checks.get(field);
            if (check != null && check.isChecked()) active++;
        }
        annotationStatus.setText(annotations.isEmpty()
                ? "尚未指定字段。定位出文字不等于完成标注，请点图选择文字并指定字段。"
                : "有效标注 " + active + " 项"
                        + (active < annotations.size() ? "，另有 " + (annotations.size() - active) + " 项因取消勾选而不参与保存。" : "。")
                        + "保存模板后才可自动匹配。");
        if (formFeedback != null && !saving) formFeedback.setText(active == 0
                ? "没有有效标注，保存后仅可手动使用。" : "有效标注 " + active + " 项，保存后可自动匹配。");
    }

    private String draftState() {
        try {
            JSONObject snapshot = new JSONObject().put("name", name.getText().toString())
                    .put("supplier", supplier.getText().toString()).put("sample", sampleImageName);
            for (LabelFields.Field field : LabelFields.Field.values()) {
                snapshot.put(field.key, new JSONObject().put("checked", checks.get(field).isChecked())
                        .put("hint", hints.get(field).getText().toString())
                        .put("annotation", annotations.containsKey(field) ? annotations.get(field).toJson() : JSONObject.NULL));
            }
            return snapshot.toString();
        } catch (JSONException error) { return ""; }
    }

    private void requestReturn() {
        if (closed || saving || isFinishing()) return;
        hideKeyboard();
        if (editingId == null) { finish(); return; }
        if (draftBaseline.equals(draftState())) { showList(""); return; }
        new AlertDialog.Builder(this).setTitle("模板修改尚未保存")
                .setMessage("确认标注只是返回模板草稿。保存模板后，这些字段标注才能用于自动匹配。")
                .setPositiveButton("保存模板", (dialog, which) -> save())
                .setNegativeButton("放弃修改", (dialog, which) -> showList("已放弃未保存的模板修改。"))
                .setNeutralButton("继续编辑", null).show();
    }

    private void setFormEnabled(View view, boolean enabled) {
        view.setEnabled(enabled);
        if (view instanceof android.view.ViewGroup) {
            android.view.ViewGroup group = (android.view.ViewGroup) view;
            for (int index = 0; index < group.getChildCount(); index++) setFormEnabled(group.getChildAt(index), enabled);
        }
    }

    private void confirmDelete(LabelTemplate template) {
        boolean removesLastCandidate = !template.annotations.isEmpty() && store.getAutomaticCandidates().size() == 1;
        new AlertDialog.Builder(this).setTitle("删除模板")
                .setMessage("删除“" + template.name + "”？当前使用的模板被删除后会切回通用模板。"
                        + (removesLastCandidate ? "这是最后一个已标注模板，删除后将关闭自动匹配。" : ""))
                .setNegativeButton("取消", null).setPositiveButton("删除", (dialog, which) -> {
                    try { store.delete(template.id); showList(removesLastCandidate ? "已删除模板，自动匹配已关闭；可先手动使用其他模板。" : "已删除模板。"); }
                    catch (IllegalArgumentException | IllegalStateException error) { status.setText(error.getMessage()); }
                }).show();
    }

    private EditText input(int limit) {
        EditText editor = new EditText(this);
        editor.setId(View.generateViewId());
        editor.setSingleLine(true);
        editor.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        editor.setTextSize(15);
        editor.setTextColor(LabUi.INK);
        editor.setMinHeight(LabUi.dp(this, 48));
        editor.setSaveEnabled(false);
        editor.setFilters(new InputFilter[] {new InputFilter.LengthFilter(limit)});
        editor.setPadding(LabUi.dp(this, 10), LabUi.dp(this, 8), LabUi.dp(this, 10), LabUi.dp(this, 8));
        editor.setBackground(LabUi.background(this, Color.WHITE, LabUi.BORDER));
        return editor;
    }

    private void addField(LinearLayout parent, String label, EditText editor) {
        TextView title = LabUi.text(this, label, 14);
        title.setLabelFor(editor.getId());
        add(parent, title, 14);
        add(parent, editor, 4);
    }

    private void add(LinearLayout parent, View view, int topDp) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.topMargin = LabUi.dp(this, topDp);
        parent.addView(view, params);
    }

    private LinearLayout row(Button... buttons) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        for (int index = 0; index < buttons.length; index++) {
            LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0, -2, 1);
            if (index > 0) params.setMarginStart(LabUi.dp(this, 6));
            row.addView(buttons[index], params);
        }
        return row;
    }

    private void hideKeyboard() {
        android.view.inputmethod.InputMethodManager manager = getSystemService(android.view.inputmethod.InputMethodManager.class);
        if (manager != null) manager.hideSoftInputFromWindow(content.getWindowToken(), 0);
        content.clearFocus();
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        if (editingId != null) {
            state.putString("editingId", editingId);
            state.putString("draftBaseline", draftBaseline);
            state.putString("draftName", name.getText().toString());
            state.putString("draftSupplier", supplier.getText().toString());
            state.putString("sampleImageName", sampleImageName);
            try {
                JSONObject marked = new JSONObject();
                for (Map.Entry<LabelFields.Field, TemplateAnnotation> entry : annotations.entrySet()) {
                    marked.put(entry.getKey().key, entry.getValue().toJson());
                }
                state.putString("draftAnnotations", marked.toString());
            } catch (JSONException ignored) { /* Validated annotations contain only JSON-safe values. */ }
            for (LabelFields.Field field : LabelFields.Field.values()) {
                state.putBoolean("selected_" + field.key, checks.get(field).isChecked());
                state.putString("hint_" + field.key, hints.get(field).getText().toString());
            }
        }
        super.onSaveInstanceState(state);
    }

    private void restoreDraft(Bundle state) {
        edit(null, false);
        editingId = state.getString("editingId");
        name.setText(state.getString("draftName", ""));
        supplier.setText(state.getString("draftSupplier", ""));
        sampleImageName = state.getString("sampleImageName", "");
        annotations.clear();
        try {
            JSONObject marked = new JSONObject(state.getString("draftAnnotations", "{}"));
            for (LabelFields.Field field : LabelFields.Field.values()) if (marked.has(field.key)) {
                annotations.put(field, TemplateAnnotation.fromJson(marked.getJSONObject(field.key)));
            }
        } catch (JSONException error) { annotations.clear(); }
        for (LabelFields.Field field : LabelFields.Field.values()) {
            checks.get(field).setChecked(state.getBoolean("selected_" + field.key));
            hints.get(field).setText(state.getString("hint_" + field.key, ""));
        }
        refreshAnnotationStatus();
        draftBaseline = state.getString("draftBaseline", draftState());
    }

    @Override protected void onDestroy() { closed = true; super.onDestroy(); }
}
