# Gull Point Harbor

An editable lighthouse, sailboat and pier made with Three.js 0.170.0. Geometry, per-face colors and materials are defined in [index.html](index.html). The sample uses no external models or textures. The ZIP contains this HTML file and [package.json](package.json).

## Try it in Vela

1. [Download the example ZIP](https://github.com/1916230169zm-arch/Vela/raw/main/examples/Gull-Point-Harbor.zip) or select this folder in [Vela](https://github.com/1916230169zm-arch/Vela/releases/latest). Allow network access to npm for the Three.js dependency if needed.
2. Choose **New project**, the Built-in pipeline and **1920 × 1080**, then click **Convert**.
3. Open **Show scene** and load `Gull Point Harbor.unity`. Select `Sailboat → Mainsail`. Set the local Y rotation to `-58` to turn the white sail. Restore it to `0` before comparing the views.

## Run the original

With Node.js and npm installed, run these commands from this folder. Vite resolves the bare `three` import. Open the local address printed in the terminal.

```sh
npm install --ignore-scripts
npx vite@6.4.1 --host 127.0.0.1
```

## Compare the harbor renders

The [Three.js original](../../images/harbor-three.png) and the [Unity import](../../images/harbor-unity.png) show the same view at 1920 × 1080. The Unity image was rendered before editing the sail, using Vela 0.7.3, Unity 2022.3.55f1c1 and the Built-in pipeline.

This scene renders on load and resize. It has no animation loop. The converter reported that it could not sample fixed-step animation frames and switched to real-time measurement. This example tests geometry, vertex colors and the object hierarchy. It does not test interactive JavaScript, custom shaders or animation fidelity.

Sample source is covered by the repository’s [MIT license](../../LICENSE). Three.js is installed separately.
