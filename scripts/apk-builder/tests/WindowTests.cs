using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Chipmunks.ApkBuilder;

// Isolated component tests: never Show a window, alter the system clipboard,
// read private settings, download tools, or call the actual APK build script.
internal static class WindowTests
{
    private static string root;
    private static string selectedTest;
    private static int passed;
    private static int failed;
    private static readonly List<object> results = new List<object>();
    private static readonly Color Good = Color.FromArgb(32, 133, 108);
    private static readonly TestUiContext UiContext = new TestUiContext();

    private sealed class TestUiContext : SynchronizationContext
    {
        private readonly Queue<Action> pending = new Queue<Action>();
        public override void Post(SendOrPostCallback callback, object state)
        {
            lock (pending) pending.Enqueue(delegate { callback(state); });
        }
        public void Drain()
        {
            while (true)
            {
                Action callback;
                lock (pending) { if (pending.Count == 0) return; callback = pending.Dequeue(); }
                callback();
            }
        }
    }

    [STAThread]
    private static int Main(string[] args)
    {
        Console.OutputEncoding = Encoding.UTF8;
        root = Path.GetFullPath(args.Length > 0 ? args[0] : "output/apk-builder-gui-20261019/ui-tests");
        selectedTest = args.Length > 1 ? args[1] : null;
        Directory.CreateDirectory(root);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Control.CheckForIllegalCrossThreadCalls = true;
        using (Control messageOwner = new Control())
        {
            IntPtr handle = messageOwner.Handle;
            SynchronizationContext.SetSynchronizationContext(UiContext);
            Run("ota-connection-inside-signing-tabs", OtaSigningTab);
            Run("ota-only-apk-target", OtaOnlyApk);
            Run("ota-publish-directly-in-main-window", OtaDirect);
            Run("idle-buttons-and-branded-layout", Idle);
            Run("all-application-windows-use-the-embedded-brand-icon", BrandedWindows);
            Run("running-stage-and-success-artifact", Success);
            Run("verified-success-with-log-warning-keeps-artifact-and-history", SuccessWithLogWarning);
            Run("failed-build-with-log-warning-keeps-error-priority", FailureWithLogWarning);
            Run("copy-error-summary-feedback", CopyErrorSummaryFeedback);
            Run("failed-next-task-clears-previous-artifact", FailureAfterSuccess);
            Run("sdk-attention-exposes-prepare-and-no-artifact", Attention);
            Run("selected-log-copy-does-not-block-worker", SelectedLog);
            Run("background-completes-with-no-ui-polling", Background);
            Run("stop-then-restart-same-window", CancelAndRestart);
            Run("busy-window-refuses-duplicate-start", DuplicateStart);
            Run("environment-check-only-paints-environment", CheckEnvironment);
            Run("completed-task-in-open-close-dialog-can-exit", CompletedCloseDecision);
            Run("program-second-launch-signals-same-user-fake-repository", SingleInstanceWake);
            Run("minimum-window-layout-has-no-clipped-buttons", MinimumLayout);
            Run("scaled-150-percent-layout-has-no-clipped-buttons", ScaledLayout);
            Run("target-switch-clears-result-and-builds-exe", SyncTarget);
            Run("running-task-locks-target-and-signing-manager", TargetLock);
            Run("signing-manager-callback-and-no-cmd-control", SigningEntry);
            Run("preview-third-target-and-maintenance-entrypoints", PreviewTarget);
            Run("maintenance-dialogs-load-and-fit", MaintenanceDialogs);
            Run("history-clear-single-checked-and-all", HistoryClear);
            Run("storage-virtual-list-filter-numeric-sort-and-selection", StorageList);
            Run("cancel-before-background-launch-does-not-run", CancelBeforeLaunch);
            if (selectedTest == null) RealProjectIdlePreview();
        }
        File.WriteAllText(Path.Combine(root, selectedTest == null ? "results.json" : "results.selected.json"), new JavaScriptSerializer().Serialize(new {
            passed = passed, failed = failed, fixturesOnly = true, visibleWindowShown = false,
            systemClipboardChanged = false, notes = new[] {
                "Uses a real hidden WinForms object and real redirected BuildRunner with isolated fake scripts.",
                "DrawToBitmap screenshots are control renders, not screenshots of the user's desktop.",
                "150 percent coverage uses Control.Scale; cross-monitor OS DPI switching is not claimed."
            }, tests = results
        }), new UTF8Encoding(true));
        Console.WriteLine("Window tests: " + passed + " passed, " + failed + " failed.");
        return failed == 0 ? 0 : 1;
    }

    private static void Run(string name, Action test)
    {
        if (selectedTest != null && name != selectedTest) return;
        Stopwatch watch = Stopwatch.StartNew();
        try { test(); passed++; results.Add(new { name = name, passed = true, milliseconds = watch.ElapsedMilliseconds }); Console.WriteLine("PASS " + name); }
        catch (Exception error) { failed++; results.Add(new { name = name, passed = false, error = error.ToString() }); Console.WriteLine("FAIL " + name + "\n" + error); }
        PumpEvents();
    }

