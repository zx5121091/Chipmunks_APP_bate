# 标签云端识别试验

独立的电脑端验证工具，用于先确认「标签照片 → 阿里云百炼 → 字段 JSON」的准确率、完整耗时和实际 Token 用量。本目录不依赖掌上仓库的业务数据库，不修改正式 APP，也不启动现有 ERP 或同步助手服务。

默认模型为 `qwen3.8-flash`，使用北京地域、非思考模式和 JSON Schema。每次命令只识别明确选择的图片，不自动扫描图片文件夹，不在启动或导入模块时上传图片，不自动重试请求。运行识别会把所选图片处理后的 JPEG 上传到阿里云，按账号的免费额度和计费规则结算。

## 首次配置

需要 Windows、Python 3.12 和 Pillow。当前开发机已安装这些运行依赖。

在本目录执行以下命令，把 `你的业务空间ID` 替换为百炼控制台显示的实际值；也可以使用控制台直接复制的北京 OpenAI 兼容 Base URL：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\configure.ps1 -BaseUrl "https://你的业务空间ID.cn-beijing.maas.aliyuncs.com/compatible-mode/v1"
```

按提示输入 API Key，输入不会回显。配置写入 `%LOCALAPPDATA%\ChipmunksLabelLab\cloud-config.json`；密钥另存为同目录下的 `bailian-key.dpapi`，使用当前 Windows 用户的 DPAPI 加密，不能直接复制给其他用户或手机使用。配置与密钥不进入 Git、APK 或测试报告。需要更换密钥时重新运行配置脚本。

开发者也可通过进程环境变量 `DASHSCOPE_API_KEY` 提供密钥；该变量优先于本机加密文件。不要把密钥填写到本目录的源码或命令行参数中。

## 运行

双击 **测试标签.cmd**，选择一张照片。选择完成会立即上传识别，窗口显示字段、完整耗时和报告位置。也可以在命令行指定图片：

```powershell
python .\cloud_label.py "C:\标签\样张.png"
python .\cloud_label.py "C:\标签\样张.png" --repeat 3
```

单条命令最多接收 10 张图片，每张最多重复 3 次。重复识别会产生独立调用；不必为了查看报告再次识别。

图片按 EXIF 修正方向，等比例缩小到长边不超过 1280 像素，不放大小图，透明区域填白，JPEG 质量为 90。源图片不覆盖、不改名。1280 只是初始试验参数，细小型号应对照原图判断，不能把压缩造成的漏字误归因于模型。

## 字段与验证

字段包括存货编码、规格型号、物料名称、版本号、封装、批次、数量、生产日期、日期码、追溯码和箱号。提取值使用字符串或 `null`，保留编码的大小写、符号和前导零。日期码与生产日期分开，例如 `2644` 只保留为日期码，不推断成年月日。没有明确用途的二维码下方文字不能默认当成追溯码。

本地校验 JSON 的字段集合、类型、长度、控制字符及重复键。模型输出不是实物标签的真实性证明：`0/O`、`1/I`、字段串位以及模型补写仍需要人工对照。当前试验结果不直接进入出入库、盘点、物料绑定或打印业务。

## 报告

报告写入本目录下 `output` 的独立时间目录（Git 已忽略）。内容包括图片文件名、SHA-256、处理后尺寸与字节数、字段结果、耗时、Token 用量和估算费用，不保存 API Key、Base64 图片、请求体或服务端原始响应。

- `preprocess_ms`：方向处理、缩放、JPEG 编码等准备耗时。
- `request_ms`：从发送请求到完整响应收到，包含连接、上传、云端排队与推理、返回；不能将其拆称为纯模型推理时间。
- `total_ms`：本次准备加请求的完整耗时，电脑端不包含拍照操作。
- 成功样本只报告中位数与最大值；少量样张不能代表仓库网络的长期表现或准确率。
- 估算费用按核对时标准价计算，不等于实际扣费；免费额度、优惠和计费规则以百炼账单为准。

请求不跟随重定向，仅允许官方北京地域 HTTPS 域名。单次连接/读取超时 30 秒；这是网络操作超时，不能视为从点击开始的严格 30 秒总时限。失败或响应不完整会明确报告，不能以空 JSON 冒充成功。

## 自动化检查

```powershell
python -m unittest discover -s tools/label-cloud-lab -p "test_*.py" -v
```

以上命令从仓库根目录执行，测试使用模拟响应，不上传图片或消耗模型额度。

参考：[图片输入](https://help.aliyun.com/zh/model-studio/vision)、[结构化输出](https://help.aliyun.com/zh/model-studio/qwen-structured-output)、[API Key 与地域](https://help.aliyun.com/zh/model-studio/get-api-key)、[计费](https://help.aliyun.com/zh/model-studio/model-pricing)。
