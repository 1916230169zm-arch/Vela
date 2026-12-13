# Vela

English · [简体中文](README_CN.md) · [日本語](README_JA.md) · [Download for Windows x64](../../releases/latest) · [User guide](docs/usage.md) · [Build from source](docs/build.md)

Vela converts local Three.js projects into editable scenes for the Unity Editor. Open a generated `.unity` file, pick an object in the Hierarchy, and edit its mesh, material or transform. Vela can also reconstruct some camera controls, animations, interface elements and scene transitions.

![Vela conversion window in English](images/vela-en.png)

## First conversion

For Vela 0.7.3, use Windows x64 with .NET Framework 4.8, a licensed local installation of the Unity Editor 2022.2 or later, and Microsoft Edge or Google Chrome for scene capture.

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
