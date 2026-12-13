# Converting a project with Vela

[Home](../README.md) · [简体中文](usage_CN.md) · [Build guide](build.md)

## Prepare the source

Use a trusted project that you have permission to convert. Vela can execute page scripts and dependencies, and the Unity Editor compiles and runs generated scripts. Keep secrets and unrelated files out of the input folder. Make a backup or commit your destination project before importing.

| Input | How to choose it |
| --- | --- |
| Folder | Keep the entry file and assets together. Vela checks built sites under `dist`, `build` and `out` before the root index page. Rebuild stale output or pick the desired HTML file directly. |
| ZIP | Preserve relative paths. The archive limit is 100,000 entries, 1 GiB per extracted file and 4 GiB total extracted data. |
| HTML or HTM | Use a local page with its scripts, styles and assets. For a site with shared resources above the page directory, choose the project folder. |
| JavaScript or TypeScript | Choose the entry point that creates and renders the scene. JSX, TSX and module extensions are recognized. If the app needs a custom build step, supply the built site. |

### How Vela obtains scene data

1. **Page capture.** Vela prepares the page, starts a loopback server and opens it in headless Edge or Chrome with a temporary profile. It can detect multiple local pages, routes and scene switches. It records supported scene data and interactions, so states behind a login or an unobserved sequence can be missing.
2. **Model recovery.** If a folder or ZIP has usable models, Vela can try to reconstruct a scene from GLB, glTF, OBJ, FBX and other recognized files. Keep external buffers, textures and material files with the models. Vela may choose the placement and camera itself.
3. **Static analysis.** For source that cannot be captured, Vela can infer some geometry and transforms from code. With a renderer-free snippet, it may prefer authored meshes over model recovery. Complex runtime logic will need manual work.

Vela selects the approach automatically. Read the report to see which data it recovered. A scene file alone cannot tell you whether the app behaves like the original.

### Network and runtime

Vela looks for local packages and reads `package.json` and `package-lock.json` when resolving imports. It may contact `registry.npmjs.org` for missing dependencies. The Three.js 0.170.0 fallback is downloaded and verified on first use. A different Three.js version can change the result. The capture browser restricts external requests, so include local copies of required assets and prepare local data for server-driven views.

Generated scenes run without a browser. If Vela recognizes a supported compute Worker, it can retain the JavaScript as a text asset and run it in-process with QuickJS-NG. The Windows x64 plug-in provides no browser DOM. Review that dependency before porting to another platform.

## Choose the destination

Run `Vela.exe` as a normal user. Vela looks for installed editors on startup. If yours is missing, choose **Add Unity.exe…** in the upper-right editor menu and select the executable in the editor installation. Use a locally licensed Unity Editor 2022.2 or later. Confirm that it opens normally before relying on unattended conversion.

| Option | What Vela changes |
| --- | --- |
| **New project** | Choose Built-in, URP or HDRP, an unused project name and a parent folder outside the source and any existing project. Vela configures the pipeline, registers generated scenes for builds and sets the default Player resolution. |
| **Existing** | Select the root containing `Assets` and `ProjectSettings/ProjectVersion.txt`. Match its exact editor version. Vela keeps the pipeline and Player resolution. It adds multi-scene conversions to the build list so navigation can work. A single scene must be added manually if you want it in a build. |

The default reference size is 1920 × 1080. Enter whole numbers from 240 to 8192 per side, up to 33,554,432 pixels in total. The capture viewport affects responsive layouts.

Save edits and leave Play mode. Click **Convert**. If the project is open, Vela requests a refresh and keeps the current scene open. Otherwise it runs the matching editor in batch mode. Wait for completion before opening the project in another process.

## Review the output

Click **View report** and **Show scene**, or choose **Open in Unity** when offered. Each import gets a separate folder. The paths below are relative to the target project.

| Path | Contents |
| --- | --- |
| `Assets/ThreeImports/<id>/Generated/` | Scene files and generated assets. Static analysis uses `ConvertedScene.unity`. |
| `Assets/ThreeImports/<id>/` | Scripts, the localized conversion report and, depending on the conversion method, `Capture/` or `scene-data.json`. |
| `Assets/ThreeToUnityRuntime/Plugins/x86_64/` | Shared Worker DLL and license when required. |
| `Library/ThreeToUnity/<id>/editor.log` | Editor log for a batch import. |

Compare the same view at the chosen resolution. Check materials, shadows, custom shaders, fonts and framing. In Play mode, try the original controls, transitions, animation timing and audio. Test a build on the intended platform. Before sharing a project, inspect reports and `import-source.txt` for absolute paths and check the licenses of copied assets and code.

## Command line

Use PowerShell in the directory containing `Vela.exe`. Replace the example editor version with an installed version or the path to its `Unity.exe`. Each example is an independent conversion.

```powershell
$job = Start-Process ./Vela.exe -Wait -PassThru -ArgumentList '--new-project ./WebScene ./Projects Demo 2022.3.62f1 Built-in 1920 1080 ./new.log'
$job.ExitCode
```

```powershell
$job = Start-Process ./Vela.exe -Wait -PassThru -ArgumentList '--background-convert "./Web Scene.zip" ./Projects/Demo ./import.log'
$job.ExitCode
```

- `--new-project` takes source, parent folder, project name, editor and pipeline (`Built-in`, `URP` or `HDRP`).
- `--background-convert` and `--convert` take source and destination. Specify an existing project root explicitly. If Vela finds no project, these commands may create one. The background form keeps the current editor scene. The other form may open the result when the current scene is safe to replace.
- All three accept an optional width and height pair, followed by an optional log path. The log file is overwritten. Exit code `0` means success, `1` a conversion error and `2` an invalid argument count.

## Troubleshooting

| Symptom | Next step |
| --- | --- |
| Missing package or blank page | Check the selected entry, local assets, package versions and npm connectivity. Try a self-contained build of the site. |
| Waiting for the editor | Exit Play mode, dismiss editor dialogs and check the Console for compilation errors. For a closed project, check the batch log and editor license. |
| Import failed after project creation | Vela keeps the new project. Correct the issue and retry with **Existing**. If a generated script prevents compilation, close the editor, back up the project and move only that import folder out of `Assets`. |
| Worker plug-in conflict | Compare the installed DLL and license with the version used by your other imports. Test in a fresh project before changing shared files. |

Unity Technologies and its affiliates neither sponsor Vela nor have any affiliation with it. Unity is their trademark or registered trademark in the United States and elsewhere. [Trademark guidelines](https://unity.com/legal/branding-trademarks)
