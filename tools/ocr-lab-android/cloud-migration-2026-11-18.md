# 云端标签试验迁移与交付记录

日期：2026-11-18。范围为独立的 `tools/ocr-lab-android`，延续原试验应用的包名和测试签名，替换旧手机端 OCR＋文字模型方案。正式掌上仓库的界面、ERP、业务数据库、打印与热更新流程不在本次改动范围。

## 最终交付

- APK：`artifacts/Chipmunks-Label-Cloud-Lab.apk`。
- 名称：「标签云识别试验」。包名：`com.chipmunks.ocrlab`。
- 版本：`0.4.0-cloud-test`，versionCode 6；Android 8.0 以上，ARM64。
- 大小：7,496,034 字节，约 7.15 MiB。
- SHA-256：`85AE1AE0765F8C0BD82BFC7091DC5A6130F24E4A3E84463FEA25C012AC38353D`。
- 证书 SHA-256：`c15031907b9bd421608b0762cf7cb6b1354c05b3e5eeae70c0218e6b88bd75cb`。

旧 AI 包 versionCode 5、旧 OCR 包 versionCode 3 与新包的包名、证书一致，满足覆盖安装的版本与签名条件。正式 APP 包名 `com.chipmunks.traceability`，未使用其签名或数据库。设备上的覆盖安装与实际运行仍需用户验收。

## 文件与行为变化

| 文件/类别 | 变化与目的 |
| --- | --- |
| `CaptureActivity.java`、`AutoCaptureGate.java` | CameraX 预览与最新帧分析；本地亮度、对比度、细节、锐度和运动检查通过后自动拍一次，直接返回首页。启动等待 800ms，稳定约 900ms；不逐帧上传。取景框与分析坐标经过旋转/裁剪变换映射，保存共享视野的照片，避免机械切掉标签边缘。保留小型手动拍照后备入口。 |
| `MainActivity.java`、`LabelImageView.java` | 相机/相册结果到达后直接识别；首页显示原图、所选模板字段、耗时、大小、Token；允许核对修改并复制 JSON。取消、销毁及新任务使用请求代次隔离；回到前台不重发。 |
| `CloudLabelClient.java`、`CloudConfig.java` | 官方北京 HTTPS 接口；关闭思考、严格 JSON Schema、20 秒请求超时、无自动重试或重定向。图片长边最多 1280、JPEG 85。跨照片共享 OkHttp 连接，每张照片独立取消状态，避免旧任务关闭新任务或清空连接池。 |
| `CloudConfigStore.java`、`CloudSettingsActivity.java` | 设备配置 Base URL、模型、API Key；Android Keystore AES/GCM 加密密钥。Key 不回填、不进入实例状态，允许密码框长按粘贴。APK 不包含 Key，第一次使用需要在设备填写。 |
| `LabelTemplate.java`、`TemplateStore.java`、`TemplateActivity.java` | 内置通用 11 字段和精简 4 字段，最多 20 个自定义模板；保存供应商、所选字段及别名/语义位置提示。内置模板只能另存，不能覆盖删除。单层纵向滚动，不恢复键盘自动抬升。 |
| `StrictJson.java`、`LabelFields.java` | 严格校验响应完整性、重复键、字段集合、类型及长度；日期码不推算成年月日；其他编码保留前导零。最终 JSON 的数量为整数，未识别字段为 null。全空结果不能直接确认复制。 |
| `LegacyArtifactCleanup.java` | 覆盖安装后在工作线程清理本试验应用私有的旧模型、坐标模板和推理缓存；包含旧交付 APK 实际使用的无后缀目录 `qwen3.5-text`、`ppocrv5-mobile` 等。拒绝符号链接和越界路径；保留新云模板、配置和相册原文件。清理失败会提示并在下次启动重试。 |
| `app/build.gradle`、`settings.gradle`、Manifest、备份规则 | 移除离线 OCR/MNN 模型、JNI 构建和资产源；加入云端网络权限及配置/模板页面。独立测试应用禁止系统云备份和设备迁移复制配置。 |
| `build-apk.ps1`、`check-cloud-apk.py`、README | 取消模型下载/转换/NDK流程；执行 Java 测试、Android lint、构建、签名与包内容扫描。修正本机构建 SDK properties 的 Windows 路径转义。 |
| 旧 `OcrEngine`、`OcrBlock`、`OcrResult`、`FieldTemplate` 及旧模板测试 | 已从源码删除；图片文字坐标选择、离线识别引擎与模型准备流程不再使用。 |

相机暂停时使会话失效、解绑相机、分离照片归属并重置拍照状态，不依赖旧 CameraX 回调才能恢复；迟到回调只处理自己的文件。首页云请求已经由用户发起后允许在后台完成，但恢复不会重复提交。

## 实际验证

