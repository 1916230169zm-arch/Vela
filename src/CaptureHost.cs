using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Management;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace ThreeToUnity
{
    // Loopback-only file server. A plain TCP listener also works for standard users
    // without registering a Windows HTTP.sys URL reservation.
    internal sealed class CaptureHost : IDisposable
    {
        private readonly string root, page, dataDir, token, host, trueModule, scenePlan,entrySuffix;
        private readonly Action<string> log;
        private readonly Lazy<string> vendorRoot;
        private readonly TcpListener listener;
        private readonly ManualResetEventSlim finished = new ManualResetEventSlim(false);
        private readonly HashSet<TcpClient> clients = new HashSet<TcpClient>();
        // Immutable response bytes, private to this capture attempt. A script
        // lookup never opens a file or resolves a path supplied by the page.
        private readonly Dictionary<string,byte[]> servedScripts=new Dictionary<string,byte[]>(StringComparer.Ordinal);
        private int servedScriptBytes;
        private string failure;
        private bool moduleTransferFailed;
        private string rejectedModule;
        private string interruptedModule;
        private long uploaded;
        private long lastActivity;
        private int pageRequested, bridgeReady;
        private string lastStage = "等待浏览器访问网页";
        private volatile bool stopped;
        private volatile CaptureViewport sourceViewport;
        private readonly object frameLock=new object();
        private readonly HashSet<string> frameNames=new HashSet<string>();
        private readonly string referenceRoot=Environment.GetEnvironmentVariable("VELA_REFERENCE_DIR");
        private string frameDirectory;
        private bool ReferencesEnabled { get { return !String.IsNullOrWhiteSpace(referenceRoot) &&
            Directory.Exists(referenceRoot) && Path.IsPathRooted(referenceRoot); } }
        private static readonly Encoding Utf8 = new UTF8Encoding(false);
        private const string Route = "/__three_unity__/";

        private readonly OutputSize size;
        public CaptureHost(string root, string page, string dataDir, string working, Action<string> log, OutputSize size, string scenePlan=null,string entrySuffix="")
        {
            this.size = size;
            this.root = Path.GetFullPath(root);
            this.page = Path.GetFullPath(page);
            this.dataDir = dataDir;
            this.log = log;
            this.scenePlan = scenePlan ?? "{}";
            this.entrySuffix=entrySuffix;
            string localThree = Path.Combine(root, "node_modules", "three");
            vendorRoot = new Lazy<string>(() => File.Exists(Path.Combine(localThree, "build", "three.module.js"))
                ? localThree : WebPackageDependencies.PrepareThree(working,log));
            trueModule = Route + "three/build/three.module.js";
        }

        // A retry has its own listening port, upload token and staging directory.
        // Stragglers from an earlier renderer cannot finish or append to this attempt.
        private CaptureHost(CaptureHost owner, string scratch)
        {
            root = owner.root; page = owner.page; log = owner.log; size = owner.size;
            vendorRoot = owner.vendorRoot; trueModule = owner.trueModule;
            scenePlan = owner.scenePlan;
            entrySuffix=owner.entrySuffix;
            dataDir = scratch;
            token = Guid.NewGuid().ToString("N");
            listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start();
            host = "127.0.0.1:" + ((IPEndPoint)listener.LocalEndpoint).Port;
            Directory.CreateDirectory(dataDir);
        }

        public string Run(string working)
        {
            var browsers = FindBrowsers().ToList();
            if (browsers.Count == 0) throw new FileNotFoundException("运行时场景转换需要本机安装 Microsoft Edge 或 Google Chrome。");
            var errors = new List<string>();
            int attempts = Math.Max(2, browsers.Count);
            for (int i = 0; i < attempts; i++)
            {
                string browser = browsers[i % browsers.Count];
                string name = Path.GetFileNameWithoutExtension(browser);
                string profile = NewDirectory(Path.GetTempPath(), "t2u-browser-");
                string scratch = null;
                try {
                    scratch = NewDirectory(working, "capture-");
                    using (var attempt = new CaptureHost(this, scratch)) {
                        log(String.Format("正在启动本机场景采集浏览器 {0}（第 {1}/{2} 次）…", name, i + 1, attempts));
                        try { attempt.RunAttempt(browser, profile, i != 0); }
                        catch (BrowserFailure e) {
                            errors.Add(name + "：" + e.Message);
                            log("浏览器采集未完成。" + e.Message);
                            continue;
                        }
                    }
                    Directory.CreateDirectory(Path.GetDirectoryName(dataDir));
                    Directory.Move(scratch, dataDir);
                    var stats = new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(
                        File.ReadAllText(Path.Combine(dataDir,"stats.json"),Utf8));
                    object title;
                    return stats.TryGetValue("title",out title) && !String.IsNullOrWhiteSpace(title as string) ?
                        (string)title : Path.GetFileName(root);
                } finally {
                    RemoveOwned(profile, Path.GetTempPath(), "t2u-browser-");
                    if (scratch != null) RemoveOwned(scratch, working, "capture-");
                }
            }
            throw new IOException("浏览器采集失败。" + Environment.NewLine + String.Join(Environment.NewLine, errors));
        }

        private sealed class BrowserFailure : IOException
        {
            public BrowserFailure(string message) : base(message) { }
        }

        private void RunAttempt(string browser, string profile, bool software)
        {
            string entry = "/" + String.Join("/", page.Substring(root.TrimEnd('\\').Length + 1).Split('\\').Select(Uri.EscapeDataString));
            string url = "http://" + host + entry + entrySuffix;
            var language=CultureInfo.CurrentUICulture;
            string locale=String.IsNullOrWhiteSpace(language.Name)?"en-US":language.Name;
            string defaultProfile=Path.Combine(profile,"Default");
            Directory.CreateDirectory(defaultProfile);
            File.WriteAllText(Path.Combine(defaultProfile,"Preferences"),new JavaScriptSerializer().Serialize(new {
                intl = new { accept_languages=locale+","+language.TwoLetterISOLanguageName }
            }),Utf8);
            string args = "--headless=new --no-first-run --no-default-browser-check --disable-extensions --disable-sync " +
                "--disable-component-update --disable-background-networking --disable-background-mode --disable-renderer-backgrounding " +
                "--disable-background-timer-throttling --mute-audio --autoplay-policy=no-user-gesture-required --enable-webgl --enable-unsafe-swiftshader " +
                (software ? "--use-angle=swiftshader " : "") +
                "--enable-logging --log-file=\"" + Path.Combine(profile, "capture.log") + "\" " +
                "--js-flags=\"--max-old-space-size=4096\" --host-resolver-rules=\"MAP * ~NOTFOUND, EXCLUDE 127.0.0.1\" " +
                "--proxy-server=http://127.0.0.1:9 --proxy-bypass-list=127.0.0.1 --window-size="+size.Width+","+size.Height+" " +
                "--force-device-scale-factor=1 --remote-debugging-address=127.0.0.1 --remote-debugging-port=0 " +
                "--lang="+locale+" --user-data-dir=\"" + profile + "\" about:blank";
            var accept = Task.Factory.StartNew(Accept, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
            Process process = null;
            CaptureViewport viewport = null;
            var timer = Stopwatch.StartNew();
            var stderr = new Queue<string>();
            try {
                process = new Process();
                process.StartInfo = new ProcessStartInfo(browser, args) {
                    UseShellExecute = false, CreateNoWindow = true, WindowStyle = ProcessWindowStyle.Hidden,
                    WorkingDirectory = profile, RedirectStandardError = true
                };
                process.ErrorDataReceived += (s, e) => {
                    if (!String.IsNullOrWhiteSpace(e.Data)) lock (stderr) {
                        if (stderr.Count == 6) stderr.Dequeue();
                        stderr.Enqueue(Short(e.Data, 400));
                    }
                };
                try {
                    if (!process.Start()) throw new IOException("未取得浏览器进程。");
                    process.BeginErrorReadLine();
                } catch (Exception e) {
                    throw new BrowserFailure("Windows 无法启动 " + browser + "：" + e.Message);
                }
                try { viewport=new CaptureViewport(profile,url,size.Width,size.Height); }
                catch(Exception e) { throw new BrowserFailure("无法设置 "+size+" 采集画面。"+e.GetBaseException().Message); }
                sourceViewport=viewport;
                long nextOwnerCheck = 0;
                Interlocked.Exchange(ref lastActivity, DateTime.UtcNow.Ticks);
                while (!finished.Wait(400)) {
                    long sec = timer.ElapsedMilliseconds / 1000;
                    var quiet = DateTime.UtcNow - new DateTime(Interlocked.Read(ref lastActivity), DateTimeKind.Utc);
                    bool ready = Interlocked.CompareExchange(ref bridgeReady, 0, 0) != 0;
                    string reason = null;
                    if (process.HasExited && sec >= nextOwnerCheck && quiet.TotalSeconds > 5) {
                        nextOwnerCheck = sec + 4;
                        // Chromium's first process can complete a hand-off before the
                        // new main process gets its first HTTP request onto the wire.
                        bool observed;
                        bool found = ProfileOwners(browser, profile, out observed).Count > 0;
                        if (observed && !found && sec >= 8 && (!ready || quiet.TotalSeconds >= 12)) reason = "采集浏览器已结束";
                    }
                    if (reason == null && !ready && sec >= 55) reason = "启动后未收到网页脚本的握手";
                    if (reason == null && quiet.TotalMinutes >= 5) reason = "浏览器连续 5 分钟没有网页请求或进度";
                    if (reason == null && sec >= 3600) reason = "场景采集超过 60 分钟";
                    if (reason != null) throw Diagnostic(reason, process, profile, timer, stderr);
                }
                if (failure != null && moduleTransferFailed) {
                    if (rejectedModule != null) throw new InvalidDataException("本地模块无法加载：" + rejectedModule + "。" + failure);
                    throw Diagnostic("本地 JavaScript 模块传输失败：" + Short(failure, 650) +
                        (interruptedModule == null ? "" : "。服务端记录：" + interruptedModule), process, profile, timer, stderr);
                }
                if (failure != null && (failure.IndexOf("WebGL", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    failure.IndexOf("GPU process", StringComparison.OrdinalIgnoreCase) >= 0))
                    throw Diagnostic("浏览器未能提供图形上下文：" + Short(failure, 450), process, profile, timer, stderr);
                if (failure != null) throw new InvalidDataException("网页场景采集失败：" + failure);
                if (!File.Exists(Path.Combine(dataDir, "scene.json")) || !File.Exists(Path.Combine(dataDir, "geometry.bin")))
                    throw new InvalidDataException("网页没有提交完整的场景清单和几何数据。");
            } finally {
                lock(frameLock){ sourceViewport=null; if(viewport!=null)viewport.Dispose(); }
                stopped = true; listener.Stop(); accept.Wait(3000);
                lock (clients) { foreach (var client in clients) client.Close(); }
                if (process != null) {
                    try { if (!process.HasExited && !process.WaitForExit(2200)) KillTree(process.Id); } catch (InvalidOperationException) { }
                    process.Dispose();
                }
                // Chrome may have replaced its launcher. Only command lines naming
                // this exact randomly created profile are eligible for cleanup.
                bool observed;
                foreach (int pid in ProfileOwners(browser, profile, out observed)) KillTree(pid);
                lock (clients) {
                    DateTime end = DateTime.UtcNow.AddSeconds(5);
                    while (clients.Count > 0 && DateTime.UtcNow < end) Monitor.Wait(clients, 200);
                }
            }
        }

        private static IEnumerable<string> FindBrowsers()
        {
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var rel in new[] {@"Microsoft\Edge\Application\msedge.exe", @"Google\Chrome\Application\chrome.exe", @"Chromium\Application\chrome.exe"})
                foreach (var baseDir in new[] {Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
                    Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)}) {
                    string file = Path.Combine(baseDir, rel);
                    if (seen.Add(file) && File.Exists(file)) { yield return file; break; }
                }
        }

        private static string Short(string s, int count) { s = (s ?? "").Trim(); return s.Length <= count ? s : s.Substring(0, count) + "…"; }

        private BrowserFailure Diagnostic(string reason, Process process, string profile, Stopwatch clock, Queue<string> stderr)
        {
            string exit = process.HasExited ? String.Format("{0} (0x{0:X8})", process.ExitCode) : "进程仍在运行";
            string details = "";
            lock (stderr) details = String.Join(" | ", stderr);
            if (details.Length == 0) {
                try {
                    using (var file = new FileStream(Path.Combine(profile,"capture.log"),FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete)) {
                        file.Position = Math.Max(0,file.Length-2048);
                        using (var s = new StreamReader(file)) details = s.ReadToEnd().Trim();
                    }
                } catch (IOException) { } catch (UnauthorizedAccessException) { }
            }
            return new BrowserFailure(String.Format("{0}。退出码 {1}，用时 {2:F1} 秒；页面访问 {3}，脚本握手 {4}。最后阶段 {5}。{6}",
                reason,exit,clock.Elapsed.TotalSeconds,pageRequested!=0?"已收到":"未收到",bridgeReady!=0?"已收到":"未收到",
                Short(lastStage,180),details.Length==0?"":"浏览器日志 "+Short(details,1150)));
        }

        private static string NewDirectory(string parent, string prefix)
        {
            string path = Path.Combine(Path.GetFullPath(parent), prefix + Guid.NewGuid().ToString("N"));
            if (Directory.Exists(path)) throw new IOException("临时目录名冲突。");
            Directory.CreateDirectory(path);
            return path;
        }

        private void RemoveOwned(string path, string parent, string prefix)
        {
            var d = new DirectoryInfo(path);
            Guid id;
            if (!d.Exists || (d.Attributes & FileAttributes.ReparsePoint) != 0 || !d.Name.StartsWith(prefix,StringComparison.Ordinal) ||
                !Guid.TryParseExact(d.Name.Substring(prefix.Length),"N",out id) || d.Parent == null ||
                !String.Equals(d.Parent.FullName.TrimEnd('\\'),Path.GetFullPath(parent).TrimEnd('\\'),StringComparison.OrdinalIgnoreCase)) return;
            for (int i=0;i<6;i++) {
                try { d.Delete(true); return; }
                catch (DirectoryNotFoundException) { return; }
                catch (IOException) { } catch (UnauthorizedAccessException) { }
                Thread.Sleep(160*(i+1));
            }
            log("本次临时目录仍被 Windows 占用：" + d.FullName);
        }

        private static List<int> ProfileOwners(string browser, string profile, out bool observed)
        {
            observed = false;
            var ids = new List<int>();
            string escaped = Regex.Escape(profile);
            var argument = new Regex("(?:^|\\s)(?:\"--user-data-dir="+escaped+"\"|--user-data-dir=(?:\""+escaped+"\"|"+escaped+"))(?=\\s|$)",
                RegexOptions.IgnoreCase|RegexOptions.CultureInvariant);
            try {
                var options = new EnumerationOptions { Timeout=TimeSpan.FromSeconds(3), ReturnImmediately=true };
                using (var search = new ManagementObjectSearcher("root\\cimv2","SELECT ProcessId,CommandLine FROM Win32_Process WHERE Name='"+Path.GetFileName(browser)+"'",options))
                using (var result = search.Get())
                    foreach (ManagementObject row in result) using(row)
                        if (argument.IsMatch(row["CommandLine"] as string ?? "")) ids.Add(System.Convert.ToInt32(row["ProcessId"]));
                observed=true;
            } catch (ManagementException) { } catch (UnauthorizedAccessException) { } catch (System.Runtime.InteropServices.COMException) { }
            catch(TimeoutException) { }
            return ids;
        }

        private static void KillTree(int pid)
        {
            try {
                using (var p = Process.Start(new ProcessStartInfo(Path.Combine(Environment.SystemDirectory,"taskkill.exe"),
                    "/pid "+pid.ToString(CultureInfo.InvariantCulture)+" /t /f") {
                    UseShellExecute=false,CreateNoWindow=true,WindowStyle=ProcessWindowStyle.Hidden,RedirectStandardOutput=true,RedirectStandardError=true
                })) { p.BeginOutputReadLine(); p.BeginErrorReadLine(); p.WaitForExit(5000); }
            } catch (System.ComponentModel.Win32Exception) { } catch (InvalidOperationException) { }
        }

        private void Accept()
        {
            while (!stopped) {
                try {
                    var client = listener.AcceptTcpClient();
                    lock (clients) clients.Add(client);
                    Task.Run(async () => {
                        try { await Serve(client).ConfigureAwait(false); }
                        finally { lock (clients) { clients.Remove(client); Monitor.PulseAll(clients); } }
                    });
                }
                catch (SocketException) { if (!stopped) throw; }
                catch (ObjectDisposedException) { return; }
            }
        }

        private async Task Serve(TcpClient client)
        {
            using (client) using (var io = client.GetStream()) {
                string path = null, method = null;
                bool sending = false;
                try {
                    client.NoDelay = true; client.ReceiveTimeout = 60000; client.SendTimeout = 60000;
                    // Chromium opens idle preconnects. Asynchronous reads leave thread-pool
                    // workers free to service the requests that already have HTTP headers.
                    var incoming = new byte[32768];
                    int used = 0, body = -1;
                    while (body < 0) {
                        if (used == incoming.Length) throw new InvalidDataException("HTTP header too long.");
                        int before = used;
                        int n = await io.ReadAsync(incoming, used, incoming.Length-used).ConfigureAwait(false);
                        if (n == 0) return;
                        used += n;
                        for (int k=Math.Max(0,before-3); k+3<used; k++)
                            if (incoming[k]==13 && incoming[k+1]==10 && incoming[k+2]==13 && incoming[k+3]==10) { body=k+4; break; }
                    }
                    string[] lines = Encoding.ASCII.GetString(incoming,0,body-4).Split(new[]{"\r\n"},StringSplitOptions.None);
                    string[] request = lines[0].Split(' ');
                    if (request.Length < 3) return;
                    method = request[0];
                    int length = 0;
                    string httpHost = "", origin = "";
                    for (int i = 1; i < lines.Length; i++) {
                        string h = lines[i];
                        int colon = h.IndexOf(':'); if (colon < 0) continue;
                        string key = h.Substring(0, colon).ToLowerInvariant(), value = h.Substring(colon + 1).Trim();
                        if (key == "content-length") length = Int32.Parse(value, CultureInfo.InvariantCulture);
                        if (key == "host") httpHost = value;
                        if (key == "origin") origin = value;
                    }
                    if (httpHost != host || !request[1].StartsWith("/") || request[1].StartsWith("//")) throw new InvalidDataException("Invalid host.");
                    var uri = new Uri("http://" + host + request[1]);
                    path = Uri.UnescapeDataString(uri.AbsolutePath);
                    if (request[0] == "POST") {
                        if (!path.StartsWith(Route + token + "/", StringComparison.Ordinal) || origin != "http://" + host)
                            throw new InvalidDataException("Invalid capture origin.");
                        if (length < 0 || length > 9 * 1024 * 1024 || Interlocked.Add(ref uploaded, length) > 4L * 1024 * 1024 * 1024)
                            throw new InvalidDataException("Capture transfer exceeds limit.");
                        byte[] bytes = new byte[length];
                        int offset = used-body;
                        if (offset>length) throw new InvalidDataException("Unexpected HTTP request body.");
                        Buffer.BlockCopy(incoming,body,bytes,0,offset);
                        while (offset < length) { int n = await io.ReadAsync(bytes, offset, length-offset).ConfigureAwait(false); if (n == 0) throw new EndOfStreamException(); offset += n; }
                        if (path==Route+token+"/served-script") {
                            if (bytes.Length>4096) throw new InvalidDataException("Invalid module lookup.");
                            byte[] script;
                            lock(servedScripts) servedScripts.TryGetValue(Utf8.GetString(bytes),out script);
                            sending=true;
                            await Reply(io,"text/plain; charset=utf-8",script??new byte[0]).ConfigureAwait(false);
                            return;
                        }
                        bool terminal = Receive(path.Substring(Route.Length + token.Length + 1), uri.Query, bytes);
                        sending = true;
                        try { await Reply(io, "text/plain", new byte[0]).ConfigureAwait(false); }
                        finally { if (terminal) finished.Set(); }
                        return;
                    }
                    if (request[0] != "GET") throw new InvalidDataException("Invalid method.");
                    string mime;
                    byte[] content = Content(path, out mime);
                    Interlocked.Exchange(ref lastActivity, DateTime.UtcNow.Ticks);
                    if (mime.StartsWith("text/html", StringComparison.Ordinal)) Interlocked.Exchange(ref pageRequested, 1);
                    sending = true;
                    await Reply(io, mime, content).ConfigureAwait(false);
                    if (!path.StartsWith(Route,StringComparison.Ordinal) && content.Length>0 && content.Length<=8000000 &&
                        mime.StartsWith("text/javascript",StringComparison.Ordinal) &&
                        Regex.IsMatch(path,@"\.[cm]?js$",RegexOptions.IgnoreCase)) {
                        lock(servedScripts) {
                            if(servedScripts.Count<240 && servedScriptBytes+content.Length<=16000000 &&
                                !servedScripts.ContainsKey(path)) {
                                servedScripts.Add(path,content);
                                servedScriptBytes+=content.Length;
                            }
                        }
                    }
                } catch (Exception error) {
                    if (stopped) return;
                    bool missing = error is FileNotFoundException || error is DirectoryNotFoundException;
                    bool denied = error is UnauthorizedAccessException || error is InvalidDataException;
                    if (method=="GET" && path!=null && Regex.IsMatch(path,@"\.[cm]?js$", RegexOptions.IgnoreCase)) {
                        string detail = Short(path+" ("+error.GetType().Name+"："+error.Message+")", 420);
                        if (missing || denied) Interlocked.Exchange(ref rejectedModule,detail);
                        else Interlocked.Exchange(ref interruptedModule,detail);
                    }
                    // Once headers have gone out, a new HTTP error response would become
                    // part of the previous JavaScript/file body. Close that connection.
                    if (!sending && method!=null)
                        try { Reply(io, "text/plain", Utf8.GetBytes(error.Message), missing?"404 Not Found":denied?"403 Forbidden":"503 Service Unavailable").GetAwaiter().GetResult(); }
                        catch (IOException) { } catch (ObjectDisposedException) { }
                }
            }
        }

        // Discard spatial information at import. The only persisted data is
        // 65 ordered channel quantiles for each of R, G, and B.
        internal static byte[] MeasureTone(byte[] png)
        {
            int[,] counts=new int[3,256];
            using(var stream=new MemoryStream(png,false))
            using(var bitmap=new System.Drawing.Bitmap(stream)){
                if(bitmap.Width<160||bitmap.Height<90)return null;
                for(int y=0;y<90;y++)for(int x=0;x<160;x++){
                    var c=bitmap.GetPixel((2*x+1)*bitmap.Width/320,(2*y+1)*bitmap.Height/180);
                    counts[0,c.R]++;counts[1,c.G]++;counts[2,c.B]++;
                }
            }
            byte[] values=new byte[195];
            int span=0;
            for(int c=0;c<3;c++){
                int i=0,total=counts[c,0];
                for(int q=0;q<65;q++){
                    int index=(2*q+1)*14400/130;
                    while(total<=index&&i<255)total+=counts[c,++i];
                    values[65*c+q]=(byte)i;
                }
                span+=values[65*c+61]-values[65*c+3];
            }
            return span>=144?values:null;
        }

        private bool Receive(string action, string query, byte[] bytes)
        {
            Interlocked.Exchange(ref lastActivity, DateTime.UtcNow.Ticks);
            if (action == "ready") {
                if (Interlocked.Exchange(ref bridgeReady,1)==0) { lastStage="源码网页已连接"; log("源码网页已连接，正在构建 Three.js 场景…"); }
                return false;
            }
            if (action=="alive") return false;
            // Only an explicit host option enables these bounded diagnostics.
            // No page-supplied path or data is ever used as a file destination.
            if(action=="reference"){
                string kind=Utf8.GetString(bytes);
                bool measure=kind=="tone"||kind=="scene";
                if(!ReferencesEnabled&&kind!="tone")return false;
                if(kind=="tone"||kind=="cropped")kind="scene";
                if(kind!="page" && kind!="scene" && kind!="walk" && kind!="jump")return false;
                lock(frameLock){
                    if(sourceViewport==null || !frameNames.Add(kind))return false;
                    try{
                        var png=sourceViewport.ReadSourceFrame();
                        if(measure){
                            var tone=MeasureTone(png);
                            if(tone!=null){
                                File.WriteAllBytes(Path.Combine(dataDir,"source-tone.bytes"),tone);
                                log("Measured display quantiles  3 x 65");
                            }
                        }
                        if(!ReferencesEnabled)return false;
                        if(frameDirectory==null)frameDirectory=NewDirectory(referenceRoot,"source-");
                        using(var file=new FileStream(Path.Combine(frameDirectory,kind+".png"),FileMode.CreateNew))
                            file.Write(png,0,png.Length);
                        log("Source frame "+kind+"  "+frameDirectory);
                    }catch(Exception ex){log("Source frame skipped  "+Short(ex.GetBaseException().Message,160));}
                }
                return false;
            }
            if (action == "file") {
                var values = System.Web.HttpUtility.ParseQueryString(query);
                string name = values["name"] ?? "";
                if (!Regex.IsMatch(name, @"\A(?:geometry\.bin|scene\.json|native-(?:programs|interactions|control-effects|motion|orbits|clips|workers|restart|procedural-mesh|presentations|projected-labels)\.json|object-actions\.json|native-skins\.(?:bytes|json)|textures/[A-Za-z0-9_-]+\.png|FontAssets/face-[a-f0-9]{64}\.(?:ttf|otf)|AudioAssets/(?:generated|opus)-[a-f0-9]{64}\.wav)\z"))
                    throw new InvalidDataException("Invalid capture file: " + name);
                string file = SafeFile(dataDir, name);
                Directory.CreateDirectory(Path.GetDirectoryName(file));
                long offset = Int64.Parse(values["offset"], CultureInfo.InvariantCulture);
                using (FileStream dest = File.Open(file, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.Read)) {
                    if (dest.Length == offset) {
                        dest.Position = offset; dest.Write(bytes, 0, bytes.Length);
                    } else {
                        if (offset < 0 || offset + bytes.Length > dest.Length) throw new IOException("Capture offset mismatch.");
                        dest.Position = offset;
                        var previous = new byte[bytes.Length];
                        if (dest.Read(previous,0,previous.Length) != previous.Length || !bytes.SequenceEqual(previous))
                            throw new IOException("Capture retry did not match the previously received chunk.");
                    }
                }
                if (name == "scene.json" && values["finish"] != null) {
                    if (new FileInfo(file).Length != Int64.Parse(values["finish"], CultureInfo.InvariantCulture)) throw new IOException("场景清单长度不符。");
                    var serializer = new JavaScriptSerializer {MaxJsonLength=128*1024*1024};
                    var scene = (Dictionary<string,object>)serializer.DeserializeObject(File.ReadAllText(file, Utf8));
                    var stats = (Dictionary<string,object>)scene["stats"];
                    if (System.Convert.ToInt64(stats["geometryBytes"]) != new FileInfo(Path.Combine(dataDir,"geometry.bin")).Length)
                        throw new InvalidDataException("几何文件长度与场景清单不一致。");
                    foreach (var item in (object[])scene["materials"]) {
                        var m=(Dictionary<string,object>)item;
                        string texture=m["map"] as string;
                        if (texture!=null && !File.Exists(SafeFile(dataDir,texture))) throw new InvalidDataException("缺少纹理 " + texture);
                    }
                    File.WriteAllText(Path.Combine(dataDir,"stats.json"),serializer.Serialize(stats),Utf8);
                    return true;
                }
                return false;
            }
            string message = Utf8.GetString(bytes);
            if (action == "progress") { lastStage = Short(message,900); log(lastStage); }
            else if (action == "error" || action=="module-transfer-error") { failure = message; moduleTransferFailed=action=="module-transfer-error"; return true; }
            else throw new InvalidDataException("Invalid action.");
            return false;
        }

        private static string SafeFile(string basePath, string rel)
        {
            if (rel.Contains(":") || rel.StartsWith("/") || rel.StartsWith("\\") || rel.Split('/', '\\').Contains(".."))
                throw new InvalidDataException("无效的相对路径。");
            string prefix = Path.GetFullPath(basePath).TrimEnd('\\') + "\\";
            string full = Path.GetFullPath(Path.Combine(prefix, rel.Replace('/', '\\')));
            if (!full.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("路径超出源码目录。");
            for (string p = full; p.Length >= prefix.Length; p = Path.GetDirectoryName(p)) {
                if ((File.Exists(p) || Directory.Exists(p)) && (File.GetAttributes(p) & FileAttributes.ReparsePoint) != 0)
                    throw new InvalidDataException("跳过链接资源。");
            }
            return full;
        }

        internal static bool IsOggOpus(string file)
        {
            if(!String.Equals(Path.GetExtension(file),".ogg",StringComparison.OrdinalIgnoreCase))return false;
            using(var stream=File.OpenRead(file)){
                byte[] b=new byte[27+255+19];
                int n=stream.Read(b,0,b.Length);
                int offset=27+b[26];
                return n>=offset+19 && b[26]>0 && b[27]>=19 && b[4]==0 && (b[5]&2)!=0 &&
                    Encoding.ASCII.GetString(b,0,4)=="OggS" && Encoding.ASCII.GetString(b,offset,8)=="OpusHead";
            }
        }
        private string opusPaths;
        private string OpusPaths()
        {
            if(opusPaths==null)opusPaths=new JavaScriptSerializer().Serialize(WebProjectPackage.Files(root)
                .Where(IsOggOpus).Where(f=>new FileInfo(f).Length<=12*1024*1024).Take(128)
                .Select(f=>"/"+String.Join("/",WebProjectPackage.Relative(root,f).Split('/').Select(Uri.EscapeDataString))).ToArray());
            return opusPaths;
        }
        private byte[] Content(string path, out string mime)
        {
            mime = "text/javascript; charset=utf-8";
            if (path == Route + "bridge.js") return Utf8.GetBytes(
                "window.__threeUnityClipActions=new Set();window.__THREE_UNITY_ANIMATION__=a=>{if(a && typeof a.getClip==='function' && typeof a.getRoot==='function' && typeof a.isRunning==='function')window.__threeUnityClipActions.add(a);return a;};\n"+
                "window.__threeUnityScenePlan="+scenePlan+";\n"+ResourceText("browser-bridge")
                    .Replace("__TOKEN__", token).Replace("__VELA_REFERENCE__",ReferencesEnabled?"yes":"no")
                    .Replace("/*__VELA_OPUS__*/ []",OpusPaths()));
            if (path == Route + "three-bridge.mjs") return Utf8.GetBytes(ResourceText("three-bridge").Replace("__THREE_MODULE__", trueModule));
            if (path.StartsWith(Route + "capture/", StringComparison.Ordinal)) {
                string key = path.Substring((Route + "capture/").Length);
                if (!Regex.IsMatch(key, @"^[a-zA-Z0-9._-]+$")) throw new FileNotFoundException();
                return Utf8.GetBytes(ResourceText("capture-js/" + key));
            }
            string file = path.StartsWith(Route + "three/", StringComparison.Ordinal)
                ? SafeFile(vendorRoot.Value, path.Substring((Route + "three/").Length))
                : SafeFile(root, path.TrimStart('/'));
            if (file == page || (!path.StartsWith(Route,StringComparison.Ordinal) &&
                Regex.IsMatch(file,@"\.html?$",RegexOptions.IgnoreCase))) {
                mime = "text/html; charset=utf-8";
                string html = File.ReadAllText(file);
                var imports = new Dictionary<string,object>();
                var json = new JavaScriptSerializer();
                var map = new Regex(@"<script\b[^>]*\btype\s*=\s*['""]importmap['""][^>]*>([\s\S]*?)</script\s*>", RegexOptions.IgnoreCase);
                var match = map.Match(html);
                if (match.Success) {
                    // The project may load a different Three revision or scoped dependencies.
                    // Bind the observer before any module without replacing its import maps.
                    string bridge = "<script src=\"" + Route + "bridge.js\"></script>";
                    var opening = Regex.Match(html, @"<head\b[^>]*>", RegexOptions.IgnoreCase);
                    return Utf8.GetBytes(html.Insert(opening.Success ? opening.Index + opening.Length : 0, bridge));
                }
                imports["three"] = Route + "three-bridge.mjs";
                imports["three/addons/"] = Route + "three/examples/jsm/";
                imports["three/examples/jsm/"] = Route + "three/examples/jsm/";
                string injection = "<script type=\"importmap\">" + json.Serialize(new { imports = imports }).Replace("</", "<\\/") +
                    "</script><script src=\"" + Route + "bridge.js\"></script>";
                var head = Regex.Match(html, @"<head\b[^>]*>", RegexOptions.IgnoreCase);
                return Utf8.GetBytes(html.Insert(head.Success ? head.Index + head.Length : 0, injection));
            }
            string ext = Path.GetExtension(file).ToLowerInvariant();
            if (!(ext == ".js" || ext == ".mjs" || ext == ".cjs")) {
                mime = ext == ".css" ? "text/css" : ext == ".json" || ext == ".gltf" ? "application/json" :
                    ext == ".png" ? "image/png" : ext == ".jpg" || ext == ".jpeg" ? "image/jpeg" : ext == ".wasm" ? "application/wasm" : "application/octet-stream";
            }
            if (new FileInfo(file).Length > 256L * 1024 * 1024) throw new InvalidDataException("资源超过单文件大小限制。");
            return File.ReadAllBytes(file);
        }

        private static string ResourceText(string name) {
            using (var reader = new StreamReader(Exporter.Resource(name), Utf8)) return reader.ReadToEnd();
        }
        private static async Task Reply(Stream io, string mime, byte[] content, string status = "200 OK") {
            string headers = "HTTP/1.1 " + status + "\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Type: " + mime +
                "\r\nContent-Security-Policy: default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self' data: blob:; frame-src 'self'; object-src 'none'; form-action 'none'; base-uri 'self'\r\nContent-Length: " + content.Length + "\r\n\r\n";
            byte[] h = Encoding.ASCII.GetBytes(headers);
            await io.WriteAsync(h,0,h.Length).ConfigureAwait(false);
            const int chunkSize = 64 * 1024;
            for (int offset=0;offset<content.Length;offset+=chunkSize)
                await io.WriteAsync(content, offset, Math.Min(chunkSize,content.Length-offset)).ConfigureAwait(false);
        }
        public void Dispose() { stopped = true; if (listener != null) listener.Stop(); }
    }
}
