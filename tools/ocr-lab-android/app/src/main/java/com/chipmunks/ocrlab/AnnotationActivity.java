package com.chipmunks.ocrlab;

import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputFilter;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.EnumSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Teach field meanings on a reference image. No template is persisted until its parent form saves. */
public final class AnnotationActivity extends AppCompatActivity {
    static final String EXTRA_TEMPLATE = "templateDraft";
    static final String EXTRA_SAMPLE_IMAGE = "sampleImage";
    static final String EXTRA_RESULT_TEMPLATE = "annotatedTemplate";
    private static final ExecutorService WORKER = Executors.newSingleThreadExecutor();
    private final EnumMap<LabelFields.Field, TemplateAnnotation> assignments = new EnumMap<>(LabelFields.Field.class);
    private final List<TextLine> lines = new ArrayList<>();
    private TemplateImageStore images;
    private LabelTemplate draft;
    private String sampleImageName = "";
    private Bitmap photo;
    private CloudLabelClient activeClient;
    private volatile int generation;
    private volatile boolean closed;
    private boolean busy;
    private boolean choosingImage;
    private boolean loadedLines;
    private String initialAnnotationState;
    private TextView status;
    private TextView assignmentCount;
    private LabelImageView preview;
    private LinearLayout markedList;
    private ProgressBar progress;
    private Button take, pick, locate, chooseLine, done;