1. 最终构建脚本退出码 0，`:app:testDebugUnitTest :app:lintDebug :app:assembleDebug` 成功。
2. Java 单元测试 **29/29**，0 失败、0 错误。覆盖自动捕获时序/画面门限、单次触发、URL 限制、字段与模板、取消后禁止上传、云端响应完整性、旧模型定向清理及幂等。
3. Android lint **0 errors、11 warnings**；剩余均为中文 UI 硬编码/字符串拼接的国际化提示，不是编译或 API 兼容性错误。CameraX 旋转常量与坐标变换实验 API 声明问题已修正，没有设置全局忽略或 lint baseline。
4. 独立桌面云工具 **26/26** 离线测试通过，无模型请求。
5. 最终 APK 的签名校验、Android 13 签名格式校验及 `zipalign -c -P 16 -v 4` 均通过。仅包含两个 CameraX ARM64 原生库，全部 ELF PT_LOAD 为 16,384 字节对齐。
6. 最终 APK 的 assets 为空；无 `.mnn`、`.weight`、`.onnx`、旧 OCR 引擎类、MNN 运行库或疑似 API Key。新云请求类、自动取景类和模板页均存在。
7. `git diff --check -- tools/ocr-lab-android` 退出码 0，只有原仓库 LF/CRLF 转换提示。

### 使用同一 Android 协议的真实云端试验

用实际 Java `CloudLabelClient.requestJson` 构造请求，再用同一个 Java `parseResponse` 解析真实响应；传输在电脑 Python 端执行，不能当作手机 OkHttp、镜头或网络实测。图片为用户提供的 `QQ_2026-11-18_13-25-31.png`，859×526，SHA-256 `3330e5ad80edcd2050cc58db39697a84a7c1f05ed6494cb9cb297417763b6505`。JPEG 85 为 73,827 字节。

| 模板 | 本次完整云请求耗时 | 结果 |
| --- | ---: | --- |
| 通用 11 字段 | 3,735.58 ms | Android 解析通过；型号 PCSR2512BR010M6、批次 20-MI261028A03、数量 400、日期码 2644，其他字段为空。 |
| 精简 4 字段 | 2,196.25 ms | Android 解析通过；四个字段与上项一致。 |

每个模板只有一次请求，不能由此宣称精简模板稳定提速或已经满足一秒目标。上述耗时包含连接、上传、排队、推理、完整响应返回，不含相机取景和拍照。详细非敏感报告在 Git 忽略的 `tools/label-cloud-lab/output/android-protocol-smoke/report.json`，未保存 API Key、Base64 图片或云端原始响应。

## 尚需真机验收

当前 ADB 未连接设备，因此未实测红米 Note 10 Pro、D6 PDA、真实仓库网络、Keystore 保存、相机门限及触摸布局。

建议依次验证：配置 Key 后重启仍可识别；自动取景一张成功后只返回一次；连续 10 张无旧结果混入；移动/反光/空白时不抢拍；取景时返回、切后台再恢复；识别时返回取消再扫新图；模板勾选字段与 JSON 一致；320/360dp、字体 1.3 和横屏下各页面可手动滚动到末尾。正式 APP 的 UI 不在本轮改动中，因此没有用其 TypeScript/Jest 替代独立 Android 的验证。

自动取景只判断画面质量与稳定性，未检测“这是标签”的语义或标签边界，丰富纹理背景可能触发；未宣称能够自动辨认任意标签。模板用于本次请求的语义提示，不是训练模型或保存照片绝对坐标。云端结果仍需对照实物核对，不自动写业务数据。

## 端侧文件清理的实际状态

**已完成：** 删除旧源码/依赖/打包入口；最终 APK 不含旧模型；当前 `app/build` 的新 APK 与编译内容已更新为云端方案。手机旧模型的定向清理逻辑和单元测试已加入，实际设备清理待安装验收。

**未完成：** 电脑磁盘上的旧忽略目录及两份旧 APK 尚未删除。自动审批两次拒绝了限定在本试验目录内的 PowerShell 删除命令，仅返回 `blocked by policy`，没有提供进一步原因；未绕过该拒绝，也未将这些文件宣称为已删除。它们已不被新构建引用或打包。

以下为已核实的旧端侧内容，路径相对本目录，供人工清理；请保留 `.keys/ocr-lab-test.jks` 和新的云端 APK：

| 路径 | 大小/说明 |
| --- | ---: |
| `build/dependencies` | 1,721,274,812 字节，旧模型、MNN 源码/运行库与转换依赖。 |
| `build/hybrid-assets` | 505,741,342 字节，旧混合模型资产。 |
| `build/offline-assets` | 547,667,527 字节，旧离线模型资产。 |
| `build/jni-libs` | 10,485,448 字节，旧 JNI 运行库。 |
| `build/mnn-runtime` | 42,659,876 字节，旧运行时缓存。 |
| `build/native` | 90,540,098 字节，旧原生编译产物。 |
| `build/native-bridge` | 2,893,449 字节，旧桥接产物。 |
| `build/ui-parser-tests` | 20,094 字节，旧验证临时文件。 |
| `artifacts/Chipmunks-Label-AI-Lab.apk` | 522,545,683 字节，旧 AI 测试包。 |
| `artifacts/Chipmunks-OCR-Lab.apk` | 50,949,308 字节，旧 OCR 测试包。 |
| `app/src/main/cpp` | 空目录，旧 JNI 源码文件已无。 |

`build/reports` 含本轮 Gradle 报告，不与旧模型目录混称为“已清理”。当前仓库另外已有 `client/screens/rules/RuleFolderManager.tsx` 及其测试的修改，本轮未修改、回退或归入云端交付。没有发布正式热更新、构建正式 APP/EXE、提交或推送 Git。
