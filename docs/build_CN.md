# 在 Windows 上构建 Vela

[首页](../README_CN.md) · [English](build.md) · [使用指南](usage_CN.md)

## 准备环境

- Windows x64、PowerShell 7（`pwsh`）、`tar.exe` 和 `curl.exe`。
- .NET Framework 4.8，包含 64 位框架自带的 C# 编译器和 WPF 程序集。
- Visual Studio 或 Build Tools。安装**使用 C++ 的桌面开发**工作负载、MSVC x64 编译器和 Windows SDK。原生 Worker 用到了 C11 原子操作。
- 能访问 GitHub、GitHub 源码归档和原始文件，以及 npm 注册表。构建时会下载工具和源码包，运行前可先查看[构建脚本](../src/build.ps1)。

编译 Vela 本身无需安装 Unity 编辑器或浏览器。验证从网页采集到场景导入的完整流程时，两者都需要。

## 编译

先关闭正在运行的目标程序，再从仓库根目录执行以下命令。如果输出路径已有同名文件，构建会替换它。

```powershell
pwsh -NoProfile -File ./src/build.ps1 -OutputPath ./Vela.exe
if ($LASTEXITCODE -ne 0) { throw 'Vela 构建失败' }
(Get-Item -LiteralPath ./Vela.exe).VersionInfo.ProductVersion
Get-FileHash -LiteralPath ./Vela.exe -Algorithm SHA256
```

脚本会获取 QuickJS-NG、Babel 解析器、esbuild、glslang 和 WOFF2 解码器等依赖，从源码编译 Windows x64 Worker，打包采集模块，并把辅助工具、模板和插件嵌入桌面程序。构建时会检查可执行文件的版本和必需资源。可将输出的版本号与 [version.txt](../src/version.txt) 对照。

实际转换时仍可能联网。首次需要 Three.js 0.170.0 后备库时，Vela 会从 npm 下载并校验该包。组件的许可信息见[第三方声明](../THIRD_PARTY_NOTICES.md)。

## 源码结构

| 功能 | [src](../src/) 下的主要文件 |
| --- | --- |
| 启动、桌面界面和语言 | `Program.cs`、`MainForm.cs`、`Studio.xaml`、`StudioLanguages.cs`、`ReportLocale.cs` |
| 网页入口、依赖和采集 | `WebProjectPackage.cs`、`WebPackageDependencies.cs`、`CaptureHost.cs`、`BrowserBridge.js`、`capture/` |
| 静态分析和模型重建 | `SourceInput.cs`、`runner.mjs`、`converter.js`、`NativeModelPackage.cs` |
| 导出和编辑器自动化 | `Exporter.cs`、`UnityProjects.cs`、`UnitySetup.cs`、`UnityAutomation.cs`、`AutoSceneBuilder.cs.txt` |
| 场景组件和原生插件 | `capture-unity/`、`SceneBuilder.cs.txt`、`native-worker/worker.c` |

要调整生成的 C# 脚本或着色器，请修改仓库中的模板，保留模板占位符，再重新构建并导入以检查产物。如果修改了采集端和编辑器共用的数据格式，请同步更新两端的读写逻辑。

## 验证改动

1. 运行 `./Vela.exe`，检查语言切换、文件选择和编辑器检测。
2. 按[使用指南](usage_CN.md)将一个可信的小项目转换到新工程。确认场景能打开、材质已分配、Console 没有编译错误。进入 Play 模式，对照原网页检查画面和操作。
3. 针对改动补充验证。修改编辑器自动化时，使用已有工程的副本，分别在工程打开和关闭时导入。修改 Worker 时，检查 Play 模式和 Windows x64 独立构建。
4. 提交改动时，请说明输入、预期结果、实际结果、编辑器版本、渲染管线和完成的验证。只附上允许再分发的示例，并移除日志中的私人路径。

构建失败时，先定位第一条失败的命令。如果找不到 C++ 编译器，请检查 x64 工具集和 SDK 是否已安装。下载或校验失败时，请核对上游地址和下载文件，再重新构建。请保留完整性校验。

### 回归测试

安装 Node.js 24，在仓库根目录用 PowerShell 7 执行下列命令。将编辑器路径替换为本机路径，其中两项测试会读取编辑器文件。


~~~powershell
$editor = 'C:\Program Files\Unity\Hub\Editor\2022.3.55f1c1\Editor\Unity.exe'
node --test ./tests/*.mjs
if ($LASTEXITCODE) { throw 'Node tests failed' }
foreach ($test in Get-ChildItem -LiteralPath ./tests -Filter '*.ps1' -File) {
    $params = @()
    if ($test.Name -in 'input-keys.ps1','native-water.ps1') { $params = @('-EditorPath', $editor) }
    pwsh -NoProfile -File $test.FullName @params
    if ($LASTEXITCODE) { throw $test.Name }
}
~~~

本机已有 MSVC x64 时，可用 [SDK 辅助脚本](../scripts/build-with-sdk.ps1) 获取所需的 Windows SDK 文件。将 VELA_REFERENCE_DIR 指向已存在的绝对路径会额外保存参考截图。处理私有内容时请勿设置该变量。

Vela 未获 Unity Technologies 或其关联公司的赞助，与其无隶属关系。Unity 是 Unity Technologies 或其关联公司在美国及其他地区的商标或注册商标。详见 [Unity 商标使用指南](https://unity.com/legal/branding-trademarks)。
