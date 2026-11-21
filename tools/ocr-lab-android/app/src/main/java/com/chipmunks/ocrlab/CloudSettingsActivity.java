package com.chipmunks.ocrlab;

import android.graphics.Typeface;
import android.os.Bundle;
import android.text.InputFilter;
import android.text.InputType;
import android.text.method.PasswordTransformationMethod;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import androidx.activity.OnBackPressedCallback;
import androidx.appcompat.app.AppCompatActivity;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** First-use configuration. The saved key is never prefilled or put in instance state. */
public final class CloudSettingsActivity extends AppCompatActivity {
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private EditText baseUrl;
    private EditText model;
    private EditText apiKey;
    private TextView status;
    private Button saveButton;
    private Button backButton;
    private CloudConfig saved;
    private boolean loading = true;
    private boolean saving;
    private volatile boolean closed;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        buildScreen();
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                if (!saving) finish();
            }
        });
        worker.execute(() -> {
            CloudConfig loaded;
            boolean failed = false;
            try { loaded = new CloudConfigStore(this).load(); }
            catch (IllegalStateException error) {
                loaded = new CloudConfig(BuildConfig.DEFAULT_CLOUD_BASE_URL, BuildConfig.DEFAULT_CLOUD_MODEL, "");
                failed = true;
            }
            final CloudConfig result = loaded;
            final boolean loadFailed = failed;
            runOnUiThread(() -> {
                if (closed) return;
                saved = result;
                baseUrl.setText(state == null ? result.baseUrl : state.getString("base", result.baseUrl));
                model.setText(state == null ? result.model : state.getString("model", result.model));
                apiKey.setHint(result.apiKey.isEmpty() ? "请输入 API Key" : "已配置；留空保留原 Key");
                status.setText(loadFailed ? "安全配置读取失败，请重新输入 API Key 并保存以恢复。"
                        : result.apiKey.isEmpty() ? "首次使用请填写 API Key。" : "API Key 已配置，输入新 Key 可替换；留空保留。");
                loading = false;
                setControlsEnabled(true);
            });
        });
    }

    private void buildScreen() {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(LabUi.PAGE);
        LinearLayout content = new LinearLayout(this) {
            @Override protected void onMeasure(int widthSpec, int heightSpec) {
                int width = Math.min(View.MeasureSpec.getSize(widthSpec), LabUi.dp(CloudSettingsActivity.this, 640));
                super.onMeasure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY), heightSpec);
            }
        };
        content.setOrientation(LinearLayout.VERTICAL);
        content.setFocusableInTouchMode(true);
        int padding = LabUi.dp(this, 14);
        content.setPadding(padding, padding, padding, padding);
        scroll.addView(content, new FrameLayout.LayoutParams(-1, -2, Gravity.TOP | Gravity.CENTER_HORIZONTAL));
        TextView heading = LabUi.text(this, "云端配置", 21);
        heading.setTypeface(null, Typeface.BOLD);
        content.addView(heading);
        TextView notice = LabUi.text(this, "拍照或选图后，图片会发送到以下阿里云接口。API Key 仅保存在本机安全配置中。", 14);
        notice.setTextColor(LabUi.MUTED);
        add(content, notice, 8);

        baseUrl = input(512, InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        addField(content, "Base URL", baseUrl);
        TextView help = LabUi.text(this, "支持北京官方兼容接口及北京工作空间接口，以 /compatible-mode/v1 结尾。", 13);
        help.setTextColor(LabUi.MUTED);
        add(content, help, 5);
        model = input(128, InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        addField(content, "模型名称", model);
        apiKey = input(512, InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        apiKey.setTransformationMethod(PasswordTransformationMethod.getInstance());
        apiKey.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        apiKey.setSaveEnabled(false);
        addField(content, "API Key", apiKey);
        status = LabUi.text(this, "正在读取安全配置…", 14);
        status.setTextColor(LabUi.MUTED);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        add(content, status, 10);
        saveButton = LabUi.button(this, "保存配置", true);
        saveButton.setOnClickListener(view -> save());
        add(content, saveButton, 12);
        backButton = LabUi.button(this, "返回", false);
        backButton.setOnClickListener(view -> finish());
        add(content, backButton, 8);
        setControlsEnabled(false);
        LabUi.setRoot(this, scroll);
    }

    private EditText input(int limit, int type) {
        EditText editor = new EditText(this);
        editor.setId(View.generateViewId());
        editor.setTextSize(15);
        editor.setTextColor(LabUi.INK);
        editor.setInputType(type);
        editor.setSingleLine(true);
        editor.setSaveEnabled(false);
        editor.setFilters(new InputFilter[] {new InputFilter.LengthFilter(limit)});
        editor.setMinHeight(LabUi.dp(this, 48));
        editor.setPadding(LabUi.dp(this, 10), LabUi.dp(this, 8), LabUi.dp(this, 10), LabUi.dp(this, 8));
        editor.setBackground(LabUi.background(this, android.graphics.Color.WHITE, LabUi.BORDER));
        return editor;
    }

    private void addField(LinearLayout content, String label, EditText editor) {
        TextView title = LabUi.text(this, label, 14);
        title.setLabelFor(editor.getId());
        add(content, title, 14);
        add(content, editor, 4);
    }

    private void add(LinearLayout parent, View view, int topDp) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.topMargin = LabUi.dp(this, topDp);
        parent.addView(view, params);
    }

    private void setControlsEnabled(boolean enabled) {
        baseUrl.setEnabled(enabled);
        model.setEnabled(enabled);
        apiKey.setEnabled(enabled);
        saveButton.setEnabled(enabled);
        backButton.setEnabled(!saving);
    }

    private void save() {
        if (loading || saving || saved == null) return;
        String key = apiKey.getText().toString();
        final CloudConfig candidate = new CloudConfig(baseUrl.getText().toString().trim(),
                model.getText().toString().trim(), key.isEmpty() ? saved.apiKey : key);
        try { CloudConfig.validate(candidate); }
        catch (IllegalArgumentException error) { status.setText(error.getMessage()); return; }
        saving = true;
        status.setText("正在保存安全配置…");
        setControlsEnabled(false);
        worker.execute(() -> {
            try {
                new CloudConfigStore(this).save(candidate);
                runOnUiThread(() -> {
                    if (closed) return;
                    saved = candidate;
                    apiKey.setText("");
                    saving = false;
                    setResult(RESULT_OK);
                    finish();
                });
            } catch (IllegalStateException | IllegalArgumentException error) {
                runOnUiThread(() -> {
                    if (closed) return;
                    saving = false;
                    setControlsEnabled(true);
                    status.setText("无法保存安全配置，请重试。");
                });
            }
        });
    }

    @Override protected void onSaveInstanceState(Bundle outState) {
        if (!loading) {
            outState.putString("base", baseUrl.getText().toString());
            outState.putString("model", model.getText().toString());
        }
        super.onSaveInstanceState(outState);
    }

    @Override protected void onDestroy() {
        closed = true;
        apiKey.setText("");
        saved = null;
        worker.shutdown();
        super.onDestroy();
    }
}
