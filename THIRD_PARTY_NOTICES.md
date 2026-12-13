# Third-party notices

Vela's [MIT license](LICENSE) covers its original code. The components below retain their own copyrights and terms. The Windows release includes these notices for offline use.

## JavaScript tools

| Component | Use | Notices |
| --- | --- | --- |
| [QuickJS-NG 0.18.0](https://github.com/quickjs-ng/quickjs/tree/v0.18.0) | The Windows x64 interpreter and the native Worker share the engine and its Unicode tables. | [Engine and Unicode License v3](src/native-worker/LICENSE.txt) · [Interpreter and mimalloc](licenses/QuickJS-CLI.txt) |
| [Windows build of QuickJS-NG](https://github.com/quickjs-ng/quickjs/blob/v0.18.0/.github/workflows/release.yml) | The upstream build uses MSYS2 UCRT64, GCC and a static build of [mimalloc](https://github.com/microsoft/mimalloc). | [MinGW-w64, gdtoa and winpthreads](licenses/MinGW-w64.txt) · [GCC Runtime Library Exception and GPLv3](licenses/GCC-runtime.txt) |
| [@babel/parser 7.28.5](https://github.com/babel/babel/tree/v7.28.5/packages/babel-parser) | JavaScript parsing | [Parser and Babel licenses](licenses/Babel-parser.txt) |
| [esbuild 0.25.12](https://github.com/evanw/esbuild/tree/v0.25.12) | JavaScript bundling with the Windows x64 binary built with [Go 1.23.12](https://github.com/golang/go/tree/go1.23.12) | [esbuild](licenses/esbuild.txt) · [Go, Go modules and runtime code](licenses/Go.txt) |

The native Worker uses a separate MSVC build of QuickJS-NG. Keep the [Worker notices](src/native-worker/LICENSE.txt) with any distributed copy of the plug-in, including copies in exported projects and player builds.

## Shaders, fonts and WebAssembly

| Component | Use | Notices |
| --- | --- | --- |
| [@webgpu/glslang 0.0.15](https://www.npmjs.com/package/@webgpu/glslang/v/0.0.15) | GLSL to SPIR-V compilation with the [Web build of glslang](https://github.com/kainino0x/glslang/tree/851f3daad0efb7e69a6bec4fd07fe60067104a4a) | [glslang, NVIDIA, Khronos headers and Bison exception](licenses/glslang.txt) · [Apache 2.0 for SPIR-V utilities](licenses/Apache-2.0.txt) |
| [wawoff2 2.0.1](https://github.com/fontello/wawoff2/tree/2.0.1) | Decompression with [WOFF2](https://github.com/google/woff2/tree/a0d0ed7da27b708c0a4e96ad7a998bddc933c06e) and [Brotli](https://github.com/google/brotli). Vela adapts the JavaScript bindings to avoid runtime code generation. | [wawoff2, WOFF2 and Brotli](licenses/WOFF2.txt) |
| Emscripten | The upstream build recipes specify [1.39.4 for glslang](https://github.com/kainino0x/-webgpu-glslang/blob/master/docker-compose.yml) and [2.0.34 for wawoff2](https://github.com/fontello/wawoff2/blob/2.0.1/src/Dockerfile). | [Emscripten, Node.js portions, musl and dlmalloc](licenses/Emscripten.txt) · [LLVM runtime libraries](licenses/LLVM.txt) |
| Native Interface Sans Regular | Renamed static weight 400 instance of [Noto Sans SC 2.04](https://github.com/google/fonts/tree/main/ofl/notosanssc) | [Font attribution and SIL Open Font License 1.1](src/capture-unity/UI/NativeInterfaceSans-LICENSE.txt.txt) |

Keep the font notice with copies of the font. When redistributing a built game, include the applicable notices in materials delivered to players.

## Separately obtained components

Vela downloads [Three.js r170](https://github.com/mrdoob/three.js/tree/r170) when needed and verifies the package before use. Its [MIT license](https://github.com/mrdoob/three.js/blob/r170/LICENSE) and any additional notices for individual add-ons apply to those files.

Unity is installed separately. Check the terms of any assets, scripts, fonts and external packages you include in an exported project before redistribution.