    private final ActivityResultLauncher<String[]> imagePicker = registerForActivityResult(
            new ActivityResultContracts.OpenDocument(), uri -> {
                if (closed || isFinishing()) return;
                choosingImage = false; updateActions();
                if (uri != null) loadNewPhoto(uri, null, LabelImageProcessor.Source.ALBUM);
            });
    private final ActivityResultLauncher<Intent> camera = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(), response -> {
                if (closed || isFinishing()) return;
                choosingImage = false; updateActions();
                if (response.getResultCode() != RESULT_OK || response.getData() == null) return;
                String name = response.getData().getStringExtra(CaptureActivity.PHOTO_NAME);
                if (name == null || !name.matches("ocr-capture-[0-9]+\\.jpg")) {
                    status.setText("未取得拍摄结果，原样图仍保留。"); return;
                }
                File original = new File(getCacheDir(), name);
                loadNewPhoto(Uri.fromFile(original), original, CaptureActivity.photoSource(response.getData()));
            });

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING);
        images = new TemplateImageStore(this);
        try {
            draft = LabelTemplate.fromJson(state == null ? getIntent().getStringExtra(EXTRA_TEMPLATE) : state.getString("draft"));
            assignments.putAll(draft.annotations);
            sampleImageName = state == null ? getIntent().getStringExtra(EXTRA_SAMPLE_IMAGE) : state.getString("sample", "");
            if (!draft.sampleImageName.isEmpty()) sampleImageName = draft.sampleImageName;
            if (!LabelTemplate.validSampleImageName(sampleImageName)) sampleImageName = "";
            if (state != null) {
                loadedLines = state.getBoolean("loadedLines");
                if (loadedLines) lines.addAll(TextLines.parseContent(state.getString("lines", "{\"lines\":[]}")).lines);
            }
        } catch (JSONException | IllegalArgumentException error) { finish(); return; }
        initialAnnotationState = state == null ? annotationState() : state.getString("initialAnnotationState", annotationState());
        buildScreen();
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() { requestReturn(); }
        });
        if (!loadedLines) readCachedLines();
        seedAssignedLines();
        renderAssignments();
        if (!sampleImageName.isEmpty()) loadSavedPhoto(state == null && assignments.isEmpty() && !loadedLines);
        else status.setText("请先拍摄或选择一张标签样图，再点图片上的文字指定字段。");
    }

    private void buildScreen() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(LabUi.PAGE);
        LinearLayout page = new LinearLayout(this) {
            @Override protected void onMeasure(int widthSpec, int heightSpec) {
                int width = Math.min(View.MeasureSpec.getSize(widthSpec), LabUi.dp(AnnotationActivity.this, 640));
                super.onMeasure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), heightSpec);
            }
        };
        page.setOrientation(LinearLayout.VERTICAL);
        root.addView(page, new FrameLayout.LayoutParams(-1, -1, Gravity.CENTER_HORIZONTAL));
        LinearLayout header = new LinearLayout(this);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(LabUi.dp(this, 14), LabUi.dp(this, 6), LabUi.dp(this, 14), LabUi.dp(this, 6));
        Button back = LabUi.button(this, "返回", false);
        back.setOnClickListener(view -> requestReturn());
        header.addView(back, new LinearLayout.LayoutParams(-2, -2));
        TextView title = LabUi.text(this, "点图指定字段", 20); title.setTypeface(null, Typeface.BOLD);
        LinearLayout.LayoutParams titleParams = new LinearLayout.LayoutParams(0, -2, 1);
        titleParams.setMarginStart(LabUi.dp(this, 10)); header.addView(title, titleParams);
        page.addView(header, new LinearLayout.LayoutParams(-1, -2));
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true); scroll.setBackgroundColor(LabUi.PAGE);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        int padding = LabUi.dp(this, 14); content.setPadding(padding, padding, padding, padding);
        scroll.addView(content, new FrameLayout.LayoutParams(-1, -2, Gravity.TOP | Gravity.CENTER_HORIZONTAL));
        TextView help = LabUi.text(this, "点击文字，可指定整行，也可按分隔符拆开后分别指定字段。"
                + "\n可双指或双击放大；确认标注后返回模板页，还需保存模板。", 14);
        help.setTextColor(LabUi.MUTED); add(content, help, 8);
        take = LabUi.button(this, "拍摄样图", false);
        pick = LabUi.button(this, "从相册选择", false);
        take.setOnClickListener(view -> requestImage(true)); pick.setOnClickListener(view -> requestImage(false));
        add(content, row(take, pick), 10);
        preview = new LabelImageView(this); preview.setBackground(LabUi.background(this, Color.WHITE, LabUi.BORDER));
        preview.enableAnnotations(this::selectRange); add(content, preview, 10);
        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setIndeterminate(true); progress.setVisibility(View.GONE); add(content, progress, 6);
        status = LabUi.text(this, "正在准备样图…", 14); status.setTextColor(LabUi.MUTED);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE); add(content, status, 8);
        locate = LabUi.button(this, "定位文字", false); locate.setOnClickListener(view -> requestLocate());
        chooseLine = LabUi.button(this, "文字列表", false); chooseLine.setOnClickListener(view -> selectFromList());
        add(content, row(locate, chooseLine), 10);
        TextView note = LabUi.text(this, "日期代码：D/C、Date Code 或周次原样保留。生产日期：标签明确给出的生产年月日，不自动换算周次。", 13);
        note.setTextColor(LabUi.MUTED); add(content, note, 10);
        markedList = new LinearLayout(this); markedList.setOrientation(LinearLayout.VERTICAL); add(content, markedList, 8);
        page.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
        LinearLayout footer = new LinearLayout(this); footer.setGravity(Gravity.CENTER_VERTICAL);
        footer.setPadding(LabUi.dp(this, 14), LabUi.dp(this, 6), LabUi.dp(this, 14), LabUi.dp(this, 6));
        footer.setBackgroundColor(Color.WHITE);
        assignmentCount = LabUi.text(this, "已标注 0 项", 14);
        footer.addView(assignmentCount, new LinearLayout.LayoutParams(0, -2, 1));
        done = LabUi.button(this, "确认标注", true); done.setOnClickListener(view -> finishAnnotations());
        LinearLayout.LayoutParams doneParams = new LinearLayout.LayoutParams(-2, -2);
        doneParams.setMarginStart(LabUi.dp(this, 10)); footer.addView(done, doneParams);
        page.addView(footer, new LinearLayout.LayoutParams(-1, -2));
        LabUi.setRoot(this, root); updateActions();
    }

    private void requestImage(boolean capture) {
        if (!canEdit()) return;
        final int job = generation;
        Runnable open = () -> {
            if (!canEdit() || !isCurrent(job)) return;
            choosingImage = true; updateActions();
            try {
                if (capture) camera.launch(new Intent(this, CaptureActivity.class));
                else imagePicker.launch(new String[] {"image/*"});
            } catch (RuntimeException error) {
                choosingImage = false; updateActions(); status.setText("无法打开图片来源，请重试。");
            }
        };
        if (assignments.isEmpty()) open.run();
        else new AlertDialog.Builder(this).setTitle("更换样图")
                .setMessage("新图片读取成功后会清空当前标注，需要重新指定字段。取消选择会保留原样图和标注。")
                .setNegativeButton("取消", null).setPositiveButton("继续", (dialog, which) -> open.run()).show();
    }

    private void loadSavedPhoto(boolean autoLocate) {
        final int job = startTask("正在读取模板样图…");
        final String imageName = sampleImageName;
        WORKER.execute(() -> {
            try {
                Bitmap bitmap = images.load(imageName);
                runOnUiThread(() -> {
                    if (!isCurrent(job)) { bitmap.recycle(); return; }
                    photo = bitmap; preview.display(photo); finishTask(); renderAssignments();
                    if (autoLocate) locateText();
                    else status.setText(loadedLines ? "点击图片上的文字指定字段，也可使用文字列表。"
                            : "已恢复已标注的文字。需要指定更多文字时，请点“定位文字”。");
                });
            } catch (IOException | RuntimeException error) { showError(job, "样图不存在或已损坏，请重新拍摄或选择样图。"); }
        });
    }

    private void loadNewPhoto(Uri uri, File original, LabelImageProcessor.Source photoSource) {
        final int job = startTask("正在读取新样图…");
        WORKER.execute(() -> {
            Bitmap decoded = null;
            Bitmap prepared = null;
            try {
                if (!isCurrent(job)) return;
                decoded = ImageLoader.load(getContentResolver(), uri, LabelImageProcessor.DECODE_EDGE);
                if (!isCurrent(job)) return;
                prepared = LabelImageProcessor.prepare(decoded, photoSource).bitmap;
                if (!isCurrent(job)) return;
                // Save the processed pixels first: all new line coordinates refer to this
                // canonical saved image. Existing sample images must never be re-cropped.
                String storedName = images.save(prepared);
                Bitmap canonical = images.load(storedName);
                runOnUiThread(() -> {
                    if (!isCurrent(job)) { canonical.recycle(); return; }
                    sampleImageName = storedName; photo = canonical;
                    assignments.clear(); lines.clear(); loadedLines = false;
                    preview.display(photo); finishTask(); renderAssignments(); locateText();
                });
            } catch (IOException | RuntimeException error) { showError(job, "无法读取新样图，原样图和标注仍保留。"); }
            catch (OutOfMemoryError error) { showError(job, "设备可用内存不足，原样图和标注仍保留。请关闭其他应用后重试。"); }
            finally {
                if (prepared != null && prepared != decoded && !prepared.isRecycled()) prepared.recycle();
                if (decoded != null && !decoded.isRecycled()) decoded.recycle();
                if (original != null) original.delete();
            }
        });
    }

    private void requestLocate() {
        if (photo == null || !canEdit()) return;
        if (assignments.isEmpty()) { locateText(false); return; }
        final int job = generation;
        new AlertDialog.Builder(this).setTitle("重新定位文字")
                .setMessage("已保存的标注框不会因为重新定位而自动变小。\n\n选择“保留标注”会保留原框并补充新定位文字；"
                        + "选择“清空重标”，会在新定位成功后清空本页旧标注，改用新框重新指定字段。定位失败会保留原内容。"
                        + "\n\n这一步只改当前草稿，仍需确认标注并保存模板。")
                .setNeutralButton("取消", null)
                .setNegativeButton("保留标注", (dialog, which) -> {
                    if (canEdit() && isCurrent(job)) locateText(false);
                })
                .setPositiveButton("清空重标", (dialog, which) -> {
                    if (canEdit() && isCurrent(job)) locateText(true);
                }).show();
    }

    private void locateText() { locateText(false); }

    private void locateText(boolean clearOnSuccess) {
        if (photo == null || !canEdit()) return;
        final int job = startTask("正在定位标签文字，完成后请点图片指定字段…");
        final Bitmap source = photo;
        final String imageName = sampleImageName;
        final CloudLabelClient client = new CloudLabelClient(); activeClient = client;
        WORKER.execute(() -> {
            try {
                CloudConfig config = new CloudConfigStore(this).load();
                CloudLabelClient.LinesResult result = client.locateText(source, config);
                if (clearOnSuccess && result.lines.isEmpty()) {
                    throw new CloudLabelClient.CloudException("没有重新定位到可靠文字，原标注和文字仍保留。请调整拍摄距离、光线后重试。");
                }
                String encoded = encodeLines(result.lines);
                if (isCurrent(job)) getSharedPreferences("annotation_lines_cache_v1", MODE_PRIVATE).edit()
                        .putString("sample", imageName).putString("lines", encoded).apply();
                runOnUiThread(() -> {
                    if (!isCurrent(job)) return;
                    if (clearOnSuccess) assignments.clear();
                    lines.clear(); lines.addAll(result.lines); loadedLines = true; seedAssignedLines();
                    finishTask(); renderAssignments();
                    status.setText(result.lines.isEmpty() ? "没有定位到可靠文字，请调整拍摄距离、光线后重新选择样图。"
                            : clearOnSuccess ? "已重新定位 " + result.lines.size() + " 行文字并清空旧标注，请用新框重新指定字段，再确认并保存模板。"
                            : "已定位 " + result.lines.size() + " 行文字。点图片指定字段；点不准时可用文字列表。");
                });
            } catch (CloudLabelClient.CloudException error) { showError(job, error.getMessage()); }
            catch (JSONException | IllegalArgumentException | IllegalStateException error) { showError(job, "无法准备文字定位，请检查云端配置后重试。"); }
            finally { client.close(); }
        });
    }

    /** A slash may belong to a batch value, so splitting is always an explicit user choice. */
    private void selectRange(TextLine line) {
        if (!canEdit()) return;
        preview.selectAnnotation(null);
        List<String> actions = new ArrayList<>();
        List<String> delimiters = new ArrayList<>();
        actions.add("整行指定字段"); delimiters.add(null);
        for (String delimiter : new String[] {"/", ";", "|", ",", " "}) {
            if (!line.text.contains(delimiter)) continue;
            try { if (TextLineSelection.split(line, delimiter).size() < 2) continue; }
            catch (IllegalArgumentException invalidSplit) { continue; }
            actions.add("按“" + (delimiter.equals(" ") ? "空格" : delimiter) + "”拆分");
            delimiters.add(delimiter);
        }
        actions.add("使用其他分隔符");
        showChoices("选择标注范围", line.text + "\n\n有两个字段时才拆分；例如批次本身带 /，应保留整行。",
                actions.toArray(new String[0]), which -> {
                    if (which == 0) selectField(new TemplateAnnotation(line));
                    else if (which == actions.size() - 1) customDelimiter(line);
                    else selectPart(line, delimiters.get(which));
                });
    }

    private void customDelimiter(TextLine line) {
        if (!canEdit()) return;
        final int job = generation;
        EditText editor = new EditText(this);
        editor.setSingleLine(true); editor.setTextSize(15); editor.setTextColor(LabUi.INK);
        editor.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        editor.setFilters(new InputFilter[] {new InputFilter.LengthFilter(8)});
        editor.setHint("输入标签中的分隔符，1–8 个字符");
        editor.setMinHeight(LabUi.dp(this, 48));
        int padding = LabUi.dp(this, 14); editor.setPadding(padding, padding, padding, padding);
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("按分隔符拆分")
                .setMessage("分隔符按原文匹配，可输入符号或空格；不会修改标签原文。")
                .setView(editor).setPositiveButton("拆分", null).setNegativeButton("返回", (view, which) -> {
                    if (!canEdit() || !isCurrent(job)) return;
                    hideKeyboard(editor); selectRange(line);
                }).create();
        dialog.setOnShowListener(ignored -> {
            if (dialog.getWindow() != null) dialog.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING);
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
                if (!canEdit() || !isCurrent(job)) { dialog.dismiss(); return; }
                String delimiter = editor.getText().toString();
                try {
                    List<TextLineSelection> parts = TextLineSelection.split(line, delimiter);
                    if (parts.size() < 2) throw new IllegalArgumentException("这个分隔符没有拆出两个有效字段，请检查后重试。");
                    hideKeyboard(editor); dialog.dismiss(); selectPart(line, delimiter);
                } catch (IllegalArgumentException error) { editor.setError(error.getMessage()); }
            });
        });
        dialog.setOnCancelListener(ignored -> clearSelection(job)); dialog.show();
    }

    private void selectPart(TextLine source, String delimiter) {
        if (!canEdit()) return;
        final List<TextLineSelection> parts;
        try {
            parts = TextLineSelection.split(source, delimiter);
            if (parts.size() < 2) throw new IllegalArgumentException("这个分隔符没有拆出两个有效字段，请选择其他分隔符。");
        } catch (IllegalArgumentException error) { status.setText(error.getMessage()); selectRange(source); return; }
        String[] labels = new String[parts.size()];
        for (int index = 0; index < parts.size(); index++) {
            TextLineSelection part = parts.get(index);
            labels[index] = "第 " + (part.partIndex + 1) + " 段：" + part.line.text;
        }
        String visible = delimiter.equals(" ") ? "空格" : delimiter;
        showChoices("选择一段指定字段", source.text + "\n\n按“" + visible + "”拆分。选中后只标注这一段；"
                        + "可再次点原行指定另一段。片段框按文字比例估算，实际提取以原行和段序号为准。",
                labels, which -> selectField(new TemplateAnnotation(parts.get(which))));
    }

    private void selectField(TemplateAnnotation annotation) {
        if (!canEdit()) return;
        preview.selectAnnotation(annotation.line);
        LabelFields.Field[] fields = LabelFields.Field.values();
        String[] labels = new String[fields.length];
        for (int index = 0; index < fields.length; index++) {
            LabelFields.Field field = fields[index];
            labels[index] = field == LabelFields.Field.DATE_CODE ? "日期代码（D/C、周次）"
                    : field == LabelFields.Field.PRODUCTION_DATE ? "生产日期（明确年月日）" : field.label;
        }
        String explanation = annotation.line.text;
        if (annotation.selection != null) explanation = "选中：" + annotation.line.text + "\n原行："
                + annotation.sourceLine().text + "\n第 " + (annotation.selection.partIndex + 1) + "/"
                + annotation.selection.partCount + " 段";
        showChoices("指定字段", explanation, labels, which -> confirmAssignment(fields[which], annotation));
    }

    private void confirmAssignment(LabelFields.Field field, TemplateAnnotation annotation) {
        if (!canEdit()) return;
        final int job = generation;
        // Another segment in the same line may have its own D/C title. Only
        // classify the selected segment here; cloud semantics still reject
        // converting a date code into a production date.
        String lower = annotation.line.text.toLowerCase(Locale.ROOT);
        if (field == LabelFields.Field.PRODUCTION_DATE && (lower.contains("d/c") || lower.contains("date code") || lower.contains("周次"))) {
            new AlertDialog.Builder(this).setTitle("这行看起来是日期代码")
                    .setMessage("这行明确标有 D/C、Date Code 或周次，应原样保存为日期代码，不能据此推算生产年月日。可改用“日期代码”，或返回重新选择标签上明确的生产日期。")
                    .setPositiveButton("用日期代码", (dialog, which) -> {
                        if (canEdit() && isCurrent(job)) assign(LabelFields.Field.DATE_CODE, annotation);
                    })
                    .setNegativeButton("返回重选", (dialog, which) -> {
                        if (canEdit() && isCurrent(job)) selectField(annotation);
                    })
                    .setOnCancelListener(dialog -> clearSelection(job)).show();
        } else assign(field, annotation);
    }

    private void assign(LabelFields.Field field, TemplateAnnotation annotation) {
        if (!canEdit()) return;
        for (LabelFields.Field key : LabelFields.Field.values()) {
            TemplateAnnotation old = assignments.get(key);
            if (old != null && old.overlaps(annotation)) assignments.remove(key);
        }
        assignments.put(field, annotation); renderAssignments();
        status.setText("已指定“" + annotation.line.text + "” → " + field.label + "。点底部“确认标注”返回，再保存模板。");
    }

    private void selectFromList() {
        if (lines.isEmpty() || !canEdit()) return;
        List<TextLine> candidates = new ArrayList<>(lines);
        String[] labels = new String[candidates.size()];
        for (int index = 0; index < candidates.size(); index++) labels[index] = candidates.get(index).text;
        showChoices("选择样图中的文字行", "先选择原行，再选择整行或拆分片段。", labels,
                which -> selectRange(candidates.get(which)));
    }

    private interface Choice { void selected(int index); }

    /** Full source text is a scrolling list row, rather than an oversized dialog title. */
    private void showChoices(String title, String explanation, String[] labels, Choice choice) {
        if (!canEdit()) return;
        final int job = generation;
        List<String> entries = new ArrayList<>(); entries.add(explanation);
        java.util.Collections.addAll(entries, labels);
        ArrayAdapter<String> adapter = new ArrayAdapter<String>(this, android.R.layout.simple_list_item_1, entries) {
            @Override public boolean isEnabled(int position) { return position > 0; }
            @Override public boolean areAllItemsEnabled() { return false; }
            @Override public View getView(int position, View recycled, ViewGroup parent) {
                TextView text = (TextView) super.getView(position, recycled, parent);
                text.setSingleLine(false); text.setMaxLines(Integer.MAX_VALUE);
                text.setTextSize(position == 0 ? 14 : 15);
                text.setTextColor(position == 0 ? LabUi.MUTED : LabUi.INK);
                int padding = LabUi.dp(AnnotationActivity.this, 14);
                text.setPadding(padding, LabUi.dp(AnnotationActivity.this, 12), padding, LabUi.dp(AnnotationActivity.this, 12));
                text.setMinHeight(LabUi.dp(AnnotationActivity.this, 48));
                return text;
            }
        };
        new AlertDialog.Builder(this).setTitle(title).setAdapter(adapter, (dialog, which) -> {
            if (which > 0 && canEdit() && isCurrent(job)) choice.selected(which - 1);
        }).setNegativeButton("取消", (dialog, which) -> clearSelection(job))
                .setOnCancelListener(dialog -> clearSelection(job)).show();
    }

    private void renderAssignments() {
        markedList.removeAllViews();
        if (assignments.isEmpty()) {
            TextView empty = LabUi.text(this, "尚未指定字段；可只标注需要解释的字段，其余仍按勾选和提示识别。", 13);
            empty.setTextColor(LabUi.MUTED); markedList.addView(empty);
        }
        List<TextLine> assignedLines = new ArrayList<>();
        for (LabelFields.Field field : LabelFields.Field.values()) {
            TemplateAnnotation value = assignments.get(field); if (value == null) continue;
            assignedLines.add(value.line);
            LinearLayout row = new LinearLayout(this); row.setGravity(Gravity.CENTER_VERTICAL);
            TextView text = LabUi.text(this, field.label + "：" + value.line.text, 14);
            if (value.selection != null) text.append("\n第 " + (value.selection.partIndex + 1) + "/"
                    + value.selection.partCount + " 段 · 按“" + (value.selection.delimiter.equals(" ") ? "空格" : value.selection.delimiter) + "”拆分");
            row.addView(text, new LinearLayout.LayoutParams(0, -2, 1));
            Button remove = LabUi.button(this, "移除", false); remove.setEnabled(!busy);
            remove.setOnClickListener(view -> { if (canEdit()) { assignments.remove(field); renderAssignments(); } });
            LinearLayout.LayoutParams action = new LinearLayout.LayoutParams(-2, -2); action.setMarginStart(LabUi.dp(this, 8));
            row.addView(remove, action); add(markedList, row, 6);
        }
        assignmentCount.setText("已标注 " + assignments.size() + " 项\n确认后还需保存模板");
        preview.showAnnotations(lines, assignedLines); updateActions();
    }

    private LabelTemplate resultDraft() {
        EnumSet<LabelFields.Field> selected = draft.selectedFields(); selected.addAll(assignments.keySet());
        return new LabelTemplate(draft.id, draft.name, draft.supplier, selected, draft.hints,
                assignments.isEmpty() ? "" : sampleImageName, assignments);
    }

    private void finishAnnotations() {
        if (!canEdit()) return;
        if (assignments.isEmpty()) {
            final int job = generation;
            boolean clearing = !draft.annotations.isEmpty();
            new AlertDialog.Builder(this).setTitle(clearing ? "清空全部标注？" : "尚未指定字段")
                    .setMessage((clearing ? "当前标注已全部移除。确认返回后，还需在模板页保存，才会清空原模板的标注。"
                            : "只有文字定位还不算字段标注。请点图片上的文字，再指定它代表的型号、批次或数量等字段。")
                            + "\n\n无标注模板不能自动匹配。你可以继续标注，或以无标注状态返回模板页。")
                    .setNegativeButton("继续标注", null)
                    .setPositiveButton("无标注返回", (dialog, which) -> {
                        if (canEdit() && isCurrent(job)) completeAnnotations();
                    }).show();
            return;
        }
        completeAnnotations();
    }

    private void completeAnnotations() {
        if (!canEdit()) return;
        try {
            setResult(RESULT_OK, new Intent().putExtra(EXTRA_RESULT_TEMPLATE, resultDraft().toJson().toString()));
            closed = true; generation++; finish();
        } catch (JSONException | IllegalArgumentException error) { status.setText("标注内容无效，请检查后重试。"); }
    }

    private String annotationState() {
        try {
            JSONObject marked = new JSONObject();
            for (LabelFields.Field field : LabelFields.Field.values()) {
                TemplateAnnotation value = assignments.get(field);
                if (value != null) marked.put(field.key, value.toJson());
            }
            return new JSONObject().put("sample", assignments.isEmpty() ? "" : sampleImageName)
                    .put("annotations", marked).toString();
        } catch (JSONException impossible) { throw new IllegalStateException("无法检查标注草稿"); }
    }

    private void requestReturn() {
        if (closed || isFinishing()) return;
        boolean changed = !initialAnnotationState.equals(annotationState());
        if (!busy && !changed) { leaveWithoutResult(); return; }
        new AlertDialog.Builder(this).setTitle(changed ? "放弃未确认的标注？" : "取消定位并返回？")
                .setMessage((busy ? "正在进行的图片处理或文字定位会取消。\n" : "")
                        + (changed ? "本页修改尚未确认，返回将放弃这些修改。已保存的模板不受影响。" : "原模板及标注会保留。"))
                .setNegativeButton("继续标注", null)
                .setPositiveButton("返回", (dialog, which) -> leaveWithoutResult()).show();
    }

    private void leaveWithoutResult() {
        closed = true; generation++;
        if (activeClient != null) { activeClient.close(); activeClient = null; }
        setResult(RESULT_CANCELED); finish();
    }

    private int startTask(String message) {
        generation++;
        if (activeClient != null) { activeClient.close(); activeClient = null; }
        busy = true; progress.setVisibility(View.VISIBLE); status.setText(message); updateActions(); return generation;
    }
    private void finishTask() { busy = false; activeClient = null; progress.setVisibility(View.GONE); updateActions(); }
    private boolean isCurrent(int job) { return !closed && generation == job; }
    private boolean canEdit() { return !closed && !isFinishing() && !isDestroyed() && !busy && !choosingImage; }
    private void clearSelection(int job) { if (canEdit() && isCurrent(job)) preview.selectAnnotation(null); }
    private void showError(int job, String message) {
        runOnUiThread(() -> { if (isCurrent(job)) { finishTask(); status.setText(message); renderAssignments(); } });
    }
    private void updateActions() {
        if (done == null) return;
        take.setEnabled(!busy && !choosingImage); pick.setEnabled(!busy && !choosingImage);
        locate.setEnabled(photo != null && !busy && !choosingImage);
        chooseLine.setEnabled(!lines.isEmpty() && !busy && !choosingImage);
        done.setEnabled(!busy && !choosingImage);
    }
    private void seedAssignedLines() {
        List<TextLine> merged = new ArrayList<>();
        for (TemplateAnnotation annotation : assignments.values()) {
            TextLine source = annotation.sourceLine();
            boolean found = false;
            for (TextLine included : merged) if (included.boxKey().equals(source.boxKey())) { found = true; break; }
            if (!found) merged.add(source);
        }
        for (TextLine line : lines) {
            boolean found = false;
            for (TextLine included : merged) if (included.boxKey().equals(line.boxKey())) { found = true; break; }
            if (!found && merged.size() < 80) merged.add(line);
        }
        lines.clear(); lines.addAll(merged);
    }
    private void readCachedLines() {
        if (sampleImageName.isEmpty()) return;
        SharedPreferences cache = getSharedPreferences("annotation_lines_cache_v1", MODE_PRIVATE);
        if (!sampleImageName.equals(cache.getString("sample", ""))) return;
        try { lines.addAll(TextLines.parseContent(cache.getString("lines", "{\"lines\":[]}")).lines); loadedLines = true; }
        catch (JSONException error) { lines.clear(); }
    }
    private static String encodeLines(List<TextLine> values) throws JSONException {
        JSONArray array = new JSONArray(); for (TextLine value : values) array.put(value.toJson());
        return new JSONObject().put("lines", array).toString();
    }
    private void add(LinearLayout parent, View view, int topDp) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2); params.topMargin = LabUi.dp(this, topDp);
        parent.addView(view, params);
    }

    private void hideKeyboard(View view) {
        android.view.inputmethod.InputMethodManager manager = getSystemService(android.view.inputmethod.InputMethodManager.class);
        if (manager != null) manager.hideSoftInputFromWindow(view.getWindowToken(), 0);
        view.clearFocus();
    }
    private LinearLayout row(Button first, Button second) {
        LinearLayout row = new LinearLayout(this); row.setOrientation(LinearLayout.HORIZONTAL);
        row.addView(first, new LinearLayout.LayoutParams(0, -2, 1));
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0, -2, 1); params.setMarginStart(LabUi.dp(this, 6));
        row.addView(second, params); return row;
    }
    @Override protected void onSaveInstanceState(Bundle state) {
        if (draft != null) {
            try { state.putString("draft", resultDraft().toJson().toString()); state.putString("lines", encodeLines(lines)); }
            catch (JSONException | IllegalArgumentException ignored) { state.putString("draft", getIntent().getStringExtra(EXTRA_TEMPLATE)); }
            state.putString("sample", sampleImageName); state.putBoolean("loadedLines", loadedLines);
            state.putString("initialAnnotationState", initialAnnotationState);
        }
        super.onSaveInstanceState(state);
    }
    @Override protected void onDestroy() {
        closed = true; generation++; if (activeClient != null) activeClient.close(); super.onDestroy();
    }
}