    private static void Assert(bool value, string message) { if (!value) throw new Exception(message); }
    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr window, int message, IntPtr wParam, IntPtr lParam);

    private static string IconFingerprint(Icon icon, int size)
    {
        using (var scaled = new Icon(icon, size, size))
        using (var native = Icon.FromHandle(scaled.Handle))
        using (var bitmap = native.ToBitmap())
        using (var buffer = new MemoryStream()) {
            bitmap.Save(buffer, ImageFormat.Png);
            using (var hash = SHA256.Create()) return Convert.ToBase64String(hash.ComputeHash(buffer.ToArray()));
        }
    }

    private static void BrandedWindows()
    {
        using (Fixture f = new Fixture("exit 0"))
        using (Stream resource = typeof(BrandedForm).Assembly.GetManifestResourceStream("Chipmunks.ApkBuilder.AppIcon.ico")) {
            Assert(resource != null, "Application icon resource was not embedded.");
            using (var expected = new Icon(resource)) {
                Assert(IconFingerprint(expected, 32) != IconFingerprint(SystemIcons.Application, 32), "Brand resource is the default Windows icon.");
                var concrete = typeof(BuildWindow).Assembly.GetTypes().Where(type => !type.IsAbstract && typeof(Form).IsAssignableFrom(type)).ToArray();
                Assert(concrete.Length == 6, "Review the window inventory when adding another form.");
                Assert(concrete.All(type => typeof(BrandedForm).IsAssignableFrom(type)), "A window bypasses the shared application icon.");
                AssertBrandIcon(f.Window, expected);
                foreach (string mode in new[] { "assessment", "history", "storage" })
                    using (var dialog = new BuildToolsWindow(f.DirectoryPath, mode)) AssertBrandIcon(dialog, expected);
                using (var settings = new SigningWindow(new SigningStore(f.DirectoryPath, Path.Combine(f.DirectoryPath, "isolated-signing"))))
                    AssertBrandIcon(settings, expected);
                foreach (SigningWindow.SigningSecretMode mode in Enum.GetValues(typeof(SigningWindow.SigningSecretMode)))
                    using (var secret = new SigningWindow.SigningSecretWindow(mode)) AssertBrandIcon(secret, expected);
                var closeType = typeof(BuildWindow).GetNestedType("CloseTaskDialog", BindingFlags.NonPublic);
                using (var close = (Form)Activator.CreateInstance(closeType, true)) AssertBrandIcon(close, expected);
                var cleanupType = typeof(BuildToolsWindow).GetNestedType("CleanupReview", BindingFlags.NonPublic);
                using (var cleanup = (Form)Activator.CreateInstance(cleanupType, BindingFlags.NonPublic | BindingFlags.Instance, null,
                    new object[] { "fixture.txt", 1, 16L }, null)) AssertBrandIcon(cleanup, expected);
                // Disposing child windows must not dispose the main/tray icon.
                AssertBrandIcon(f.Window, expected);
            }
        }
    }

    private static void AssertBrandIcon(Form window, Icon expected)
    {
        Assert(window.ShowIcon && window.Icon != null, window.GetType().Name + " has no application icon.");
        EnsureHandles(window);
        foreach (int size in new[] { 16, 32 })
            Assert(IconFingerprint(window.Icon, size) == IconFingerprint(expected, size), window.GetType().Name + " has a different icon.");
        // Inspect actual native title-bar/task-switcher icons, not only the managed property.
        foreach (int kind in new[] { 0, 1 }) {
            IntPtr handle = SendMessage(window.Handle, 0x007F, new IntPtr(kind), IntPtr.Zero); // WM_GETICON
            Assert(handle != IntPtr.Zero, window.GetType().Name + " did not assign a native window icon.");
            using (Icon actual = Icon.FromHandle(handle))
                Assert(IconFingerprint(actual, kind == 0 ? 16 : 32) == IconFingerprint(expected, kind == 0 ? 16 : 32),
                    window.GetType().Name + " native icon does not match the application.");
        }
    }
    private static string Quote(string value) { return "'" + value.Replace("'", "''") + "'"; }
    private static void PreviewTarget()
    {
        using (Fixture f = new Fixture("exit 0")) {
            Assert(Find<Button>(f.Window, "changeAssessment").Enabled, "Assessment entry missing.");
            Assert(Find<Button>(f.Window, "taskHistory").Enabled, "Task history entry missing.");
            Assert(Find<Button>(f.Window, "storageManager").Enabled, "Storage entry missing.");
            var target = Find<ComboBox>(f.Window, "buildTarget");
            Assert(target.Items.Count == 3, "Preview target missing."); target.SelectedIndex = 2;
            var stages = (TableLayoutPanel)Stages(f.Window)[0].Parent;
            var layout = (TableLayoutPanel)stages.Parent;
            Assert(layout.RowStyles[1].Height == 0, "Preview reserves a hidden build-stage row.");
            Assert(Find<Button>(f.Window, "startBuild").Text == "启动预览", "Preview start label missing.");
            Assert(!Find<Button>(f.Window, "publishOta").Visible, "OTA leaked into preview.");
            Assert(!Find<Button>(f.Window, "cancelBuild").Enabled, "Idle preview stop enabled.");
            Assert(!f.Runner.IsRunning && !f.Window.TaskRunning, "Preview selection started build.");
            f.Window.TickForTest();
            target.SelectedIndex = 0;
            Assert(Find<Button>(f.Window, "startBuild").Text == "开始构建", "APK target did not restore.");
            Assert(layout.RowStyles[1].Height > 0, "APK stage row remained collapsed after switching.");
        }
    }
    private static void CancelBeforeLaunch()
    {
        using (Fixture f = new Fixture("[Threading.Thread]::Sleep(1000); " + SuccessScript)) {
            f.Start(BuildMode.Build); f.Window.StopTask(); Finish(f);
            Assert(!File.Exists(f.Apk) && !f.Runner.IsRunning, "Cancelled queued task still generated an artifact.");
            Assert(f.Window.StatusTitle == "任务已停止", "Cancelled queued task did not settle.");
        }
    }
    private static void MaintenanceDialogs()
    {
        using (Fixture f = new Fixture("exit 0")) {
            foreach (string mode in new[] { "assessment", "history", "storage" }) {
                using (var dialog = new BuildToolsWindow(f.DirectoryPath, mode)) {
                    EnsureHandles(dialog);
                    var load = (System.Threading.Tasks.Task)typeof(BuildToolsWindow).GetMethod("LoadContent", BindingFlags.NonPublic | BindingFlags.Instance).Invoke(dialog, null);
                    Stopwatch watch = Stopwatch.StartNew();
                    while (!load.IsCompleted && watch.ElapsedMilliseconds < 10000) { PumpEvents(); Thread.Sleep(10); }
                    Assert(load.IsCompleted && !load.IsFaulted, "Maintenance content failed to load.");
                    dialog.Size = dialog.MinimumSize; dialog.PerformLayout();
                    foreach (Button button in Descendants(dialog).OfType<Button>())
                        Assert(button.Right <= button.Parent.ClientSize.Width && button.Bottom <= button.Parent.ClientSize.Height, "Maintenance button clipped: " + button.Text);
                    Screenshot(dialog, "maintenance-" + mode);
                }
            }
        }
    }
    private static void HistoryClear()
    {
        bool accept = false;
        string prompt = null;
        using (Fixture f = new Fixture("exit 0"))
        using (var dialog = new BuildToolsWindow(f.DirectoryPath, "history", message => { prompt = message; return accept; })) {
            string package = Path.Combine(f.DirectoryPath, "update.zip"), log = Path.Combine(f.DirectoryPath, "fixture.log");
            File.WriteAllText(package, "package"); File.WriteAllText(log, "log"); File.WriteAllText(f.Apk, "apk");
            for (int i = 0; i < 5; i++) BuildHistory.Append(f.DirectoryPath, new BuildHistoryEntry {
                Date = "2026-12-14 09:00:00", Target = "APK", Mode = i == 4 ? "发布热更新" : "构建",
                State = i == 4 ? "未完成" : "成功", Summary = "entry-" + i,
                ArtifactPath = i == 4 ? package : f.Apk, LogPath = log
            });
            EnsureHandles(dialog);
            var flags = BindingFlags.NonPublic | BindingFlags.Instance;
            var load = (System.Threading.Tasks.Task)typeof(BuildToolsWindow).GetMethod("LoadContent", flags).Invoke(dialog, null);
            PumpUntil(() => load.IsCompleted, 10000, "History load timed out.");
            var table = Descendants(dialog).OfType<DataGridView>().Single();
            var all = (CheckBox)dialog.Controls.Find("selectAllHistory", true).Single();
            var clear = (Button)dialog.Controls.Find("clearHistory", true).Single();
            var status = (Label)dialog.Controls.Find("historyStatus", true).Single();
            var detail = Descendants(dialog).OfType<TextBox>().Single();
            var retry = Descendants(dialog).OfType<Button>().Single(b => b.Text == "重新上传此热更新");
            Action<Control> click = control => control.GetType().GetMethod("OnClick", flags).Invoke(control, new object[] { EventArgs.Empty });
            Action<int> single = row => typeof(DataGridView).GetMethod("OnCellContentClick", flags).Invoke(table,
                new object[] { new DataGridViewCellEventArgs(table.Columns["clear"].Index, row) });
            Action wait = () => PumpUntil(() => table.Enabled, 10000, "History write did not finish.");
            Assert(table.RowCount == 5 && !clear.Enabled && all.Enabled && retry.Enabled && detail.Text.Contains("entry-4"), "Initial history action state incorrect.");
            table.Rows[1].Cells["checked"].Value = true;
            table.Rows[3].Cells["checked"].Value = true;
            Assert(clear.Enabled && all.CheckState == CheckState.Indeterminate && status.Text.Contains("已勾选 2"), "Selection count incorrect.");
            dialog.Size = dialog.MinimumSize; dialog.PerformLayout();
            Screenshot(dialog, "history-checked");
            Assert(table.Columns["Date"].Width >= table.Rows[0].Cells["Date"].PreferredSize.Width &&
                clear.Right <= clear.Parent.ClientSize.Width, "History time or clear button clipped.");
            single(0);
            Assert(prompt.Contains("1 条") && prompt.Contains("重传") && table.RowCount == 5 && retry.Enabled, "Cancelled removal lost retry or ignored the pending package.");
            click(clear);
            Assert(prompt.Contains("2 条") && !prompt.Contains("重传") && BuildHistory.Load(f.DirectoryPath).Count == 5, "Cancel or checked row targeting failed.");
            accept = true;
            single(2); wait();
            Assert(table.RowCount == 4 && status.Text.Contains("已清除 1 条") && status.Text.Contains("已勾选 2") &&
                Convert.ToBoolean(table.Rows[1].Cells["checked"].Value) && Convert.ToBoolean(table.Rows[2].Cells["checked"].Value),
                "Single clear affected other selections.");
            click(clear); wait();
            Assert(BuildHistory.Load(f.DirectoryPath).Select(entry => entry.Summary).SequenceEqual(new[] { "entry-4", "entry-0" }) &&
                !clear.Enabled && retry.Enabled && all.CheckState == CheckState.Unchecked, "Batch clear touched unchecked rows.");
            click(all);
            Assert(all.Checked && status.Text.Contains("已勾选 2") && clear.Enabled, "Select all failed.");
            click(all);
            Assert(!all.Checked && !clear.Enabled, "Deselect all failed.");
            click(all); click(clear); wait();
            Assert(prompt.Contains("重传") && !all.Enabled && !clear.Enabled && table.RowCount == 0 && !retry.Enabled &&
                detail.Text.Contains("暂无任务") && BuildHistory.Load(f.DirectoryPath).Count == 0, "Empty history still offered actions or showed old details.");
            Assert(File.ReadAllText(package) == "package" && File.ReadAllText(log) == "log" && File.ReadAllText(f.Apk) == "apk",
                "Clearing tasks altered a package or log.");
        }
    }

    private static void StorageList()
    {
        using (Fixture f = new Fixture("exit 0"))
        using (var dialog = new BuildToolsWindow(f.DirectoryPath, "storage")) {
            EnsureHandles(dialog);
            var flags = BindingFlags.NonPublic | BindingFlags.Instance;
            var models = (List<BuildStorageItem>)typeof(BuildToolsWindow).GetField("storageItems", flags).GetValue(dialog);
            string large = Path.Combine(f.DirectoryPath, "large"), small = Path.Combine(f.DirectoryPath, "small"), protectedPath = Path.Combine(f.DirectoryPath, "protected");
            models.Add(new BuildStorageItem { Path = protectedPath, Kind = "APK", Bytes = 999999, CanDelete = false, SizeKnown = true });
            models.Add(new BuildStorageItem { Path = small, Kind = "日志", Bytes = 9, CanDelete = true, SizeKnown = true });
            models.Add(new BuildStorageItem { Path = large, Kind = "APK", Bytes = 20000, CanDelete = true, SizeKnown = true });
            models.Add(new BuildStorageItem { Path = Path.Combine(f.DirectoryPath, "pending"), Kind = "缓存", IsDirectory = true, CanDelete = true });
            var apply = typeof(BuildToolsWindow).GetMethod("ApplyStorageView", flags);
            apply.Invoke(dialog, null);
            var table = Descendants(dialog).OfType<DataGridView>().Single();
            Assert(table.VirtualMode && table.RowCount == 3, "Storage does not default to virtual clearable-only rows.");
            Assert(Convert.ToString(table.Rows[0].Cells["Path"].Value) == large, "Default numeric size sort incorrect.");
            Assert(Convert.ToString(table.Rows[2].Cells["Size"].Value) == "待统计", "Unknown size displayed as zero.");
            table.Rows[1].Cells["selected"].Value = true;
            var selected = (HashSet<string>)typeof(BuildToolsWindow).GetField("checkedPaths", flags).GetValue(dialog);
            Assert(selected.Contains(small), "Virtual checkbox does not preserve its path.");
            dialog.Controls.Find("storageSort", true).OfType<ComboBox>().Single().SelectedIndex = 1;
            Assert(Convert.ToString(table.Rows[0].Cells["Path"].Value) == small && Convert.ToBoolean(table.Rows[0].Cells["selected"].Value), "Sorting lost selection or sorted formatted sizes as text.");
            dialog.Controls.Find("onlyClearable", true).OfType<CheckBox>().Single().Checked = false;
            Assert(table.RowCount == 4 && Convert.ToString(table.Rows[3].Cells["Path"].Value) == protectedPath, "Protected rows mixed with clearable items.");
            table.Rows[3].Cells["selected"].Value = true;
            Assert(!selected.Contains(protectedPath), "Protected virtual checkbox was selectable.");
            var selectAll = dialog.Controls.Find("selectClearable", true).OfType<Button>().Single();
            typeof(Button).GetMethod("OnClick", flags).Invoke(selectAll, new object[] { EventArgs.Empty });
            Assert(selected.Count == 3 && !selected.Contains(protectedPath), "Bulk selection included protected items.");
            var clearAll = dialog.Controls.Find("clearStorageSelection", true).OfType<Button>().Single();
            typeof(Button).GetMethod("OnClick", flags).Invoke(clearAll, new object[] { EventArgs.Empty });
            Assert(selected.Count == 0, "Clear selection left hidden paths selected.");
            Screenshot(dialog, "storage-sorted-list");
        }
    }
    private const string SuccessScript = "[IO.File]::WriteAllBytes(__APK__, [byte[]](1,2,3,4)); [Console]::WriteLine('BUILD SUCCEEDED'); [Console]::WriteLine('APK: ' + __APK__); exit 0";

    private sealed class Fixture : IDisposable
    {
        public readonly string DirectoryPath;
        public readonly string Script;
        public readonly string Apk;
        public readonly BuildRunner Runner;
        public readonly BuildWindow Window;

        public Fixture(string script, Func<WaitHandle, int, bool> waitForOutputEnd = null, Action<string> clipboardWriter = null)
        {
            DirectoryPath = Path.Combine(root, "隔离 UI 空格 ' " + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(DirectoryPath);
            Directory.CreateDirectory(Path.Combine(DirectoryPath, "client"));
            File.WriteAllText(Path.Combine(DirectoryPath, "client", "version.json"),
                "{\"appName\":\"掌上仓库（界面测试）\",\"version\":\"V1.0\"}", new UTF8Encoding(true));
            Script = Path.Combine(DirectoryPath, "fixture.ps1");
            Apk = Path.Combine(DirectoryPath, "测试安装包.apk");
            SetScript(script);
            Runner = new BuildRunner(new BuildRunnerOptions {
                RepositoryPath = DirectoryPath, ScriptPath = Script, SyncScriptPath = Script, LogDirectory = Path.Combine(DirectoryPath, "logs"),
                WaitForOutputEnd = waitForOutputEnd
            });
            Window = new BuildWindow(DirectoryPath, Runner, false, clipboardWriter);
            EnsureHandles(Window);
            Window.PerformLayout();
            SynchronizationContext.SetSynchronizationContext(UiContext);
        }

        public void Start(BuildMode mode)
        {
            SynchronizationContext.SetSynchronizationContext(UiContext);
            Window.StartForTest(mode);
        }

        public void SetScript(string script)
        {
            File.WriteAllText(Script, "param([switch]$CheckOnly,[switch]$PrepareOnly)\r\n$ErrorActionPreference='Stop'\r\n" +
                script.Replace("__APK__", Quote(Apk)).Replace("__DIR__", Quote(DirectoryPath)), new UTF8Encoding(true));
        }

        public void Dispose()
        {
            Runner.Cancel();
            Stopwatch watch = Stopwatch.StartNew();
            while ((Runner.IsRunning || Window.TaskRunning) && watch.ElapsedMilliseconds < 10000)
            {
                PumpEvents();
                Thread.Sleep(20);
            }
            Window.Dispose();
            Runner.Dispose();
        }
    }

    private static void EnsureHandles(Control control)
    {
        IntPtr handle = control.Handle;
        foreach (Control child in control.Controls) EnsureHandles(child);
    }

    private static void PumpUntil(Func<bool> predicate, int timeout, string reason)
    {
        Stopwatch watch = Stopwatch.StartNew();
        while (watch.ElapsedMilliseconds < timeout)
        {
            PumpEvents();
            if (predicate()) return;
            Thread.Sleep(15);
        }
        Assert(predicate(), reason);
    }

    private static void Finish(Fixture fixture)
    {
        PumpUntil(delegate { return !fixture.Window.TaskRunning && fixture.Window.RunningTask.IsCompleted; }, 30000, "Window continuation did not complete.");
        Assert(fixture.Window.RunningTask.IsCompleted, "Window task was left pending after completion.");
        fixture.Window.TickForTest();
    }

    private static void PumpEvents()
    {
        // Unshown forms do not have Application.Run's lifetime-managed context.
        // Keep continuations on this STA thread while pumping only test-owned controls.
        UiContext.Drain();
        Application.DoEvents();
        UiContext.Drain();
        SynchronizationContext.SetSynchronizationContext(UiContext);
    }

    private static T Find<T>(BuildWindow window, string name) where T : Control
    {
        T control = window.Controls.Find(name, true).OfType<T>().FirstOrDefault();
        Assert(control != null, "Missing control " + name);
        return control;
    }

    private static IEnumerable<Control> Descendants(Control control)
    {
        foreach (Control child in control.Controls)
        {
            yield return child;
            foreach (Control nested in Descendants(child)) yield return nested;
        }
    }

    private static Label[] Stages(BuildWindow window)
    {
        return Descendants(window).OfType<Label>().Where(delegate(Label label) {
            return label.Text.Length > 3 && label.Text[0] >= '1' && label.Text[0] <= '6' && label.Text.Substring(1, 2) == "  ";
        }).OrderBy(delegate(Label label) { return label.Text[0]; }).ToArray();
    }

    private static void Screenshot(Form window, string name)
    {
        window.PerformLayout();
        EnsureHandles(window);
        using (Bitmap bitmap = new Bitmap(window.Width, window.Height))
        {
            window.DrawToBitmap(bitmap, new Rectangle(Point.Empty, bitmap.Size));
            bitmap.Save(Path.Combine(root, name + ".png"), ImageFormat.Png);
        }
    }

    private static void OtaSigningTab()
    {
        using (Fixture f = new Fixture("exit 0"))
        using (var window = new SigningWindow(f.DirectoryPath)) {
            var tabs = window.Controls.Find("apkPublishTabs", true).OfType<TabControl>().Single();
            Assert(tabs.TabPages.Count == 2, "Signing and connection tabs missing.");
            Assert(window.Text.Contains("构建工具设置"), "Settings title incorrect.");
            tabs.SelectedIndex = 1; EnsureHandles(window); window.PerformLayout();
            Assert(window.Controls.Find("testOtaConnection", true).Length == 1, "Connection test not integrated in signing settings.");
            using (Bitmap image = new Bitmap(window.Width, window.Height)) {
                window.DrawToBitmap(image, new Rectangle(Point.Empty, image.Size));
                image.Save(Path.Combine(root, "ota-signing-connection.png"), ImageFormat.Png);
            }
        }
    }

    private static bool OwnVisible(Control control)
    {
        return (bool)typeof(Control).GetMethod("GetState", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(control, new object[] { 2 });
    }
    private static void OtaOnlyApk()
    {
        using (Fixture f = new Fixture("exit 0")) {
            var publish = Find<Button>(f.Window, "publishOta");
            Assert(Find<Button>(f.Window, "manageSigning").Text == "设置…", "Unified settings entry missing.");
            Assert(publish.Text == "生成并发布热更新", "Publish action label incorrect.");
            Assert(OwnVisible(publish), "APK publish action missing.");
            f.Window.SelectTargetForTest(BuildTarget.SyncHelper);
            Assert(!OwnVisible(publish) && !OwnVisible(Find<TextBox>(f.Window, "otaNotes").Parent), "Sync helper exposes hot-update actions.");
            f.Window.SelectTargetForTest(BuildTarget.Apk);
            Assert(OwnVisible(publish), "APK publish action did not return.");
            Screenshot(f.Window, "ota-apk-main");
        }
    }
    private static void OtaDirect()
    {
        using (Fixture f = new Fixture("exit 0")) {
            string scripts = Path.Combine(f.DirectoryPath, "scripts"); Directory.CreateDirectory(scripts);
            File.WriteAllText(Path.Combine(scripts, "publish-ota.ps1"), "param([string]$NotesFile)\r\nif(-not (Test-Path -LiteralPath $NotesFile)){exit 7}; [Console]::WriteLine('[4/5] Uploading fixture'); [Console]::WriteLine('PUBLISHED: 11111111-2222-3333-4444-555555555555'); exit 0", new UTF8Encoding(true));
            typeof(BuildWindow).GetMethod("StartPublish", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(f.Window, null);
            Assert(f.Window.TaskRunning && !Find<Button>(f.Window, "publishOta").Enabled, "Publish did not lock main-window actions.");
            Finish(f);
            Assert(f.Window.StatusTitle == "热更新发布成功", "Publish confirmation missing.");
            Assert(f.Window.DisplayedLog.Contains("PUBLISHED:"), "Publish log did not reach main window.");
            Assert(f.Window.DisplayedArtifact == null, "Publish exposed a stale APK artifact.");
            Assert(!f.Window.Visible, "Publish unexpectedly opened main window.");
        }
    }

    private static void Idle()
    {
        using (Fixture f = new Fixture("exit 0"))
        {
            Assert(f.Window.StatusTitle == "准备就绪", "Idle title incorrect.");
            Assert(Find<Button>(f.Window, "startBuild").Enabled && Find<Button>(f.Window, "checkEnvironment").Enabled &&
                Find<Button>(f.Window, "prepareEnvironment").Enabled && Find<Button>(f.Window, "manageSigning").Enabled,
                "Idle entry buttons were disabled.");
            Assert(!Find<Button>(f.Window, "cancelBuild").Enabled && !Find<Button>(f.Window, "openApk").Enabled &&
                !Find<Button>(f.Window, "copyError").Enabled, "Idle result buttons were active.");
            Assert(Stages(f.Window).Length == 6, "Missing stage labels.");
            Assert(!f.Window.Visible, "The component test unexpectedly showed a window.");
            Screenshot(f.Window, "idle");
        }
    }

    private static void Success()
    {
        using (Fixture f = new Fixture("[Console]::WriteLine('[1/5] 同步源码'); [Console]::WriteLine('[2/5] 安装依赖'); [Console]::WriteLine('[3/5] 编译测试'); while(-not [IO.File]::Exists((Join-Path __DIR__ 'continue.fixture'))){[Threading.Thread]::Sleep(20)}; [Console]::WriteLine('[4/5] 校验测试'); [Console]::WriteLine('[5/5] 保存测试'); " + SuccessScript))
        {
            f.Start(BuildMode.Build);
            Assert(!Find<Button>(f.Window, "startBuild").Enabled && Find<Button>(f.Window, "cancelBuild").Enabled,
                "Busy commands not updated immediately.");
            HashSet<string> observedStages = new HashSet<string>();
            PumpUntil(delegate {
                f.Window.TickForTest();
                BuildSnapshot observed = f.Runner.GetSnapshot();
                string description = observed.Stage + "|" + observed.State + "|" + observed.StageText + "|" + f.Window.StatusTitle + "|" + f.Window.StatusDetail;
                if (observedStages.Add(description)) File.AppendAllText(Path.Combine(root, "running-stage-observations.txt"), description + Environment.NewLine, Encoding.UTF8);
                return observed.Stage == 3 && f.Window.StatusDetail.Contains("编译");
            }, 30000, "No stage 3 output. See running-stage-observations.txt.");
            Assert(f.Window.StatusDetail.Contains("编译") && f.Window.StatusDetail.Contains("ARM64"), "Current stage detail was not shown in the friendly UI wording.");
            Screenshot(f.Window, "running");
            File.WriteAllText(Path.Combine(f.DirectoryPath, "continue.fixture"), "continue");
            Finish(f);
            Assert(f.Window.StatusTitle == "构建成功" && f.Window.DisplayedApk == f.Apk, "Success result did not expose the actual fixture APK.");
            Assert(!Descendants(f.Window).OfType<Label>().Any(label => label.Text.Contains("日志持续保存中")),
                "A completed build still displays its running log activity.");
            Assert(Find<Button>(f.Window, "openApk").Enabled && Find<Button>(f.Window, "openLog").Enabled &&
                !Find<Button>(f.Window, "cancelBuild").Enabled && Find<Button>(f.Window, "startBuild").Enabled,
                "Success button state incorrect.");
            Assert(Stages(f.Window).All(delegate(Label label) { return label.ForeColor == Good; }), "A successful full build left incomplete stages.");
            Screenshot(f.Window, "success");
        }
    }

    private static void SuccessWithLogWarning()
    {
        bool injectTimeout = true;
        // Fault injection waits for fixture output before withholding its EOF
        // acknowledgement. No persistent external process or timing race is used.
        Func<WaitHandle, int, bool> wait = delegate(WaitHandle signal, int timeout) {
            bool ended = signal.WaitOne(timeout);
            Assert(ended, "Fixture output did not drain before fault injection.");
            return !injectTimeout;
        };
        string script = SuccessScript.Replace("exit 0", "[Console]::WriteLine('SHA256: '+(Get-FileHash -LiteralPath __APK__ -Algorithm SHA256).Hash.ToLowerInvariant()); exit 0");
        using (Fixture f = new Fixture(script, wait)) {
            f.Start(BuildMode.Build); Finish(f);
            Assert(f.Window.StatusTitle == "构建成功" && f.Window.DisplayedApk == f.Apk, "Warning converted verified success into a failed result.");
            Assert(f.Window.StatusDetail.Contains("日志收尾异常") && Find<Label>(f.Window, "buildResult").Text.Contains("提示："), "Success warning is not visible.");
            Assert(Find<Label>(f.Window, "buildResult").Text.Contains(Path.GetFileName(f.Apk)), "Warning summary lost the delivered artifact name.");
            Assert(Find<Button>(f.Window, "openApk").Enabled && Find<Button>(f.Window, "openLog").Enabled &&
                !Find<Button>(f.Window, "copyError").Enabled, "Warning success lost artifact/log actions or exposed failure action.");
            Assert(Descendants(f.Window).OfType<ProgressBar>().Single().Value == 100 &&
                Stages(f.Window).All(delegate(Label label) { return label.ForeColor == Good; }), "Warning success did not retain completed progress.");
            var history = BuildHistory.Load(f.DirectoryPath);
            Assert(history.Count == 1 && history[0].State == "成功" && history[0].ArtifactPath == f.Apk &&
                history[0].Summary.Contains("日志"), "Warning history lost its success classification, artifact, or warning summary.");
            Screenshot(f.Window, "success-log-warning");

            injectTimeout = false;
            f.SetScript("[Console]::WriteLine('CHECK PASSED: fixture'); exit 0");
            f.Start(BuildMode.CheckEnvironment); Finish(f);
            Assert(f.Window.StatusTitle == "环境检查通过" && !f.Window.StatusDetail.Contains("日志收尾异常"), "Next task retained the old warning.");
            Assert(BuildHistory.Load(f.DirectoryPath)[0].Summary == "任务已完成", "Old warning leaked into the next history entry.");
        }
    }

    private static void FailureWithLogWarning()
    {
        using (Fixture f = new Fixture("[Console]::WriteLine('BUILD FAILED: fixture 编译错误'); exit 7",
            delegate(WaitHandle signal, int timeout) { Assert(signal.WaitOne(timeout), "Fixture output did not drain."); return false; })) {
            f.Start(BuildMode.Build); Finish(f);
            Assert(f.Window.StatusTitle == "任务未完成" && f.Window.StatusDetail.Contains("fixture 编译错误"), "Log warning concealed the actual failure.");
            Assert(!Find<Button>(f.Window, "openApk").Enabled && Find<Button>(f.Window, "copyError").Enabled,
                "Failed build with warning exposed an artifact or disabled its error action.");
            var history = BuildHistory.Load(f.DirectoryPath);
            Assert(history.Count == 1 && history[0].State == "未完成" && history[0].Summary.Contains("fixture 编译错误"),
                "Failure history was replaced by a warning success summary.");
        }
    }

    private static void CopyErrorSummaryFeedback()
    {
        string copied = null;
        bool locked = false;
        using (Fixture f = new Fixture("[Console]::WriteLine('BUILD FAILED: fixture https://test:secret@example.invalid/job'); exit 7",
            clipboardWriter: delegate(string text) {
                if (locked) throw new ExternalException("clipboard in use");
                copied = text;
            })) {
            f.Start(BuildMode.Build);
            Finish(f);
            var button = Find<Button>(f.Window, "copyError");
            var click = typeof(Button).GetMethod("OnClick", BindingFlags.Instance | BindingFlags.NonPublic);
            var detail = f.Window.StatusDetail;
            Assert(button.Enabled && button.Text == "复制错误摘要", "Copy button was not ready.");
            click.Invoke(button, new object[] { EventArgs.Empty });
            Assert(copied != null && copied.Contains("fixture") && !copied.Contains("secret"), "Summary was blank or unredacted.");
            Assert(button.Text == "摘要已复制" && button.ForeColor == Good, "Missing success feedback.");
            locked = true;
            click.Invoke(button, new object[] { EventArgs.Empty });
            Assert(button.Enabled && button.Text == "复制失败，请重试" && button.ForeColor != Good, "Clipboard failure looked successful.");
            Assert(f.Window.StatusDetail == detail, "Copy feedback overwrote the build error.");
            locked = false;
            click.Invoke(button, new object[] { EventArgs.Empty });
            Assert(button.Text == "摘要已复制", "Retry did not recover.");
            PumpUntil(delegate { f.Window.TickForTest(); return button.Text == "复制错误摘要"; }, 5000, "Copy status did not reset.");
            click.Invoke(button, new object[] { EventArgs.Empty });
            f.Window.SelectTargetForTest(BuildTarget.SyncHelper);
            Assert(!button.Enabled && button.Text == "复制错误摘要", "Previous feedback carried over to another target.");
        }
    }

    private static void FailureAfterSuccess()
    {
        using (Fixture f = new Fixture(SuccessScript))
        {
            f.Start(BuildMode.Build);
            Finish(f);
            Assert(f.Window.DisplayedApk != null, "Prerequisite success failed.");
            f.SetScript("[Console]::WriteLine('BUILD FAILED: fixture 编译错误'); exit 7");
            f.Start(BuildMode.Build);
            Assert(f.Window.DisplayedApk == null && !Find<Button>(f.Window, "openApk").Enabled, "Previous APK remained active during a new task.");
            Finish(f);
            Assert(f.Window.StatusTitle == "任务未完成" && f.Window.StatusDetail.Contains("fixture 编译错误"), "Failure explanation was lost.");
            Assert(f.Window.DisplayedApk == null && !Find<Button>(f.Window, "openApk").Enabled &&
                Find<Button>(f.Window, "copyError").Enabled, "A failed task exposed a stale APK or disabled its error action.");
            Screenshot(f.Window, "failed");
        }
    }

    private static void Attention()
    {
        using (Fixture f = new Fixture("[Console]::WriteLine('[GUI:ATTENTION:SDK_LICENSE]'); exit 2"))
        {
            f.Start(BuildMode.Build);
            Finish(f);
            Assert(f.Window.StatusTitle == "需要先准备环境" && f.Window.StatusDetail.Contains("准备环境"), "SDK action was not visible.");
            Assert(Find<Button>(f.Window, "prepareEnvironment").Enabled && Find<Button>(f.Window, "copyError").Enabled &&
                !Find<Button>(f.Window, "openApk").Enabled && f.Window.DisplayedApk == null, "SDK attention button state incorrect.");
            Screenshot(f.Window, "needsattention");
        }
    }

    private static void SelectedLog()
    {
        using (Fixture f = new Fixture("[Console]::WriteLine('[3/5] 连续日志'); for($i=0;$i -lt 25;$i++){ [Console]::WriteLine('日志行 '+$i) }; " +
            "while(-not [IO.File]::Exists((Join-Path __DIR__ 'continue-selection-test'))){ [Threading.Thread]::Sleep(20) }; " +
            "for($i=25;$i -lt 500;$i++){ [Console]::WriteLine('日志行 '+$i) }; " + SuccessScript))
        {
            f.Start(BuildMode.Build);
            PumpUntil(delegate { f.Window.TickForTest(); return f.Window.DisplayedLog.Contains("日志行 20"); }, 30000, "No initial logs.");
            RichTextBox log = Find<RichTextBox>(f.Window, "buildLog");
            int start = log.Text.IndexOf("日志行 1", StringComparison.Ordinal);
            log.Select(start, 5);
            string selectedCopy = log.SelectedText;
            File.WriteAllText(Path.Combine(f.DirectoryPath, "continue-selection-test"), "continue");
            Finish(f);
            Assert(log.SelectedText == selectedCopy && log.SelectionStart == start, "Incoming output disturbed selected log text.");
            Assert(f.Window.StatusTitle == "构建成功" && f.Window.DisplayedLog.Contains("日志行 499"), "Selecting/reading a log copy blocked background output.");
        }
    }

    private static void Background()
    {
        using (Fixture f = new Fixture("[Console]::WriteLine('[3/5] 后台测试'); [Threading.Thread]::Sleep(400); for($i=0;$i -lt 3500;$i++){[Console]::WriteLine('BG '+$i)}; " + SuccessScript))
        {
            f.Start(BuildMode.Build);
            f.Window.ContinueInBackground();
            Assert(f.Window.IsInBackground && !f.Window.Visible, "Continue-in-background did not hide the window.");
            Stopwatch watch = Stopwatch.StartNew();
            // No DoEvents, UI timer, or TickForTest while the real worker produces all output.
            // Snapshotting now starts asynchronously too. Wait for the background
            // worker to enter its first state without pumping the UI continuation.
        while (f.Runner.GetSnapshot().State == BuildState.Idle && watch.ElapsedMilliseconds < 45000) Thread.Sleep(25);
        while (f.Runner.IsRunning && watch.ElapsedMilliseconds < 45000) Thread.Sleep(25);
            Assert(!f.Runner.IsRunning && f.Runner.GetSnapshot().State == BuildState.Succeeded,
                "Background worker depended on UI polling.");
            Assert(f.Runner.GetSnapshot().DroppedDisplayLines > 0, "Fixture did not exercise its bounded display queue.");
            Finish(f);
            Assert(f.Window.StatusTitle == "构建成功" && f.Window.IsInBackground, "Completion did not preserve hidden background state.");
        }
    }

    private static void CancelAndRestart()
    {
        using (Fixture f = new Fixture("[Console]::WriteLine('[3/5] 等待停止'); [Threading.Thread]::Sleep(60000); " + SuccessScript))
        {
            f.Start(BuildMode.Build);
            PumpUntil(delegate { return f.Runner.GetSnapshot().Stage == 3; }, 30000, "Cancellation fixture never started.");
            Stopwatch watch = Stopwatch.StartNew();
            f.Window.StopTask();
            Assert(watch.ElapsedMilliseconds < 1000, "Stop blocked the UI thread.");
            Finish(f);
            Assert(f.Window.StatusTitle == "任务已停止" && !Find<Button>(f.Window, "openApk").Enabled &&
                Find<Button>(f.Window, "startBuild").Enabled, "Cancellation did not restore commands.");
            f.SetScript(SuccessScript);
            f.Start(BuildMode.Build);
            Finish(f);
            Assert(f.Window.StatusTitle == "构建成功", "The same window could not start again after cancellation.");
        }
    }

    private static void DuplicateStart()
    {
        using (Fixture f = new Fixture("[Console]::WriteLine('[3/5] single'); [Threading.Thread]::Sleep(350); " + SuccessScript))
        {
            f.Start(BuildMode.Build);
            f.Start(BuildMode.CheckEnvironment);
            Finish(f);
            Assert(f.Runner.GetSnapshot().Mode == BuildMode.Build && f.Window.StatusTitle == "构建成功", "Duplicate UI start replaced the running task.");
        }
    }

    private static void CheckEnvironment()
    {
        using (Fixture f = new Fixture("[Console]::WriteLine('CHECK PASSED: fixture only'); exit 0"))
        {
            f.Start(BuildMode.CheckEnvironment);
            Finish(f);
            Assert(f.Window.StatusTitle == "环境检查通过" && !Find<Button>(f.Window, "openApk").Enabled && f.Window.DisplayedApk == null,
                "Environment-only operation exposed a build artifact.");
            Label[] stages = Stages(f.Window);
            Assert(stages.Count(delegate(Label label) { return label.ForeColor == Good; }) == 1 && stages[0].ForeColor == Good,
                "Environment check incorrectly marked compilation/delivery stages complete.");
            Screenshot(f.Window, "environment-checked");
        }
    }

    private static void CompletedCloseDecision()
    {
        using (Fixture f = new Fixture(SuccessScript))
        {
            f.Start(BuildMode.Build);
            Finish(f);
            Assert(f.Window.ApplyCloseDecision(DialogResult.Yes), "A background choice made after completion kept the close request blocked.");
            Assert(f.Window.ApplyCloseDecision(DialogResult.No), "A stop-and-exit choice made after completion kept the close request blocked.");
            Assert(!f.Window.ApplyCloseDecision(DialogResult.Cancel), "Cancel unexpectedly allowed the window to close.");
        }
    }

    private static void SingleInstanceWake()
    {
        using (Fixture f = new Fixture("exit 0"))
        using (ManualResetEvent ready = new ManualResetEvent(false))
        {
            string identity;
            using (SHA256 hash = SHA256.Create())
                identity = BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(
                    f.DirectoryPath.ToUpperInvariant() + "|" + WindowsIdentity.GetCurrent().User.Value))).Replace("-", String.Empty);
            string mutexName = @"Local\ChipmunksApkBuilderWindow_" + identity;
            string wakeName = @"Local\ChipmunksApkBuilderWake_" + identity;
            bool signaled = false;
            Exception ownerError = null;
            Thread owner = new Thread(delegate()
            {
                try
                {
                    using (Mutex mutex = new Mutex(false, mutexName))
                    {
                        Assert(mutex.WaitOne(0), "Fake repository window mutex was not unique.");
                        try
                        {
                            using (EventWaitHandle wake = new EventWaitHandle(false, EventResetMode.AutoReset, wakeName))
                            {
                                ready.Set();
                                signaled = wake.WaitOne(5000);
                            }
                        }
                        finally { mutex.ReleaseMutex(); }
                    }
                }
                catch (Exception error) { ownerError = error; ready.Set(); }
            });
            owner.IsBackground = true;
            owner.Start();
            Assert(ready.WaitOne(5000), "Fake owner did not prepare its IPC handles.");
            if (ownerError != null) throw ownerError;
            MethodInfo run = typeof(Chipmunks.ApkBuilder.Program).GetMethod("RunSingleInstance", BindingFlags.Static | BindingFlags.NonPublic);
            Assert(run != null, "Program instance coordinator is missing.");
            int exit = (int)run.Invoke(null, new object[] { f.DirectoryPath });
            Assert(owner.Join(6000), "Fake owner did not finish receiving its wake event.");
            if (ownerError != null) throw ownerError;
            Assert(exit == 0 && signaled, "The second launch did not signal the existing window.");
        }
    }

    private static void VerifyLayout(BuildWindow window)
    {
        window.PerformLayout();
        foreach (Button button in Descendants(window).OfType<Button>())
        {
            Rectangle bounds = button.Parent.ClientRectangle;
            Assert(button.Left >= -1 && button.Top >= -1 && button.Right <= bounds.Right + 1 && button.Bottom <= bounds.Bottom + 1,
                "Button clipped: " + button.Name + " " + button.Bounds + " parent=" + bounds);
            Size text = TextRenderer.MeasureText(button.Text, button.Font, Size.Empty, TextFormatFlags.NoPadding);
            Assert(text.Width + 8 <= button.ClientSize.Width && text.Height <= button.ClientSize.Height,
                "Button text clipped: " + button.Name + " text=" + text + " client=" + button.ClientSize);
            foreach (Button other in button.Parent.Controls.OfType<Button>())
                if (other != button) Assert(!button.Bounds.IntersectsWith(other.Bounds), "Buttons overlap: " + button.Name + "/" + other.Name);
        }
        RichTextBox log = Find<RichTextBox>(window, "buildLog");
        Assert(log.Width > 100 && log.Height > 50, "Log area became unusable.");
        foreach (Control sibling in log.Parent.Controls)
            if (sibling != log) Assert(!log.Bounds.IntersectsWith(sibling.Bounds), "Log header overlays the log area.");
    }

    private static void MinimumLayout()
    {
        using (Fixture f = new Fixture("exit 0"))
        {
            f.Window.Size = f.Window.MinimumSize;
            VerifyLayout(f.Window);
            Screenshot(f.Window, "minimum-size");
        }
    }

    private static void ScaledLayout()
    {
        using (Fixture f = new Fixture("exit 0"))
        {
            f.Window.AutoScaleMode = AutoScaleMode.None;
            f.Window.Scale(new SizeF(1.5F, 1.5F));
            VerifyLayout(f.Window);
            Screenshot(f.Window, "scaled-150-percent");
        }
    }

    private static void RealProjectIdlePreview()
    {
        const string repository = @"D:\Chipmunks_APP";
        using (BuildRunner runner = new BuildRunner(new BuildRunnerOptions { RepositoryPath = repository }))
        using (BuildWindow window = new BuildWindow(repository, runner, false))
        {
            EnsureHandles(window);
            Screenshot(window, "real-project-idle");
            window.SelectTargetForTest(BuildTarget.SyncHelper);
            Screenshot(window, "real-project-sync-idle");
            Assert(!runner.IsRunning && !window.Visible, "Idle preview started a task or showed a desktop window.");
            Console.WriteLine("PREVIEW real-project-idle.png (idle render only; no build started)");
        }
    }

    private static void SyncTarget()
    {
        using (Fixture f = new Fixture(SuccessScript)) {
            f.Start(BuildMode.Build); Finish(f);
            Assert(f.Window.DisplayedArtifact != null, "APK setup failed.");
            Assert(f.Window.SelectTargetForTest(BuildTarget.SyncHelper), "Could not select sync target.");
            Assert(f.Window.DisplayedArtifact == null && !Find<Button>(f.Window, "openApk").Enabled && !Find<Button>(f.Window, "openLog").Enabled && f.Window.DisplayedLog == "", "Target switch kept stale APK/log result.");
            Assert(Find<Button>(f.Window, "openApk").Text.Contains("EXE"), "Artifact command still refers to APK.");
            f.SetScript("[Console]::WriteLine('[1/4] dependencies'); while(-not [IO.File]::Exists((Join-Path __DIR__ 'stage1.continue'))){[Threading.Thread]::Sleep(20)}; " +
                "[Console]::WriteLine('[2/4] check sources'); while(-not [IO.File]::Exists((Join-Path __DIR__ 'stage2.continue'))){[Threading.Thread]::Sleep(20)}; " +
                "[Console]::WriteLine('[3/4] compile'); $exe=Join-Path __DIR__ 'sync.exe'; [IO.File]::WriteAllBytes($exe,[byte[]](1)); " +
                "[Console]::WriteLine('[4/4] save'); $sha=(Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant(); " +
                "[IO.File]::WriteAllText($exe+'.sha256',($sha+'  sync.exe')); " +
                "[IO.File]::WriteAllText($exe+'.verification.json',(@{buildId=$env:CHIPMUNKS_BUILD_TASK_ID;file='sync.exe';length=1;sha256=$sha}|ConvertTo-Json)); " +
                "[Console]::WriteLine('EXE: '+$exe); [Console]::WriteLine('EXE-BUILD-ID: '+$env:CHIPMUNKS_BUILD_TASK_ID); " +
                "[Console]::WriteLine('SHA256: '+$sha); [Console]::WriteLine('VERIFICATION: '+$exe+'.verification.json'); [Console]::WriteLine('BUILD SUCCEEDED'); exit 0");
            f.Start(BuildMode.Build);
            PumpUntil(delegate { f.Window.TickForTest(); return f.Runner.GetSnapshot().Stage == 1 && f.Window.StatusDetail.Contains("Python"); }, 30000, "Sync stage 1 did not describe Python dependencies.");
            Assert(Stages(f.Window)[1].Text.Contains("准备依赖"), "Sync stage 1 label differs from actual script order.");
            File.WriteAllText(Path.Combine(f.DirectoryPath, "stage1.continue"), "continue");
            PumpUntil(delegate { f.Window.TickForTest(); return f.Runner.GetSnapshot().Stage == 2 && f.Window.StatusDetail.Contains("源码"); }, 10000, "Sync stage 2 did not describe source/resource checks.");
            Assert(Stages(f.Window)[2].Text.Contains("检查源码"), "Sync stage 2 label differs from actual script order.");
            File.WriteAllText(Path.Combine(f.DirectoryPath, "stage2.continue"), "continue");
            Finish(f);
            Assert(f.Window.StatusTitle == "构建成功" && f.Window.StatusDetail.Contains("同步助手 EXE") && f.Window.DisplayedArtifact.EndsWith("sync.exe"), "Sync success UI/artifact incorrect.");
            Assert(Stages(f.Window).Take(5).All(delegate(Label label) { return label.ForeColor == Good; }), "Sync stage progression incomplete.");
            VerifyLayout(f.Window);
            Screenshot(f.Window, "sync-success");
            f.Window.SelectTargetForTest(BuildTarget.Apk);
            Assert(f.Window.DisplayedArtifact == null && Find<Button>(f.Window, "openApk").Text.Contains("APK"), "Returning to APK retained EXE result.");
        }
    }

    private static void TargetLock()
    {
        using (Fixture f = new Fixture("[Console]::WriteLine('[3/4] compiling'); Start-Sleep -Seconds 60")) {
            f.Window.SelectTargetForTest(BuildTarget.SyncHelper);
            f.Start(BuildMode.Build);
            Assert(!Find<ComboBox>(f.Window, "buildTarget").Enabled && !Find<Button>(f.Window, "manageSigning").Enabled, "Target/signing still interactive while running.");
            Assert(!f.Window.SelectTargetForTest(BuildTarget.Apk) && f.Window.SelectedTarget == BuildTarget.SyncHelper, "Running target was changed.");
            f.Window.StopTask(); Finish(f);
            Assert(Find<ComboBox>(f.Window, "buildTarget").Enabled && Find<Button>(f.Window, "manageSigning").Enabled, "Target/signing stayed disabled after stop.");
        }
    }

    private static void SigningEntry()
    {
        using (Fixture f = new Fixture("exit 0")) {
            Assert(!Descendants(f.Window).Any(delegate(Control c) { return c.Name == "openBackupCmd" || c.Text.Contains("CMD") || c.Text.Contains(".bat"); }), "A removed CMD entry remains.");
            int calls = 0;
            f.Window.ManageSigningRequested += delegate(IWin32Window owner) { Assert(owner == f.Window, "Signing dialog owner mismatch."); calls++; };
            // Invoke the test-owned button handler without showing a desktop form.
            typeof(Button).GetMethod("OnClick", BindingFlags.NonPublic | BindingFlags.Instance).Invoke(Find<Button>(f.Window, "manageSigning"), new object[] { EventArgs.Empty });
            Assert(calls == 1, "Signing event was not raised.");
        }
    }
}
