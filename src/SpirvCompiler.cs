using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace ThreeToUnity
{
    // SPIRV-Cross owns all parsed objects and returned strings until its context is destroyed.
    internal sealed class SpirvCompiler : IDisposable
    {
        private const int HlslBackend = 2;
        private const int TakeOwnership = 1;
        private const uint HlslShaderModel = 0x04000000 | 13;
        private const uint SearchDllLoadDir = 0x100;
        private const uint SearchSystem32 = 0x800;

        private sealed class LibraryHandle : SafeHandleZeroOrMinusOneIsInvalid
        {
            public LibraryHandle() : base(true) { }
            protected override bool ReleaseHandle() { return FreeLibrary(handle); }
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern LibraryHandle LoadLibraryEx(string name, IntPtr file, uint flags);
        [DllImport("kernel32.dll", ExactSpelling = true, CharSet = CharSet.Ansi)]
        private static extern IntPtr GetProcAddress(LibraryHandle library, string name);
        [DllImport("kernel32.dll")]
        private static extern bool FreeLibrary(IntPtr library);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int CreateContext(out IntPtr context);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate void DestroyContext(IntPtr context);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate IntPtr LastError(IntPtr context);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int Parse(IntPtr context, [In] byte[] code, UIntPtr wordCount, out IntPtr ir);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int CreateCompiler(IntPtr context, int backend, IntPtr ir, int capture, out IntPtr compiler);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int CreateOptions(IntPtr compiler, out IntPtr options);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int SetOption(IntPtr options, uint option, uint value);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int InstallOptions(IntPtr compiler, IntPtr options);
        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int CompileSource(IntPtr compiler, out IntPtr source);

        private readonly LibraryHandle library;
        private readonly CreateContext createContext;
        private readonly DestroyContext destroyContext;
        private readonly LastError lastError;
        private readonly Parse parse;
        private readonly CreateCompiler createCompiler;
        private readonly CreateOptions createOptions;
        private readonly SetOption setOption;
        private readonly InstallOptions installOptions;
        private readonly CompileSource compileSource;

        internal SpirvCompiler(string libraryPath)
        {
            if (String.IsNullOrWhiteSpace(libraryPath) || !Path.IsPathRooted(libraryPath))
                throw new ArgumentException("需要 Unity 着色器编译库的完整路径。", "libraryPath");
            libraryPath = Path.GetFullPath(libraryPath);
            library = LoadLibraryEx(libraryPath, IntPtr.Zero, SearchDllLoadDir | SearchSystem32);
            if (library.IsInvalid)
            {
                var error = new Win32Exception(Marshal.GetLastWin32Error());
                library.Dispose();
                throw new DllNotFoundException("加载 Unity 着色器编译库失败 " + libraryPath + "，" + error.Message, error);
            }
            try
            {
                createContext = Bind<CreateContext>("spvc_context_create");
                destroyContext = Bind<DestroyContext>("spvc_context_destroy");
                lastError = Bind<LastError>("spvc_context_get_last_error_string");
                parse = Bind<Parse>("spvc_context_parse_spirv");
                createCompiler = Bind<CreateCompiler>("spvc_context_create_compiler");
                createOptions = Bind<CreateOptions>("spvc_compiler_create_compiler_options");
                setOption = Bind<SetOption>("spvc_compiler_options_set_uint");
                installOptions = Bind<InstallOptions>("spvc_compiler_install_compiler_options");
                compileSource = Bind<CompileSource>("spvc_compiler_compile");
            }
            catch
            {
                library.Dispose();
                throw;
            }
        }

        private T Bind<T>(string name) where T : class
        {
            var address = GetProcAddress(library, name);
            if (address == IntPtr.Zero) throw new EntryPointNotFoundException("Unity 着色器编译库缺少 " + name);
            return (T)(object)Marshal.GetDelegateForFunctionPointer(address, typeof(T));
        }

        private static void Validate(byte[] code)
        {
            if (code == null) throw new ArgumentNullException("code");
            if (code.Length <= 20 || (code.Length & 3) != 0)
                throw new InvalidDataException("SPIR-V 二进制长度无效。");
            uint version = BitConverter.ToUInt32(code, 4);
            uint bound = BitConverter.ToUInt32(code, 12);
            if (BitConverter.ToUInt32(code, 0) != 0x07230203 || (version & 0xffff00ff) != 0x00010000 ||
                bound == 0 || bound > 0x3fffff || BitConverter.ToUInt32(code, 16) != 0)
                throw new InvalidDataException("SPIR-V 头部或 ID 范围无效。");
            for (int offset = 20; offset < code.Length;)
            {
                int size = BitConverter.ToUInt16(code, offset + 2) * 4;
                if (size == 0 || size > code.Length - offset)
                    throw new InvalidDataException("SPIR-V 指令长度无效，字节偏移 " + offset);
                offset += size;
            }
        }

        private static string ReadUtf8(IntPtr text)
        {
            if (text == IntPtr.Zero) return String.Empty;
            int length = 0;
            while (Marshal.ReadByte(text, length) != 0) length++;
            var bytes = new byte[length];
            Marshal.Copy(text, bytes, 0, length);
            return Encoding.UTF8.GetString(bytes);
        }

        private void Check(int result, IntPtr context, string action)
        {
            if (result == 0) return;
            var detail = context == IntPtr.Zero ? "" : ReadUtf8(lastError(context));
            throw new InvalidOperationException("SPIRV-Cross " + action + "失败 (" + result + ") " + detail);
        }

        internal string Compile(byte[] code)
        {
            lock (library)
            {
                if (library.IsClosed) throw new ObjectDisposedException("SpirvCompiler");
                Validate(code);
                IntPtr context, ir, compiler, options, source;
                Check(createContext(out context), IntPtr.Zero, "创建上下文");
                try
                {
                    Check(parse(context, code, (UIntPtr)(uint)(code.Length / 4), out ir), context, "解析 SPIR-V");
                    Check(createCompiler(context, HlslBackend, ir, TakeOwnership, out compiler), context, "创建 HLSL 编译器");
                    Check(createOptions(compiler, out options), context, "创建编译选项");
                    Check(setOption(options, HlslShaderModel, 50), context, "选择 Shader Model 5.0");
                    Check(installOptions(compiler, options), context, "应用编译选项");
                    Check(compileSource(compiler, out source), context, "生成 HLSL");
                    string hlsl = ReadUtf8(source);
                    if (String.IsNullOrWhiteSpace(hlsl)) throw new InvalidDataException("SPIRV-Cross 返回空白着色器。");
                    return hlsl;
                }
                finally { destroyContext(context); }
            }
        }

        public void Dispose()
        {
            lock (library) library.Dispose();
        }
    }
}
