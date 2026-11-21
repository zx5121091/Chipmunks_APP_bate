package com.chipmunks.ocrlab;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
import android.text.InputFilter;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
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
import androidx.appcompat.app.AppCompatActivity;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.EnumMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends AppCompatActivity {
    // Keep decode, cleanup and requests serialized even across Activity recreation.
    private static final ExecutorService WORKER = Executors.newSingleThreadExecutor();
    private final Map<LabelFields.Field, EditText> editors = new EnumMap<>(LabelFields.Field.class);
    private CloudLabelClient activeClient;
    private volatile int generation;
    private volatile boolean closed;
    private boolean busy;
    private boolean preparingTemplate;
    private boolean choosingImage;
    private Bitmap currentPhoto;
    private CloudConfig lastConfig;
    private String lastTemplateJson;
    private TextView modelStatus;
    private TextView templateStatus;
    private TextView status;
    private TextView fieldStatus;
    private TextView timingStatus;
    private LinearLayout resultCard;
    private LinearLayout fieldContainer;
    private LabelImageView preview;
    private ProgressBar progress;
    private Button takeButton;
    private Button pickButton;
    private Button settingsButton;
    private Button templateButton;
    private Button confirmButton;

    private final ActivityResultLauncher<String[]> imagePicker = registerForActivityResult(
            new ActivityResultContracts.OpenDocument(), uri -> {
                choosingImage = false;
                updateActions();
                if (uri != null) loadPhoto(uri, null, LabelImageProcessor.Source.ALBUM, "相册图片");
            });

    private final ActivityResultLauncher<Intent> camera = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(), response -> {
                choosingImage = false;
                updateActions();
                if (response.getResultCode() != Activity.RESULT_OK || response.getData() == null) return;
                String name = response.getData().getStringExtra(CaptureActivity.PHOTO_NAME);
                if (name == null || !name.matches("ocr-capture-[0-9]+\\.jpg")) {
                    status.setText("未取得拍摄结果，请重新拍照。");
                    return;
                }
                File original = new File(getCacheDir(), name);
                // A completed capture starts one request immediately; resuming never resubmits it.
                loadPhoto(Uri.fromFile(original), original, CaptureActivity.photoSource(response.getData()), "相机拍照");
            });

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING);
        buildScreen();
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                if (busy) cancelRequest();
                else if (preparingTemplate) {
                    generation++;
                    preparingTemplate = false;
                    progress.setVisibility(View.GONE);
                    updateActions();
                    status.setText("已取消准备模板样图，原识别结果仍可核对。");
                }
                else {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                }
            }
        });
        File noBackup = getNoBackupFilesDir(), files = getFilesDir(), cache = getCacheDir();
        WORKER.execute(() -> {
            boolean cleaned = LegacyArtifactCleanup.clean(noBackup, files, cache);
            if (!cleaned) runOnUiThread(() -> {
                if (!closed && generation == 0 && !busy) {
                    status.append("\n部分旧模型缓存未能清理，重启后会再次尝试。");
                }
            });
        });
    }

    @Override protected void onResume() {
        super.onResume();
        refreshSettings();
    }

    private void buildScreen() {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(LabUi.PAGE);
        LinearLayout content = new LinearLayout(this) {
            @Override protected void onMeasure(int widthSpec, int heightSpec) {
                int width = Math.min(View.MeasureSpec.getSize(widthSpec), LabUi.dp(MainActivity.this, 640));
                super.onMeasure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), heightSpec);
            }
        };
        content.setOrientation(LinearLayout.VERTICAL);
        content.setFocusableInTouchMode(true);
        int padding = LabUi.dp(this, 14);
        content.setPadding(padding, padding, padding, padding);
        scroll.addView(content, new FrameLayout.LayoutParams(-1, -2, Gravity.TOP | Gravity.CENTER_HORIZONTAL));

        TextView title = LabUi.text(this, "标签云识别", 22);
        title.setTypeface(null, Typeface.BOLD);
        content.addView(title);
        modelStatus = LabUi.text(this, "", 13);
        modelStatus.setTextColor(LabUi.MUTED);
        add(content, modelStatus, 4);
        templateStatus = LabUi.text(this, "", 13);
        templateStatus.setTextColor(LabUi.MUTED);
        add(content, templateStatus, 3);
        settingsButton = LabUi.button(this, "云端配置", false);
        templateButton = LabUi.button(this, "识别模板", false);
        settingsButton.setOnClickListener(view -> startActivity(new Intent(this, CloudSettingsActivity.class)));
        templateButton.setOnClickListener(view -> openTemplates());
        add(content, actionRow(settingsButton, templateButton), 8);

        status = LabUi.text(this, "配置 API Key 后拍照或选图，图片将发送到所配置的阿里云接口。", 14);
        status.setTextColor(LabUi.MUTED);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        add(content, status, 10);
        takeButton = LabUi.button(this, "相机识别", true);
        pickButton = LabUi.button(this, "选图", false);
        takeButton.setOnClickListener(view -> {
            if (!ensureConfigured()) return;
            choosingImage = true;
            updateActions();
            try { camera.launch(new Intent(this, CaptureActivity.class)); }
            catch (ActivityNotFoundException error) {
                choosingImage = false;
                updateActions();
                status.setText("相机无法启动，请使用选图。");
            }
        });
        pickButton.setOnClickListener(view -> {
            if (!ensureConfigured()) return;
            choosingImage = true;
            updateActions();
            try { imagePicker.launch(new String[] {"image/*"}); }
            catch (ActivityNotFoundException error) {
                choosingImage = false;
                updateActions();
                status.setText("设备没有可用的选图工具，请使用相机识别。");
            }
        });
        add(content, actionRow(takeButton, pickButton), 10);
        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setIndeterminate(true);
        progress.setVisibility(View.GONE);
        add(content, progress, 8);
        preview = new LabelImageView(this);
        preview.setVisibility(View.GONE);
        add(content, preview, 10);
        timingStatus = LabUi.text(this, "", 12);
        timingStatus.setTextColor(LabUi.MUTED);
        timingStatus.setVisibility(View.GONE);
        add(content, timingStatus, 4);

        resultCard = new LinearLayout(this);
        resultCard.setOrientation(LinearLayout.VERTICAL);
        resultCard.setBackground(LabUi.background(this, Color.WHITE, LabUi.BORDER));
        int cardPadding = LabUi.dp(this, 12);
        resultCard.setPadding(cardPadding, cardPadding, cardPadding, cardPadding);
        TextView heading = LabUi.text(this, "核对字段", 17);
        heading.setTypeface(null, Typeface.BOLD);
        resultCard.addView(heading);
        fieldContainer = new LinearLayout(this);
        fieldContainer.setOrientation(LinearLayout.VERTICAL);
        add(resultCard, fieldContainer, 4);
        fieldStatus = LabUi.text(this, "", 14);
        fieldStatus.setTextColor(LabUi.MUTED);
        fieldStatus.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        add(resultCard, fieldStatus, 10);
        confirmButton = LabUi.button(this, "确认并复制 JSON", true);
        confirmButton.setOnClickListener(view -> confirmResult());
        add(resultCard, confirmButton, 10);
        resultCard.setVisibility(View.GONE);
        add(content, resultCard, 10);
        LabUi.setRoot(this, scroll);
    }

    private void refreshSettings() {
        try {
            CloudConfig config = new CloudConfigStore(this).load();
            TemplateStore store = new TemplateStore(this);
            LabelTemplate template = store.getSelected();
            boolean automatic = store.isAutoMatching();
            List<LabelTemplate> candidates = store.getAutomaticCandidates();
            JSONArray candidateJson = new JSONArray();
            for (LabelTemplate candidate : candidates) candidateJson.put(candidate.toJson());
            String templateJson = new JSONObject().put("automatic", automatic)
                    .put("selected", template.toJson()).put("candidates", candidateJson).toString();
            boolean changed = lastConfig != null && (!lastConfig.baseUrl.equals(config.baseUrl)
                    || !lastConfig.model.equals(config.model) || !lastConfig.apiKey.equals(config.apiKey)
                    || !templateJson.equals(lastTemplateJson));
            lastConfig = config;
            lastTemplateJson = templateJson;
            modelStatus.setText("模型：" + config.model + " · " + (config.isConfigured() ? "Key 已配置" : "Key 未配置"));
            templateStatus.setText(automatic ? "自动匹配模板 · " + candidates.size() + " 个已标注模板"
                    : "模板：" + template.name + " · " + template.selected.size() + " 字段"
                    + (template.supplier.isEmpty() ? "" : "\n供应商：" + template.supplier));
            if (changed && !busy) {
                clearResult();
                status.setText("配置或模板已更新，可以重新拍照或选图。");
            }
        } catch (IllegalStateException | JSONException error) {
            lastConfig = null;
            modelStatus.setText("云端配置需要检查");
            templateStatus.setText("请检查云端配置与识别模板");
            if (!busy) {
                clearResult();
                status.setText("无法读取本地配置，请在云端配置中重新保存 API Key，并检查识别模板。");
            }
        }
    }

    private boolean ensureConfigured() {
        if (busy || preparingTemplate || choosingImage || closed) return false;
        refreshSettings();
        if (lastConfig != null && lastConfig.isConfigured()) {
            try {
                TemplateStore store = new TemplateStore(this);
                if (store.isAutoMatching() && store.getAutomaticCandidates().isEmpty()) {
                    status.setText("自动匹配需要至少一个已点图标注的模板，请先新建模板或改为手动选择。");
                    startActivity(new Intent(this, TemplateActivity.class));
                    return false;
                }
                return true;
            } catch (IllegalStateException error) {
                status.setText("无法读取识别模板，请检查模板设置。");
                return false;
            }
        }
        status.setText("请先保存 API Key，再拍照或选图。");
        startActivity(new Intent(this, CloudSettingsActivity.class));
        return false;
    }

    private void openTemplates() {
        if (busy || preparingTemplate || choosingImage || closed) return;
        if (currentPhoto == null || currentPhoto.isRecycled()) {
            startActivity(new Intent(this, TemplateActivity.class));
            return;
        }
        // Persist the current photo only when the user starts defining a template.
        // Ordinary scans do not accumulate reference-photo files.
        final Bitmap sample = currentPhoto;
        final String previousStatus = status.getText().toString();
        final int job = ++generation;
        preparingTemplate = true;
        progress.setVisibility(View.VISIBLE);
        updateActions();
        status.setText("正在准备模板样图…");
        WORKER.execute(() -> {
            try {
                if (!isCurrent(job)) return;
                String name = new TemplateImageStore(this).save(sample);
                runOnUiThread(() -> {
                    if (!isCurrent(job)) return;
                    preparingTemplate = false;
                    progress.setVisibility(View.GONE);
                    updateActions();
                    status.setText(previousStatus);
                    startActivity(new Intent(this, TemplateActivity.class)
                            .putExtra(TemplateActivity.EXTRA_SAMPLE_IMAGE, name));
                });
            } catch (IOException | RuntimeException | OutOfMemoryError error) {
                runOnUiThread(() -> {
                    if (!isCurrent(job)) return;
                    preparingTemplate = false;
                    progress.setVisibility(View.GONE);
                    updateActions();
                    status.setText("无法保存模板样图，请检查存储空间后重试。");
                });
            }
        });
    }

    private void loadPhoto(Uri uri, File original, LabelImageProcessor.Source photoSource, String source) {
        if (busy || preparingTemplate || closed || isFinishing()) { deleteCapture(original); return; }
        clearResult();
        final CloudConfig config;
        final LabelTemplate template;
        final boolean automatic;
        final List<LabelTemplate> candidates;
        try {
            config = new CloudConfigStore(this).load();
            CloudConfig.validate(config);
            TemplateStore store = new TemplateStore(this);
            template = store.getSelected();
            automatic = store.isAutoMatching();
            candidates = automatic ? store.getAutomaticCandidates() : Collections.emptyList();
            if (automatic && candidates.isEmpty()) {
                deleteCapture(original);
                status.setText("没有已标注的自动匹配模板，请先新建模板或改为手动选择。");
                return;
            }
        } catch (IllegalArgumentException | IllegalStateException error) {
            deleteCapture(original);
            status.setText("请检查云端配置与识别模板，再重新拍照或选图。");
            return;
        }
        int job = ++generation;
        final CloudLabelClient requestClient = new CloudLabelClient();
        activeClient = requestClient;
        long started = SystemClock.elapsedRealtime();
        setBusy(true);
        status.setText("正在准备" + source + "…");
        WORKER.execute(() -> {
            boolean decoded = false;
            String processingNote = null;
            Bitmap originalBitmap = null;
            Bitmap workingBitmap = null;
            Bitmap reference = null;
            List<Bitmap> automaticReferences = new ArrayList<>();
            try {
                if (!isCurrent(job)) return;
                originalBitmap = ImageLoader.load(getContentResolver(), uri, LabelImageProcessor.DECODE_EDGE);
                decoded = true;
                if (!isCurrent(job)) return;
                LabelImageProcessor.Result prepared = LabelImageProcessor.prepare(originalBitmap, photoSource);
                final Bitmap bitmap = prepared.bitmap;
                processingNote = prepared.note;
                workingBitmap = bitmap;
                if (!isCurrent(job)) return;
                runOnUiThread(() -> {
                    if (!isCurrent(job)) return;
                    currentPhoto = bitmap;
                    preview.display(bitmap);
                    preview.setContentDescription(prepared.corrected
                            ? "本次已校正的标签图，云端识别使用这张图" : "本次保留的原图，云端识别使用这张图");
                    preview.setVisibility(View.VISIBLE);
                    status.setText(source + " · " + prepared.note + "\n"
                            + (automatic ? "正在自动匹配模板并提取字段…\n返回键可取消本次识别。"
                            : "正在云端识别 · " + template.name + "…\n返回键可取消本次识别。"));
                });
                if (!isCurrent(job)) return;
                final LabelTemplate matchedTemplate;
                final CloudLabelClient.Result result;
                if (automatic) {
                    TemplateImageStore imageStore = new TemplateImageStore(this);
                    for (LabelTemplate candidate : candidates) {
                        if (!isCurrent(job)) return;
                        try {
                            automaticReferences.add(imageStore.loadThumbnail(candidate.sampleImageName,
                                    CloudLabelClient.REFERENCE_EDGE));
                        } catch (IOException error) {
                            throw new CloudLabelClient.CloudException("模板“" + candidate.name
                                    + "”的参考图无法读取，请重新选择样图并标注。");
                        }
                    }
                    if (!isCurrent(job)) return;
                    CloudLabelClient.AutoResult recognized = requestClient.autoRecognize(bitmap, config,
                            candidates, automaticReferences);
                    matchedTemplate = recognized.template;
                    result = recognized.result;
                } else {
                    if (!template.annotations.isEmpty()) {
                        try { reference = new TemplateImageStore(this).loadThumbnail(template.sampleImageName,
                                CloudLabelClient.REFERENCE_EDGE); }
                        catch (IOException error) {
                            throw new CloudLabelClient.CloudException("模板参考图无法读取，请编辑模板重新选择样图并标注。");
                        }
                    }
                    if (!isCurrent(job)) return;
                    matchedTemplate = template;
                    result = requestClient.recognize(bitmap, config, template, reference);
                }
                long elapsed = SystemClock.elapsedRealtime() - started;
                runOnUiThread(() -> {
                    if (isCurrent(job)) showResult(source, elapsed, matchedTemplate, result, prepared);
                });
            } catch (CloudLabelClient.CloudException error) {
                showError(job, source, processingNote, error.getMessage());
            } catch (OutOfMemoryError error) {
                showError(job, source, processingNote, "设备可用内存不足，请关闭其他应用后重新拍照。");
            } catch (IOException | RuntimeException error) {
                showError(job, source, processingNote, decoded
                        ? "无法完成本次识别，请重新拍照或选图。" : "无法读取图片，请重新拍照或选图。");
            } finally {
                requestClient.close();
                if (reference != null && !reference.isRecycled()) reference.recycle();
                for (Bitmap sample : automaticReferences) if (!sample.isRecycled()) sample.recycle();
                if (originalBitmap != null && originalBitmap != workingBitmap && !originalBitmap.isRecycled()) {
                    originalBitmap.recycle();
                }
                // Release a cancelled, unpublished image only after the request has stopped.
                // Displayed photos remain available for opening the template editor.
                final Bitmap finishedBitmap = workingBitmap;
                if (finishedBitmap != null) runOnUiThread(() -> {
                    if (currentPhoto != finishedBitmap && !finishedBitmap.isRecycled()) finishedBitmap.recycle();
                });
                // Only our app-created capture cache is removed; album originals are untouched.
                deleteCapture(original);
            }
        });
    }

    private void showResult(String source, long elapsed, LabelTemplate template, CloudLabelClient.Result result,
                            LabelImageProcessor.Result prepared) {
        setBusy(false);
        editors.clear();
        fieldContainer.removeAllViews();
        for (LabelFields.Field field : LabelFields.Field.values()) {
            if (!template.selected.contains(field)) continue;
            EditText editor = new EditText(this);
            editor.setId(View.generateViewId());
            editor.setTextSize(15);
            editor.setTextColor(LabUi.INK);
            editor.setSingleLine(true);
            editor.setSaveEnabled(false);
            editor.setInputType(field == LabelFields.Field.QUANTITY ? InputType.TYPE_CLASS_NUMBER
                    : InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
            editor.setFilters(new InputFilter[] {new InputFilter.LengthFilter(256)});
            editor.setHint("未识别，可留空");
            editor.setText(result.fields.text(field));
            editor.setMinHeight(LabUi.dp(this, 48));
            editor.setPadding(LabUi.dp(this, 8), LabUi.dp(this, 6), LabUi.dp(this, 8), LabUi.dp(this, 6));
            editor.setBackground(LabUi.background(this, LabUi.PAGE, LabUi.BORDER));
            TextView label = LabUi.text(this, field.label, 14);
            label.setLabelFor(editor.getId());
            add(fieldContainer, label, 10);
            add(fieldContainer, editor, 3);
            editors.put(field, editor);
        }
        String tokens = result.inputTokens < 0 && result.outputTokens < 0 ? "Token 用量未返回"
                : "Token 输入 " + tokenText(result.inputTokens) + " / 输出 " + tokenText(result.outputTokens);
        status.setText(source + " · 共 " + formatTime(elapsed) + " · 云端 " + formatTime(result.requestMs)
                + "\n" + prepared.note + " · 校正 " + formatTime(prepared.elapsedMs));
        timingStatus.setText("请求外处理 " + formatTime(Math.max(0, elapsed - result.requestMs))
                + " · " + result.imageCount + " 图 / " + Math.round(result.jpegBytes / 1024f) + " KB"
                + "\n" + tokens);
        if (result.timing != null) timingStatus.append("\n连接准备 " + timingText(result.timing.setupMs)
                + " · 上传 " + timingText(result.timing.uploadMs)
                + "\n等待响应 " + timingText(result.timing.waitMs) + " · 接收 " + timingText(result.timing.downloadMs));
        timingStatus.setVisibility(View.VISIBLE);
        fieldStatus.setText("模板：" + template.name + " · 已识别 " + result.fields.fieldCount() + "/"
                + template.selected.size() + " 项。请对照照片核对；缺失或不确定的内容可留空。");
        if (template.selected.contains(LabelFields.Field.PRODUCTION_DATE)
                && !template.selected.contains(LabelFields.Field.DATE_CODE)
                && result.fields.text(LabelFields.Field.PRODUCTION_DATE).isEmpty()) {
            fieldStatus.append("\n标签若只印有 D/C、Date Code 或周次，请在模板中勾选“日期代码”；它与生产日期是两个字段，不自动换算。");
        }
        resultCard.setVisibility(View.VISIBLE);
    }

    private void confirmResult() {
        if (busy || resultCard.getVisibility() != View.VISIBLE) return;
        JSONObject confirmed = new JSONObject();
        boolean hasValue = false, invalid = false;
        for (Map.Entry<LabelFields.Field, EditText> entry : editors.entrySet()) {
            EditText editor = entry.getValue();
            editor.setError(null);
            try {
                Object value = LabelFields.validateEdit(entry.getKey(), editor.getText().toString());
                confirmed.put(entry.getKey().key, value);
                hasValue |= value != JSONObject.NULL;
            } catch (IllegalArgumentException | JSONException error) {
                editor.setError(entry.getKey() == LabelFields.Field.QUANTITY
                        ? "请输入 0 至 2147483647 的整数" : "请输入不超过 256 字的单行文本");
                invalid = true;
            }
        }
        if (invalid || !hasValue) {
            fieldStatus.setText(invalid ? "请核对有错误提示的字段。" : "至少填写一个字段后再确认。");
            return;
        }
        ClipboardManager clipboard = getSystemService(ClipboardManager.class);
        if (clipboard == null) { fieldStatus.setText("无法访问剪贴板，请稍后重试。"); return; }
        try {
            clipboard.setPrimaryClip(ClipData.newPlainText("标签字段 JSON", confirmed.toString(2)));
            fieldStatus.setText("已确认并复制 JSON，仅包含本次模板选择的字段。");
        } catch (JSONException | RuntimeException error) { fieldStatus.setText("复制失败，请稍后重试。"); }
    }

    private void clearResult() {
        resultCard.setVisibility(View.GONE);
        fieldContainer.removeAllViews();
        editors.clear();
        preview.display(null);
        currentPhoto = null;
        preview.setVisibility(View.GONE);
        timingStatus.setVisibility(View.GONE);
        timingStatus.setText("");
    }

    private boolean isCurrent(int job) { return !closed && generation == job; }

    private void showError(int job, String source, String processingNote, String message) {
        runOnUiThread(() -> {
            if (!isCurrent(job)) return;
            setBusy(false);
            String error = message == null ? "识别失败，请重试。" : message;
            status.setText(currentPhoto != null && processingNote != null
                    ? source + " · " + processingNote + "\n" + error : error);
        });
    }

    private void setBusy(boolean value) {
        busy = value;
        progress.setVisibility(value ? View.VISIBLE : View.GONE);
        updateActions();
    }

    private void updateActions() {
        boolean enabled = !busy && !preparingTemplate && !choosingImage;
        takeButton.setEnabled(enabled);
        pickButton.setEnabled(enabled);
        settingsButton.setEnabled(enabled);
        templateButton.setEnabled(enabled);
        confirmButton.setEnabled(enabled);
    }

    private void deleteCapture(File file) {
        if (file != null && file.getName().matches("ocr-capture-[0-9]+\\.jpg")
                && getCacheDir().equals(file.getParentFile())) file.delete();
    }

    private void add(LinearLayout parent, View view, int topDp) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.topMargin = LabUi.dp(this, topDp);
        parent.addView(view, params);
    }

    private LinearLayout actionRow(Button... buttons) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        for (int index = 0; index < buttons.length; index++) {
            LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0, -2, 1);
            if (index > 0) params.setMarginStart(LabUi.dp(this, 6));
            row.addView(buttons[index], params);
        }
        return row;
    }

    private static String tokenText(int count) { return count < 0 ? "未知" : String.valueOf(count); }
    private static String timingText(long millis) { return millis < 0 ? "未知" : formatTime(millis); }
    private static String formatTime(long millis) { return String.format(Locale.ROOT, "%.2f 秒", millis / 1000d); }

    private void cancelRequest() {
        generation++;
        if (activeClient != null) activeClient.close();
        activeClient = null;
        setBusy(false);
        clearResult();
        status.setText("本次识别已取消，可以重新拍照或选图。");
    }

    @Override protected void onDestroy() {
        closed = true;
        generation++;
        if (activeClient != null) activeClient.close();
        activeClient = null;
        preview.display(null);
        currentPhoto = null;
        super.onDestroy();
    }
}
