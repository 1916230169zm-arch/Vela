using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Documents;
using System.Windows.Media;
using System.Windows.Shapes;
using System.Windows.Threading;

namespace ThreeToUnity
{
    internal sealed partial class MainForm
    {
        readonly Stopwatch conversionTime=new Stopwatch();
        readonly DispatcherTimer gaugeTimer=new DispatcherTimer{Interval=TimeSpan.FromMilliseconds(35)};
        readonly List<TraceLine> transcript=new List<TraceLine>();
        sealed class TraceLine{public string time,raw,key,detail;public string[] counts;public bool repeated;}
        static readonly Brush orange=new SolidColorBrush(Color.FromRgb(242,78,12));
        static readonly Brush subtle=new SolidColorBrush(Color.FromRgb(163,163,158));
        readonly List<Line> ticks=new List<Line>();
        readonly List<TextBlock> numbers=new List<TextBlock>();
        readonly string[] phases={"正在准备工程","正在读取场景","正在转换资源","正在导入 Unity","正在核验场景"};
        int goal,stageIndex,sceneNumber=1,sceneCount=1;
        double painted;
        string statusKey,jobInfo;
        bool rawMode;
        SceneJob activeJob;
        void InitReport(){
            var canvas=Get<Canvas>("Marks");
            for(int i=0;i<=50;i++){
                double x=1016*i/50.0;
                bool major=i%5==0;
                var tick=new Line{X1=x,X2=x,Y1=major?23:34,Y2=major?53:46,StrokeThickness=major?1.3:0.85};
                canvas.Children.Add(tick);ticks.Add(tick);
                if(major){
                    var n=new TextBlock{Width=60,TextAlignment=TextAlignment.Center,Text=(2*i)+"%",FontFamily=new FontFamily("Georgia"),FontSize=14};
                    Typography.SetNumeralStyle(n,FontNumeralStyle.Lining);
                    Canvas.SetLeft(n,x-30);Canvas.SetTop(n,59);canvas.Children.Add(n);numbers.Add(n);
                }
            }
            gaugeTimer.Tick+=delegate{
                if(painted<goal)PaintGauge(Math.Min(goal,painted+Math.Max(.16,(goal-painted)*.18)));
                if(SystemParameters.ClientAreaAnimation)
                    Get<Canvas>("Boat").Opacity=.87+.13*Math.Cos(conversionTime.Elapsed.TotalSeconds*3.5);
                ClockLabel();
            };
            Btn("RawLog").Click+=delegate{rawMode=!rawMode;RenderLog();};
            Btn("CopyLog").Click+=delegate{
                try{Clipboard.SetText(Field("Log").Text);Tell(R("已复制"));}
                catch(Exception ex){Tell(ex.Message);}
            };
            Window.Closed+=delegate{gaugeTimer.Stop();};
        }
        void ClockLabel(){
            var t=conversionTime.Elapsed;
            Label("Elapsed").Text=string.Format("{0:00}:{1:00}:{2:00}",(int)t.TotalHours,t.Minutes,t.Seconds);
        }
        void PaintGauge(double value){
            painted=value;
            Get<ProgressBar>("Progress").Value=value;
            Label("Percent").Text=(int)value+"%";
            double w=1016*value/100;
            Get<Rectangle>("FillLine").Width=w;
            Canvas.SetLeft(Get<Canvas>("Boat"),w-22);
            for(int i=0;i<ticks.Count;i++)ticks[i].Stroke=i*2<=value?orange:subtle;
            for(int i=0;i<numbers.Count;i++)numbers[i].Foreground=i*10<=value?orange:Brushes.Gray;
        }
        void ColorSteps(){
            for(int i=0;i<5;i++){
                var group=Get<StackPanel>("Phase"+i);
                TextElement.SetForeground(group,i==stageIndex?orange:i<stageIndex?Brushes.Black:Brushes.DimGray);
                TextElement.SetFontWeight(group,i==stageIndex?FontWeights.Bold:FontWeights.Normal);
            }
        }
        void BeginReport(SceneJob job){
            activeJob=job;transcript.Clear();rawMode=false;
            statusKey="正在转换";goal=1;stageIndex=0;
            sceneNumber=sceneCount=1;conversionTime.Restart();PaintGauge(0);ClockLabel();
            RefreshReport();gaugeTimer.Start();
        }
        void FinishReport(bool ok,bool sceneReady){
            gaugeTimer.Stop();conversionTime.Stop();ClockLabel();Get<Canvas>("Boat").Opacity=1;
            statusKey=ok?(sceneReady?"已生成 Unity 原生场景":"已保存报告"):"转换未完成";
            if(ok){goal=100;stageIndex=4;}
            PaintGauge(goal);RefreshReport();
        }
        void RefreshReport(){
            if(activeJob==null)return;
            var job=activeJob;
            jobInfo=(job.Create?"Unity "+job.Editor.Version+"    /    "+job.Pipeline:R("已有工程"))+"    /    "+job.Size;
            Label("Status").Text=R(statusKey);
            Label("StageDetail").Text=R(running?phases[stageIndex]:goal==100?"转换完成":"转换失败");
            Label("Summary").Text=result==null?jobInfo:job.Size+"    /    "+F("{0} 个场景    /    {1} 个节点    /    {2} 条提示",
                Math.Max(File.Exists(result.ScenePath)?1:0,(result.ScenePaths??new string[0]).Length),result.Nodes,result.Issues);
            ColorSteps();RenderLog();
        }
        void Advance(int milestone,int stage){
            if(!running||milestone<goal||stage<stageIndex)return;
            goal=Math.Min(99,milestone);
            if(stageIndex==stage)return;
            stageIndex=stage;ColorSteps();Label("StageDetail").Text=R(phases[stage]);
        }
        void CaptureProgress(int part){
            Advance(16+(int)(39.0*(sceneNumber-1+part/100.0)/sceneCount),1);
        }
        void Append(string text){
            if(string.IsNullOrWhiteSpace(text))return;
            var line=new TraceLine{time=DateTime.Now.ToString("HH:mm:ss"),raw=text};
            string key=null,detail="";
            var fraction=Regex.Match(text,@"(\d{1,8})\s*/\s*(\d{1,8})");
            int a=0,b=0;
            if(fraction.Success){int.TryParse(fraction.Groups[1].Value,out a);int.TryParse(fraction.Groups[2].Value,out b);}
            int part=b>0?(int)Math.Min(100,100.0*a/b):0;
            if(text.StartsWith("源项目  ")){key="源项目";detail=text.Substring(5);}
            else if(text.StartsWith("画面尺寸  ")){key="画面尺寸";detail=text.Substring(6);}
            else if(text.StartsWith("正在创建 Unity")||text.StartsWith("正在使用 Unity 创建")){key="准备工程";detail=jobInfo;Advance(4,0);}
            else if(text.StartsWith("正在读取渲染设置")||text.StartsWith("使用 Unity 自带")){key="渲染管线";detail=activeJob.Pipeline;Advance(7,0);}
            else if(text.StartsWith("目标工程  ")){key="目标工程";detail=text.Substring(6);Advance(9,0);}
            else if(text.StartsWith("正在解压")){key="解压项目";detail=System.IO.Path.GetFileName(activeJob.Source);Advance(11,0);}
            else if(text.StartsWith("已定位网页")||text.StartsWith("正在读取源码")){key="加载源码";Advance(14,0);}
            else if(text.StartsWith("正在采集场景入口")&&a>0&&a<=b){sceneNumber=a;sceneCount=b;CaptureProgress(1);key="场景数据";detail=fraction.Value;}
            else if(text.StartsWith("正在启动本机")){key="正在读取场景";CaptureProgress(7);}
            else if(text.StartsWith("源码网页已连接")){key="正在加载资源";CaptureProgress(19);}
            else if(text.StartsWith("正在提取")||text.StartsWith("正在采集")||text.StartsWith("正在读取包内")){
                key=text.StartsWith("正在提取")?"提取网格与贴图":"场景数据";
                var count=Regex.Match(text,@"\d{2,}");if(count.Success)detail=count.Value;
                CaptureProgress(text.StartsWith("正在采集")?42:32);
            }
            else if(text.StartsWith("正在写入贴图")){key="写入贴图";detail=fraction.Value;CaptureProgress(50+part*22/100);}
            else if(text.StartsWith("正在验证控件")){key="验证控件";detail=fraction.Value;CaptureProgress(74+part*23/100);}
            else if(text=="正在转换资源"){key=text;Advance(55,2);}
            else if(text.StartsWith("已采集 ")){
                key="场景数据";
                var counts=Regex.Matches(text,@"\d[\d,\.\u00a0\u202f]*");
                if(counts.Count==4)line.counts=new[]{counts[0].Value,counts[1].Value,counts[2].Value,counts[3].Value};
                else key=null;
                Advance(58,2);
            }
            else if(text.StartsWith("已转换 ")){key="编译着色器";detail=Regex.Match(text,@"\d+").Value;Advance(63,2);}
            else if(text.StartsWith("采集资源已写入")){key="已保存资源";detail=text.Substring(8);Advance(67,2);}
            else if(text.StartsWith("正在启动匹配")||text.StartsWith("正在由已打开")||text.StartsWith("工程已由 Unity")){key="正在导入 Unity";Advance(69,3);}
            else if(text.StartsWith("Unity 导入阶段 ")){key="正在导入 Unity";detail=fraction.Value;Advance(69+part*16/100,3);}
            else if(text.StartsWith("Unity 正在写入")){key="生成原生场景";Advance(90,3);}
            else if(text.Contains("播放模式")||text.Contains("退出 Play")){key="正在等待 Unity";Advance(68,3);}
            else if(text=="正在核验场景"){key=text;Advance(97,4);}
            else if(text.StartsWith("资源目录  ")){key="资源目录";detail=text.Substring(6);}
            else if(text.StartsWith("Unity 场景  ")){key="Unity 场景";detail=text.Substring(10);}
            else if(text.StartsWith("转换报告中列出了"))key=text;
            line.key=key;line.detail=detail;
            if(transcript.Count>0){
                var previous=transcript[transcript.Count-1];
                line.repeated=(key=="渲染管线"||key=="正在核验场景")&&key==previous.key&&detail==previous.detail;
            }
            transcript.Add(line);
            WriteLine(line); Field("Log").ScrollToEnd();
        }
        void WriteLine(TraceLine line){
            if(!rawMode&&line.repeated)return;
            var text=rawMode?line.raw:line.key==null?ReportLocale.Message(language,line.raw):R(line.key)+(string.IsNullOrEmpty(line.detail)?"":"    "+line.detail);
            if(!rawMode&&line.counts!=null)text=F("{0} 个场景 · {1} 个节点 · {2} 个网格 · {3} 张贴图",line.counts);
            Field("Log").AppendText("["+line.time+"]   "+text+Environment.NewLine);
        }
        void RenderLog(){
            Btn("RawLog").Content=R(rawMode?"转换日志":"原始日志");
            Field("Log").Clear();
            foreach(var line in transcript)WriteLine(line);
            Field("Log").ScrollToEnd();
        }
    }
}
