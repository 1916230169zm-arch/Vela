# Vela — Three.js to Unity Converter

English · [简体中文](README_CN.md) · [日本語](README_JA.md)

Drop a Three.js project into Vela and open the resulting `.unity` file. Edit individual meshes, materials and cameras in the Unity Editor. **The scene runs without a browser.**

[**Download for Windows x64**](../../releases/latest)　·　[**Watch the 26-second demo**](../../raw/main/images/aoba-demo.mp4)　·　[**Try a sample ZIP**](../../raw/main/examples/Gull-Point-Harbor.zip)

[![Aoba at the same camera angle in Three.js on the left and the native Unity scene on the right.](images/aoba-comparison.png)](../../raw/main/images/aoba-demo.mp4)

**Aoba, from HTML to Unity.** The preview build imported 124 meshes and 126 materials and generated 24 Unity shaders. Compare the [Three.js render](images/aoba-three.png) with the [Unity render](images/aoba-unity.png) at 1920 × 1080. The video follows the same camera path in both scenes. Conversion and camera movement are shown at an edited pace.

This preview uses Unity 2022.3.55f1c1 and the Built-in pipeline. The café is darker in Unity, some lighting is baked into vertex colors, and sampled animations may pause or jump. The preview shows the changes included in Vela 0.7.4. The [downloadable example](examples/harbor) is a separate, smaller scene with source code.

<details>
<summary>See the Windows app and what it can import</summary>

![Vela conversion window in English](images/vela-en.png)

Start a new Built-in, URP or HDRP project, or import into an existing project. Vela can reconstruct some camera controls, animations, interfaces and scene transitions. Complex shaders and custom JavaScript may need manual changes. [User guide](docs/usage.md) · [Build from source](docs/build.md)

</details>

## First conversion

For Vela 0.7.4, use Windows x64 with .NET Framework 4.8, a licensed local installation of the Unity Editor 2022.2 or later, and Microsoft Edge or Google Chrome for scene capture.

**Only convert projects and dependencies you trust.** Vela runs web code during capture and adds scripts to the destination project. Save your work and back up an existing project first.

1. Run `Vela.exe` and drop in a project folder, ZIP, HTML page or JavaScript/TypeScript entry file. Keep referenced assets with the source.
2. Select **New project**, choose an installed editor and a render pipeline, then set the name and parent folder. For **Existing**, select the project root and install its exact editor version.
3. Check the resolution and click **Convert**. Vela uses the open editor for the target project or starts the matching editor in batch mode.
4. Click **View report**, then **Show scene**. Open the scene under `Assets/ThreeImports/<id>/Generated/` and compare it with the original in Play mode.

## Languages

Vela starts in **English**. Open the globe menu in the upper right, select a language and click **Save**. The choice is saved for this computer and applies to the interface and future reports. Project names, source content and third-party diagnostics keep their original text.

English · 简体中文 · 繁體中文 · 日本語 · 한국어 · Français · Deutsch · Español · Português (Brasil) · Italiano · Русский · Nederlands · Polski · Türkçe · Українська · Bahasa Indonesia · Tiếng Việt

[View the language menu](images/languages.png)

## What to expect

- **During conversion**, Vela can fetch missing dependencies from npm. The first time it needs the Three.js 0.170.0 fallback, it downloads and verifies the package. Include local textures, fonts, models and audio. Remote services may be unavailable to the capture browser.
- **During playback**, generated scenes run without a browser. Some compute Workers retain JavaScript and run inside a Windows x64 QuickJS-NG plug-in. Check the report before targeting another platform.
- **Before shipping**, check shaders, layout, input and transitions. Vela reconstructs supported patterns. A model or static-source fallback may preserve geometry while losing the original layout or behavior. Plan to port custom application logic by hand.

The [user guide](docs/usage.md) covers input selection, command-line conversion, project changes and troubleshooting.

## Build and contribute

From the repository root, run the following in PowerShell with Visual Studio C++ x64 tools and the Windows SDK installed.

```powershell
pwsh -NoProfile -File ./src/build.ps1 -OutputPath ./Vela.exe
```

Read the [build guide](docs/build.md) for dependencies, source layout and ways to verify a change. For a bug report, include the editor version, render pipeline and a small example you can share. Remove personal paths and private assets from logs and examples.

## License and attribution

Vela is available under the [MIT License](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for dependencies. You can also open the language menu and select **Licenses** to read them offline. Your source code, assets and other dependencies retain their own licenses. Confirm you have permission to convert and redistribute them.

Unity Technologies and its affiliates neither sponsor Vela nor have any affiliation with it. The Unity trademark belongs to Unity Technologies or its affiliates and may be registered in the U.S. and other countries. See the [Unity trademark guidelines](https://unity.com/legal/branding-trademarks).
