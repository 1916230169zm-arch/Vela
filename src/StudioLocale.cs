using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Markup;
using System.Windows.Media;

namespace ThreeToUnity
{
    internal sealed partial class MainForm
    {
        string language="en-US",savedLanguage;
        readonly List<Action> localized=new List<Action>();
        bool localeUpdating;
        string R(string key){return StudioLanguages.Text(language,key);}
        string F(string key,params object[] args){return string.Format(CultureInfo.GetCultureInfo(language),R(key),args);}
        bool LocaleOpen {get{return Get<Grid>("LocalePanel").Visibility==Visibility.Visible;}}
        readonly string PreferenceFile=ReportLocale.SettingsPath;
        void LoadLocale(){language=ReportLocale.ReadLanguage(PreferenceFile);}
        void StoreLocale(){
            try{
                var file=PreferenceFile;
                Directory.CreateDirectory(Path.GetDirectoryName(file));
                File.WriteAllLines(file,new[]{language},Encoding.UTF8);
            }catch(Exception e){Tell(e.Message);}
        }
        // Capture initial labels only once, before selection or validation can
        // add file names and other user data. Never translate the current text.
        void Remember(FrameworkElement e,DependencyProperty prop){
            var original=e.GetValue(prop) as string;
            if(string.IsNullOrEmpty(original)||!original.Any(c=>c>=0x3400&&c<=0x9fff))return;
            localized.Add(delegate{
                if((e.Name=="SourceTitle"||e.Name=="SourceDetail"||e.Name=="SourcePick")&&source.Length>0)return;
                e.SetCurrentValue(prop,R(original));
            });
        }
        void RegisterText(FrameworkElement el){
            if(el is TextBlock)Remember(el,TextBlock.TextProperty);
            if(el is ContentControl)Remember(el,ContentControl.ContentProperty);
            Remember(el,FrameworkElement.ToolTipProperty);
            Remember(el,AutomationProperties.NameProperty);
            foreach(object child in LogicalTreeHelper.GetChildren(el))
                if(child is FrameworkElement)RegisterText((FrameworkElement)child);
        }
        void InitLocale(){
            LoadLocale();
            RegisterText(Window);
            var choices=Get<ListBox>("LanguageChoice");
            choices.ItemsSource=StudioLanguages.Names;
            choices.SelectionChanged+=delegate{
                if(localeUpdating||choices.SelectedIndex<0)return;
                language=StudioLanguages.Codes[choices.SelectedIndex];
                ApplyLocale();
            };
            Btn("Locale").Click+=delegate{
                if(LocaleOpen){EndLocale(false);return;}
                savedLanguage=language;
                HideNotice();Show("LocalePanel",true);
                Get<Grid>("Settings").IsEnabled=Get<Grid>("Report").IsEnabled=false;
                Btn("Editors").IsEnabled=false;
                choices.Focus();
            };
            Btn("SaveLocale").Click+=delegate{EndLocale(true);};
            Btn("Licenses").Click+=delegate{
                using(var reader=new StreamReader(Exporter.Resource("ThirdPartyNotices.txt"),Encoding.UTF8)){
                    var viewer=new TextBox{
                        IsReadOnly=true, Text=reader.ReadToEnd(), TextWrapping=TextWrapping.Wrap,
                        VerticalScrollBarVisibility=ScrollBarVisibility.Auto, Padding=new Thickness(18),
                        FontSize=14, FontFamily=new FontFamily("Consolas")
                    };
                    new Window{
                        Title="Vela · "+R("许可协议"), Owner=Window, Content=viewer,
                        WindowStartupLocation=WindowStartupLocation.CenterOwner,
                        Width=Math.Min(880,Window.ActualWidth), Height=Math.Min(650,Window.ActualHeight)
                    }.ShowDialog();
                }
            };
            Btn("CancelLocale").Click+=delegate{EndLocale(false);};
            Get<Grid>("LocalePanel").MouseDown+=(s,e)=>{if(e.OriginalSource==s)EndLocale(false);};
            ApplyLocale();
        }
        void EndLocale(bool save){
            if(!LocaleOpen)return;
            if(!save)language=savedLanguage;
            Show("LocalePanel",false);
            Get<Grid>("Settings").IsEnabled=Get<Grid>("Report").IsEnabled=true;
            Btn("Editors").IsEnabled=Get<Grid>("Report").Visibility!=Visibility.Visible;
            ApplyLocale();
            if(save)StoreLocale();
            Btn("Locale").Focus();
        }
        void ApplyLocale(){
            localeUpdating=true;
            try{
                Window.Language=XmlLanguage.GetLanguage(language);
                var version=typeof(MainForm).Assembly.GetName().Version.ToString(3);
                Label("AppVersion").Text="Vela  "+version;
                Window.Title=R("帆里朵")+" "+version+" · "+R("场景转换");
                foreach(var action in localized)action();
                var word=Label("Wordmark");
                bool cn=language.StartsWith("zh-");
                word.FontFamily=new FontFamily(cn?"Noto Serif SC, SimSun":"Georgia");
                word.FontSize=cn?104:113;
                int index=Array.IndexOf(StudioLanguages.Codes,language);
                Label("LanguageLabel").Text=StudioLanguages.Names[index];
                Get<ListBox>("LanguageChoice").SelectedIndex=index;
                Label("Count").Text=scanning?R("正在检测 Unity"):F("Unity  ·  {0} 个版本",installs.Length);
                CheckExisting();
                RefreshReport();
            }finally{localeUpdating=false;}
        }
    }
}
