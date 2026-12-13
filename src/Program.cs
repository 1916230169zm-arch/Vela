using System;
using System.Reflection;
using System.IO;
using System.Text;
using System.Windows.Forms;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Principal;

[assembly: AssemblyTitle("Vela · Scene Converter")]
[assembly: AssemblyCompany("帆里朵")]
[assembly: AssemblyDescription("Three.js and HTML to native Unity scenes")]
[assembly: AssemblyProduct("Vela · 帆里朵")]

namespace ThreeToUnity
{
    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            if (args.Length >= 1 && (args[0] == "--convert" || args[0] == "--background-convert" || args[0]=="--new-project"))
            {
                bool create=args[0]=="--new-project";
                int start=create?6:3, extra=args.Length-start;
                if(extra<0||extra>3)return 2;
                UnityAutomation.KeepEditorScene=args[0]!="--convert";
                using (TextWriter writer = extra%2==1 ? (TextWriter)new StreamWriter(args[args.Length-1], false, new UTF8Encoding(true)) { AutoFlush = true } : Console.Out)
                {
                    string language=ReportLocale.ReadLanguage(ReportLocale.SettingsPath);
                    Action<string> log = s => { lock(writer) writer.WriteLine(DateTime.Now.ToString("HH:mm:ss") + "  " + ReportLocale.Message(language,s)); };
                    try {
                        var size=extra>=2?new OutputSize(int.Parse(args[start]),int.Parse(args[start+1])):new OutputSize(1920,1080);
                        ConversionResult result;
                        if(create){
                            var editor=File.Exists(args[4])?UnityProjects.FromFile(args[4]):Array.Find(UnityProjects.Detect(),i=>i.Version==args[4]);
                            if(editor==null)throw new FileNotFoundException("未安装指定的 Unity 版本 "+args[4]);
                            result=new SceneJob{Language=language,Source=args[1],Output=args[2],ProjectName=args[3],Editor=editor,Pipeline=args[5],Size=size,Create=true}.Run(log);
                        }else result=Exporter.Convert(args[1],args[2],log,size,language);
                        log("SCENE " + result.ScenePath); return 0;
                    }
                    catch (Exception e) {
                        log(e.Message);
                        lock(writer)writer.WriteLine(e.ToString());
                        return 1;
                    }
                }
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            // Explorer passes dropped file and folder paths as separate arguments.
            var app = new System.Windows.Application();
            return app.Run(new MainForm(args, ExplorerHasLowerPrivilege()).Window);
        }

        private static bool ExplorerHasLowerPrivilege()
        {
            // OLE drops from a normal Explorer cannot enter an elevated window under UIPI.
            // Compare read-only token elevation in this desktop session; keep the message filter intact.
            using (WindowsIdentity self = WindowsIdentity.GetCurrent())
            {
                int selfLevel, returned;
                if (!GetTokenInformation(self.Token, 20, out selfLevel, sizeof(int), out returned) || selfLevel == 0)
                    return false;
            }
            uint pid;
            IntPtr desktop = GetShellWindow();
            if (desktop == IntPtr.Zero || GetWindowThreadProcessId(desktop, out pid) == 0) return false;
            try
            {
                using (Process explorer = Process.GetProcessById((int)pid))
                {
                    IntPtr token;
                    if (!OpenProcessToken(explorer.Handle, 0x0008, out token)) return false;
                    try
                    {
                        int elevated, returned;
                        return GetTokenInformation(token, 20, out elevated, sizeof(int), out returned) && elevated == 0;
                    }
                    finally { CloseHandle(token); }
                }
            }
            catch (ArgumentException) { return false; }
            catch (InvalidOperationException) { return false; }
            catch (System.ComponentModel.Win32Exception) { return false; }
        }

        [DllImport("user32.dll")] private static extern IntPtr GetShellWindow();
        [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
        [DllImport("advapi32.dll", SetLastError = true)] private static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
        [DllImport("advapi32.dll", SetLastError = true)] private static extern bool GetTokenInformation(IntPtr token, int kind, out int value, int size, out int returned);
        [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    }
}
