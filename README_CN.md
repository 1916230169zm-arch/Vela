# Vela 帆里朵 · Three.js 转 Unity

[English](README.md) · 简体中文 · [日本語](README_JA.md)

**Vela 0.8** 改进了动画循环、角色移动、材质转换、光照和 GPU 实例绘制。[查看自 v0.7.4 以来的更新](docs/release-0.8_CN.md)。

把 Three.js 项目拖进 Vela，在 Unity 里打开生成的 `.unity` 场景，即可单独编辑网格、材质和相机。**场景运行时无需浏览器。**

[**下载 Windows x64 版**](../../releases/latest)　·　[**早期演示（26 秒）**](../../raw/main/images/aoba-demo.mp4)

| 《青葉》Three.js 原版 | Unity · Vela 0.8 |
| :---: | :---: |
| [![Three.js 原版的青葉街角](images/aoba-three.png)](images/aoba-three.png) | [![Vela 0.8 转换后在 Unity 播放模式下的青葉街角](images/aoba-unity-08.png)](images/aoba-unity-08.png) |

**《青葉》同视角对比**。点击图片可查看 1920 × 1080 原图。右图来自本次在 Unity 2022.3.55f1c1 内置管线中新建的工程，共导入 124 个网格、126 个材质。在播放模式下通过相机控制器验证了旋转、缩放、平移和复位。部分材质仍使用烘焙贴图，采样动画可能停顿或跳帧。

[26 秒视频](../../raw/main/images/aoba-demo.mp4)来自早期预览版，已调整播放节奏。

<details>
<summary>查看软件界面和支持的项目类型</summary>

![Vela 简体中文转换界面](images/vela-zh.png)

可选 Built-in、URP 或 HDRP 新建工程，也可导入已有工程。支持还原部分相机操作、动画、界面及场景跳转。自定义着色器和复杂 JavaScript 逻辑可能需要手动调整。[使用指南](docs/usage_CN.md) · [从源码构建](docs/build_CN.md)

</details>

## 第一次转换

Vela 0.8 适用于 Windows x64，需要 .NET Framework 4.8，以及本机已安装并激活的 Unity 编辑器 2022.2 或更高版本。采集运行中的网页还需要 Microsoft Edge 或 Google Chrome。

**只转换来源可信的项目和依赖。** Vela 会在采集时运行网页代码，并向目标工程写入脚本。导入已有工程前，请先保存当前工作并备份工程。

1. 运行 `Vela.exe`，拖入项目文件夹、ZIP、HTML 页面或 JavaScript、TypeScript 入口文件。请保留源码引用的资源和目录结构。
2. 选择**新建工程**，指定编辑器版本、渲染管线、工程名称和存放位置。选择**已有工程**时，请指定工程根目录，并确保本机安装了完全匹配的编辑器版本。
3. 确认分辨率后点击**开始转换**。如果目标工程已打开，Vela 会使用当前编辑器完成导入。否则，它会在后台以批处理模式启动对应版本的编辑器。
4. 点击**查看报告**，再点击**定位场景**。打开 `Assets/ThreeImports/<id>/Generated/` 下的场景，进入 Play 模式，与原网页对照。

## 切换语言

首次启动默认使用**英文**。点击右上角的地球图标，选择语言并保存。软件会记住选择，界面和新生成的报告使用所选语言。工程名称、源项目内容和第三方原始报错保留原文。

支持英语、简体中文、繁体中文、日语、韩语、法语、德语、西班牙语、巴西葡萄牙语、意大利语、俄语、荷兰语、波兰语、土耳其语、乌克兰语、印尼语和越南语。

[查看语言选择界面](images/languages.png)

## 转换效果和限制

- **转换时**，Vela 可能会从 npm 下载缺失的依赖。首次需要 Three.js 0.170.0 后备库时，Vela 会联网下载并校验该包。采集时可能无法访问远程服务，请尽量提供本地贴图、字体、模型和音频。
- **播放时**，生成的场景无需浏览器。部分计算型 Worker 保留 JavaScript 源码，通过 Windows x64 的 QuickJS-NG 原生插件运行。计划发布到其他平台时，请先查看报告中的插件说明。
- **发布前**，请核对着色器、界面布局、输入响应和场景切换。Vela 只能还原可识别的行为。如果转换改用模型或静态源码重建，可能只保留了几何体，原始布局和交互需要手动补齐。

[使用指南](docs/usage_CN.md) 详细说明了入口选择、命令行用法、目标工程变更和常见问题。

## 构建与贡献

安装 Visual Studio C++ x64 生成工具和 Windows SDK 后，在仓库根目录运行以下命令。

```powershell
pwsh -NoProfile -File ./src/build.ps1 -OutputPath ./Vela.exe
```

[构建指南](docs/build_CN.md) 介绍了依赖、源码结构和验证方法。反馈问题时，请附上编辑器版本、渲染管线和可公开的最小示例，先从日志和示例中移除个人路径和私有资源。

## 许可与商标

Vela 采用 [MIT 许可证](LICENSE)。依赖项的许可信息见[第三方声明](THIRD_PARTY_NOTICES.md)，也可从语言菜单打开**许可协议**离线查看。源项目的代码、素材和其他依赖仍适用各自的许可条款，请确认拥有转换和再分发所需的权利。

Vela 未获 Unity Technologies 或其关联公司的赞助，与其无隶属关系。Unity 是 Unity Technologies 或其关联公司在美国及其他地区的商标或注册商标。详见 [Unity 商标使用指南](https://unity.com/legal/branding-trademarks)。
