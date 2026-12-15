using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

namespace ThreeToUnity
{
    // Set CSS viewport metrics before the first application script or media query runs.
    internal sealed class CaptureViewport : IDisposable
    {
        readonly ClientWebSocket socket = new ClientWebSocket();
        readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = 32 * 1024 * 1024 };
        int sequence;

        internal CaptureViewport(string profile, string entry, int width, int height)
        {
            try {
                using (var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30))) {
                    var target = FindPage(profile, timeout.Token);
                    socket.Options.Proxy = null;
                    socket.ConnectAsync(target, timeout.Token).GetAwaiter().GetResult();
                    Send("Emulation.setDeviceMetricsOverride", new {width,height,screenWidth=width,screenHeight=height,
                        deviceScaleFactor=1,mobile=false},timeout.Token);
                    // Reserve the full selected width for the document. Native scroll views
                    // supply their own scroll bars, so avoid baking a second OS gutter into layout.
                    Send("Emulation.setScrollbarsHidden",new {hidden=true},timeout.Token);
                    var navigation=Send("Page.navigate",new {url=entry},timeout.Token);
                    if(navigation.ContainsKey("errorText"))throw new IOException(Convert.ToString(navigation["errorText"]));
                }
            } catch { Dispose(); throw; }
        }

        Uri FindPage(string profile,CancellationToken cancel)
        {
            string file=Path.Combine(profile,"DevToolsActivePort");
            while(!cancel.IsCancellationRequested) {
                try {
                    int port;
                    if(File.Exists(file) && Int32.TryParse(File.ReadLines(file).FirstOrDefault(),out port) && port>0 && port<=65535) {
                        var request=(HttpWebRequest)WebRequest.Create("http://127.0.0.1:"+port.ToString(CultureInfo.InvariantCulture)+"/json/list");
                        request.Proxy=null;request.Timeout=1500;request.ReadWriteTimeout=1500;
                        using(var response=request.GetResponse())
                        using(var reader=new StreamReader(response.GetResponseStream())) {
                            foreach(var item in json.Deserialize<List<Dictionary<string,object>>>(reader.ReadToEnd())) {
                                object type,address;
                                Uri uri;
                                if(item.TryGetValue("type",out type) && Equals(type,"page") && item.TryGetValue("webSocketDebuggerUrl",out address) &&
                                   Uri.TryCreate(address as string,UriKind.Absolute,out uri) && uri.Scheme=="ws" && uri.IsLoopback && uri.Port==port)return uri;
                            }
                        }
                    }
                } catch(IOException) { } catch(WebException) { }
                cancel.WaitHandle.WaitOne(120);
            }
            throw new TimeoutException("没有取得后台采集页面。");
        }

        // Export the composited browser surface, even when WebGL discards the
        // drawing buffer after each frame. This is never imported into Unity.
        internal byte[] ReadSourceFrame()
        {
            using(var timeout=new CancellationTokenSource(TimeSpan.FromSeconds(18))){
                var result=Send("Page.captureScreenshot",new {format="png", fromSurface=true,
                    captureBeyondViewport=false},timeout.Token);
                return Convert.FromBase64String((string)result["data"]);
            }
        }

        Dictionary<string,object> Send(string method,object args,CancellationToken cancel)
        {
            int id=++sequence;
            var bytes=Encoding.UTF8.GetBytes(json.Serialize(new {id=id,method=method,@params=args}));
            socket.SendAsync(new ArraySegment<byte>(bytes),WebSocketMessageType.Text,true,cancel).GetAwaiter().GetResult();
            var buffer=new byte[8192];
            while(true)using(var message=new MemoryStream()) {
                WebSocketReceiveResult reply;
                do {
                    reply=socket.ReceiveAsync(new ArraySegment<byte>(buffer),cancel).GetAwaiter().GetResult();
                    if(reply.MessageType==WebSocketMessageType.Close)throw new IOException("采集页面提前断开。");
                    message.Write(buffer,0,reply.Count);
                    long limit=method=="Page.captureScreenshot"?32*1024*1024:1024*1024;
                    if(message.Length>limit)throw new IOException("采集页面回执过大。");
                } while(!reply.EndOfMessage);
                var obj=json.Deserialize<Dictionary<string,object>>(Encoding.UTF8.GetString(message.ToArray()));
                object value;
                if(!obj.TryGetValue("id",out value) || !Equals(value,id))continue;
                if(obj.ContainsKey("error"))throw new IOException(method+" "+json.Serialize(obj["error"]));
                return (Dictionary<string,object>)obj["result"];
            }
        }

        public void Dispose(){
            // This socket belongs to a dedicated random capture profile only.
            // Give Chromium a chance to flush files before falling back to
            // the host's process-tree cleanup.
            if(socket.State==WebSocketState.Open)try{
                using(var timeout=new CancellationTokenSource(1500))
                    Send("Browser.close",new {},timeout.Token);
            }catch(Exception){}
            socket.Dispose();
        }
    }
}
