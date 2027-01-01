using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("ShellPanel")]
[assembly: AssemblyProduct("ShellPanel")]
[assembly: AssemblyVersion("0.1.0.1")]
[assembly: AssemblyInformationalVersion("0.1.0-alpha.1")]

internal static class Program {
    internal static void Register(){
        AppDomain.CurrentDomain.AssemblyResolve+=(o,e)=>{
            if(new AssemblyName(e.Name).Name!="QRCoder")return null;
            using(var input=Assembly.GetExecutingAssembly().GetManifestResourceStream("QRCoder.dll"))
            using(var ms=new MemoryStream()){input.CopyTo(ms);return Assembly.Load(ms.ToArray());}
        };
    }
    static void Open(Editor editor){
        try{Process.Start(new ProcessStartInfo(editor.Url){UseShellExecute=true});}
        catch{MessageBox.Show("请先设置默认浏览器，再从托盘打开编辑器。","ShellPanel");}
    }
    [STAThread] static void Main(){
        Register();
        Application.EnableVisualStyles();
        bool first;
        using(var single=new Mutex(true,@"Local\ShellPanel.Open.Desktop",out first)){
            if(!first){MessageBox.Show("ShellPanel 已在运行。双击系统托盘图标打开编辑器。","ShellPanel");return;}
            try{
                using(var state=new MonitorState(true))
                using(var link=new Link(state))
                using(var editor=new Editor(state,link))
                using(var menu=new ContextMenuStrip())
                using(var icon=new NotifyIcon())
                using(var refresh=new System.Windows.Forms.Timer()){
                    menu.Items.Add("打开预设编辑器",null,(o,e)=>Open(editor));
                    menu.Items.Add("暂停连接并退出",null,(o,e)=>Application.Exit());
                    icon.Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath)??SystemIcons.Application;
                    icon.ContextMenuStrip=menu;
                    icon.Text="ShellPanel · 0.1.0-alpha.1";
                    icon.DoubleClick+=(o,e)=>Open(editor);icon.Visible=true;
                    int ticks=0;
                    refresh.Interval=500;refresh.Tick+=(o,e)=>{
                        state.Poll();
                        if(++ticks%6==0)link.Refresh();
                    };
                    refresh.Start();
                    Open(editor);
                    try{Application.Run();}finally{icon.Visible=false;}
                }
            }catch(Exception){
                MessageBox.Show("无法启动。请检查本机权限及本地配置目录。个人设置不会被自动重置。\n"+Store.Root,"ShellPanel");
            }
        }
    }
}
