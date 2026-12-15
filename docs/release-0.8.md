# Vela 0.8 release notes

[Home](../README.md) · [简体中文](release-0.8_CN.md) · [Build instructions](build.md) · [Usage](usage.md)

Vela 0.8.0 adds the following conversion features since [v0.7.4](https://github.com/1916230169zm-arch/Vela/releases/tag/v0.7.4).

## What changed

- **Motion and controls.** Capture distinguishes delayed starts, continuous rotation, repeats and one-shot clips. The importer handles more skeletal transitions, follow cameras, keyboard sequences, slopes, steps and wall sliding.
- **Interaction.** Camera probes recover more pan, zoom and reset behavior. Native UI controls can isolate modal input and suppress duplicate events in the same frame.
- **Materials and lighting.** Supported shader patterns include texture arrays, projected layers and terrain blends. The lighting path uses sampled roughness and metalness, with improvements to directional shadows, ambient occlusion, exposure and reflections.
- **Water and terrain.** Shallow refraction, wave groups, foam and receding wet edges use depth and wave signals when available. Terrain layers use height, slope, coverage and texture detail.
- **Performance.** Large instance sets can use spatial grouping and chunked GPU uploads. Animated matrices use a bounded decode window. Compatible paths reduce redundant shadow, reflection and post-processing work.
- **Build and testing.** The repository includes an [optional SDK helper](../scripts/build-with-sdk.ps1) for Windows systems with MSVC x64 and an expanded [regression suite](../tests/).

## Compatibility

New projects default to 1920 × 1080. Capture uses Edge or Chrome. The editable Unity scene runs without a browser. Some compute workers still use the Windows x64 QuickJS-NG plug-in. Convert trusted inputs only.

Review custom shaders, transparent foliage, indirect lighting, weather, water, collision and interactions in the target project. Recorded trajectories can stop at the last sample. Unobserved game logic and AI may require manual work. Performance varies by scene and hardware.

## What we checked

On Windows x64, we ran 253 Node test entries and six PowerShell checks. In Unity 2022.3.55f1c1 with the Built-in pipeline, the Aoba import had 220 objects and no missing scripts. We checked editable transforms and called the orbit controller in Play mode. Of 155 recorded motion channels, 44 repeat sampled segments and 9 hold their final pose. Some JavaScript callbacks could not be translated.

In a separate timing test, a Play mode probe advanced the animation by 9,600 steps over 160 simulated seconds. The maximum vertical position error was 0.006545 scene units and the maximum rotation error was 0.00488°. This measures animation timing. It does not measure frame rate. We did not repeat these checks in URP, HDRP or a standalone player.
