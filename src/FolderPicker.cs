using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;

namespace ThreeToUnity
{
    // Use the same Explorer shell dialog as OpenFileDialog in folder-picking mode.
    internal static class FolderPicker
    {
        const int Cancelled = unchecked((int)0x800704C7);
        const uint FileSystemPath = 0x80058000; // SIGDN_FILESYSPATH
        const uint NoChangeDir = 0x8, PickFolders = 0x20, ForceFileSystem = 0x40,
                   AllowMultiSelect = 0x200, PathMustExist = 0x800;

        internal static string Pick(Window owner, string title, string initialPath, string confirmText)
        {
            if (owner == null) throw new ArgumentNullException("owner");
            owner.Dispatcher.VerifyAccess();
            var handle = new WindowInteropHelper(owner).EnsureHandle();
            var dialog = (IFileOpenDialog)new FileOpenDialog();
            IShellItem selected = null;
            try
            {
                Configure(dialog, title, initialPath, confirmText);
                int result = dialog.Show(handle);
                if (result == Cancelled) return null;
                Marshal.ThrowExceptionForHR(result);
                dialog.GetResult(out selected);
                string path = ReadPath(selected);
                if (!Directory.Exists(path)) throw new DirectoryNotFoundException(path);
                return path;
            }
            finally
            {
                if (selected != null) Marshal.ReleaseComObject(selected);
                Marshal.ReleaseComObject(dialog);
            }
        }

        static void Configure(IFileOpenDialog dialog, string title, string initialPath, string confirmText)
        {
            uint options;
            dialog.GetOptions(out options);
            dialog.SetOptions((options & ~AllowMultiSelect) | PickFolders | ForceFileSystem | PathMustExist | NoChangeDir);
            if (!String.IsNullOrWhiteSpace(title)) dialog.SetTitle(title);
            if (!String.IsNullOrWhiteSpace(confirmText)) dialog.SetOkButtonLabel(confirmText);

            // The user may have pasted a source file or only started typing the
            // output path. A bad initial hint must not block opening the dialog.
            var path = InitialDirectory(initialPath);
            if (path == null) return;
            Guid iid = typeof(IShellItem).GUID;
            IShellItem folder = null;
            try
            {
                if (SHCreateItemFromParsingName(path, IntPtr.Zero, ref iid, out folder) == 0 && folder != null)
                    dialog.SetFolder(folder);
            }
            finally { if (folder != null) Marshal.ReleaseComObject(folder); }
        }

        static string InitialDirectory(string hint)
        {
            if (String.IsNullOrWhiteSpace(hint) || hint.IndexOf('\0') >= 0) return null;
            try
            {
                string path = Environment.ExpandEnvironmentVariables(hint.Trim().Trim('"').Trim());
                if (path.Length == 0 || path.IndexOfAny(Path.GetInvalidPathChars()) >= 0) return null;
                for (var folder = new DirectoryInfo(path); folder != null; folder = folder.Parent)
                    if (folder.Exists) return folder.FullName;
            }
            catch (ArgumentException) { }
            catch (NotSupportedException) { }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            return null;
        }

        static string ReadPath(IShellItem folder)
        {
            IntPtr name = IntPtr.Zero;
            try
            {
                folder.GetDisplayName(FileSystemPath, out name);
                return Marshal.PtrToStringUni(name);
            }
            finally { Marshal.FreeCoTaskMem(name); }
        }

        [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        static extern int SHCreateItemFromParsingName(string path, IntPtr bindContext, ref Guid iid,
            [MarshalAs(UnmanagedType.Interface)] out IShellItem result);

        [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")]
        class FileOpenDialog { }

        // Declare the leading vtable slots in native order through GetResult.
        [ComImport, Guid("D57C7288-D4AD-4768-BE02-9D969532D960"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IFileOpenDialog
        {
            [PreserveSig] int Show(IntPtr owner);
            void SetFileTypes(uint count, IntPtr filters);
            void SetFileTypeIndex(uint index);
            void GetFileTypeIndex(out uint index);
            void Advise(IntPtr events, out uint cookie);
            void Unadvise(uint cookie);
            void SetOptions(uint options);
            void GetOptions(out uint options);
            void SetDefaultFolder(IShellItem folder);
            [PreserveSig] int SetFolder(IShellItem folder);
            void GetFolder(out IShellItem folder);
            void GetCurrentSelection(out IShellItem item);
            void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
            void GetFileName(out IntPtr name);
            void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
            void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
            void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
            void GetResult(out IShellItem item);
        }

        [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IShellItem
        {
            void BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out IntPtr result);
            void GetParent(out IShellItem parent);
            void GetDisplayName(uint type, out IntPtr name);
        }
    }
}
