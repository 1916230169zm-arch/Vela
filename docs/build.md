# Building Vela on Windows

[Home](../README.md) · [简体中文](build_CN.md) · [User guide](usage.md)

## Prerequisites

- Windows x64, PowerShell 7 (`pwsh`), `tar.exe` and `curl.exe`.
- .NET Framework 4.8 with the 64-bit framework C# compiler and WPF assemblies.
- Visual Studio or Build Tools with **Desktop development with C++**, the MSVC x64 compiler and a Windows SDK. The native Worker uses C11 atomics.
- Access to GitHub, its source archives and raw files, and the npm registry. The build downloads tools and source packages. Review the [build script](../src/build.ps1) before running it.

The Unity Editor and browser are needed for end-to-end scene capture and import. You can compile Vela without them.

## Compile

Run these commands from the repository root. Close any running copy of the output executable first. The build replaces an existing file at the selected output path.

```powershell
pwsh -NoProfile -File ./src/build.ps1 -OutputPath ./Vela.exe
if ($LASTEXITCODE -ne 0) { throw 'Vela build failed' }
(Get-Item -LiteralPath ./Vela.exe).VersionInfo.ProductVersion
Get-FileHash -LiteralPath ./Vela.exe -Algorithm SHA256
```

The script fetches dependencies including QuickJS-NG, Babel's parser, esbuild, glslang and the WOFF2 decoder. It builds the Windows x64 Worker from source, bundles capture modules and embeds the helper tools, templates and plug-in in the desktop application. The build checks the executable's version and required resources. Compare the displayed version with [version.txt](../src/version.txt).

Conversion can still require network access. Vela fetches and verifies the Three.js 0.170.0 fallback from npm the first time it needs it. See [third-party notices](../THIRD_PARTY_NOTICES.md) for component licenses.

## Where to make changes

| Area | Starting points under [src](../src/) |
| --- | --- |
| Startup, desktop UI and languages | `Program.cs`, `MainForm.cs`, `Studio.xaml`, `StudioLanguages.cs`, `ReportLocale.cs` |
| Entry selection, packages and capture | `WebProjectPackage.cs`, `WebPackageDependencies.cs`, `CaptureHost.cs`, `BrowserBridge.js`, `capture/` |
| Static analysis and fallback models | `SourceInput.cs`, `runner.mjs`, `converter.js`, `NativeModelPackage.cs` |
| Export and editor automation | `Exporter.cs`, `UnityProjects.cs`, `UnitySetup.cs`, `UnityAutomation.cs`, `AutoSceneBuilder.cs.txt` |
| Generated components and native plug-in | `capture-unity/`, `SceneBuilder.cs.txt`, `native-worker/worker.c` |

For generated C# or shader changes, edit the templates in the repository. Rebuild and import again to check the emitted files. Keep template placeholders intact and update both ends when changing data shared between capture and the editor.

## Verify a change

1. Run `./Vela.exe`. Check the language selector, source picker and editor detection.
2. [Convert a small trusted project](usage.md) to a fresh destination. Check that the scene opens, materials are assigned and the Console has no compilation errors. Compare the view and controls in Play mode with the web source.
3. Exercise the path you changed. For editor automation, try an existing project copy with the editor open and closed. For a Worker change, check both Play mode and a Windows x64 player build.
4. In a contribution, describe the input, expected result, observed result, editor version, pipeline and checks performed. Share only redistributable examples and remove private paths from logs.

If compilation fails, locate the first failing command. For a missing C++ compiler, check that the x64 toolset and SDK are installed. For download or checksum errors, check the upstream URL and the downloaded file before retrying. Keep integrity checks enabled.

### Regression checks

With Node.js 24 installed, run the tests from the repository root in PowerShell 7. Supply the actual path to a local Unity Editor for the two tests that read its files.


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

The [optional SDK helper](../scripts/build-with-sdk.ps1) can supply Windows SDK files if MSVC x64 is available. For capture diagnostics, setting VELA_REFERENCE_DIR to an existing absolute folder enables extra reference images. Leave it unset when capturing private material.

Unity Technologies and its affiliates neither sponsor Vela nor have any affiliation with it. Unity is their trademark or registered trademark in the United States and elsewhere. [Trademark guidelines](https://unity.com/legal/branding-trademarks)
