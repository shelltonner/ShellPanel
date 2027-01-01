using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Windows.Forms;

[assembly: AssemblyTitle("ShellPanel Setup")]
[assembly: AssemblyVersion("0.1.0.6")]
internal sealed class Setup : Form {
    readonly CheckBox cable=new CheckBox();
    readonly Button install=new Button();
    readonly string folder=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Programs","ShellPanel.Open");
    readonly Color white=Color.FromArgb(235,240,248);
    readonly Color gray=Color.FromArgb(168,179,196);
    readonly Color blue=Color.FromArgb(103,180,255);
    void TextAt(string text,int y,int size,int h,Color color){
        var l=new Label{Text=text,Location=new Point(28,y),Size=new Size(530,h),Font=new Font("Microsoft YaHei UI",size),ForeColor=color};
        Controls.Add(l);
    }
    public Setup(){
        Text="安装 ShellPanel";BackColor=Color.FromArgb(21,24,30);ForeColor=white;
        Font=new Font("Microsoft YaHei UI",10);ClientSize=new Size(586,436);
        FormBorderStyle=FormBorderStyle.FixedDialog;MaximizeBox=false;StartPosition=FormStartPosition.CenterScreen;
        TextAt("ShellPanel",24,23,48,white);
        TextAt("0.1.0-alpha.6   /   Windows 预览版",76,10,26,blue);
        TextAt("仅安装到当前账户，并在开始菜单添加快捷方式。请另外安装 AIDA64，游戏帧率需要 RTSS。已有私人版不会被替换。",115,10,54,gray);
        if(Assembly.GetExecutingAssembly().GetManifestResourceInfo("VB-CABLE.zip")==null)cable.Enabled=false;
        cable.Text="同时启动 VB-CABLE 标准版安装向导（可选）";cable.Location=new Point(30,177);
        cable.Size=new Size(520,34);Controls.Add(cable);
        if(!cable.Enabled)cable.Text="精简包未附驱动，可从下方原厂网站获取";
        TextAt("仅使用监控或已有回环设备时可以跳过。驱动安装需要管理员权限，完成后需重启。卸载 ShellPanel 时会保留音频设备。",218,10,52,gray);
        TextAt("VB-CABLE 由 VB-Audio 提供，采用 Donationware 捐助模式。专业用途请按原厂条款购买许可。",276,10,50,gray);
        var url=new LinkLabel{Text="www.vb-cable.com  ·  原厂说明与捐助",LinkColor=blue,AutoSize=true,Location=new Point(30,329)};
        url.LinkClicked+=(s,e)=>Process.Start("https://www.vb-cable.com/");Controls.Add(url);
        install.Text="安装并打开";install.Location=new Point(395,368);install.Size=new Size(157,43);
        install.BackColor=blue;install.ForeColor=BackColor;install.FlatStyle=FlatStyle.Flat;install.FlatAppearance.BorderSize=0;
        install.Click+=(s,e)=>StartInstall();Controls.Add(install);
        var close=new Button{Text="取消",Location=new Point(270,368),Size=new Size(110,43),FlatStyle=FlatStyle.Flat};
        close.Click+=(s,e)=>Close();Controls.Add(close);
    }
    static Stream Package(string name){return Assembly.GetExecutingAssembly().GetManifestResourceStream(name);}
    void StartInstall(){
        install.Enabled=false;
        try{
            Directory.CreateDirectory(folder);
            var app=Path.Combine(folder,"ShellPanel.exe");
            var tmp=app+"."+Guid.NewGuid().ToString("N");
            using(var src=Package("ShellPanel.exe"))
            using(var dst=File.Create(tmp))src.CopyTo(dst);
            if(File.Exists(app))File.Replace(tmp,app,null);else File.Move(tmp,app);
            using(var stream=Package("Notices.zip"))
            using(var zip=new ZipArchive(stream,ZipArchiveMode.Read)){
                var dir=Path.Combine(folder,"Licenses");Directory.CreateDirectory(dir);
                foreach(var file in zip.Entries)if(file.Name.Length>0)file.ExtractToFile(Path.Combine(dir,file.Name),true);
            }
            dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            var path=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs),"ShellPanel Open.lnk");
            dynamic shortcut=shell.CreateShortcut(path);
            shortcut.TargetPath=app;shortcut.WorkingDirectory=folder;shortcut.Save();
            if(cable.Checked){
                bool found=false;
                try{found=Array.Exists(AudioSink.Devices(),s=>s.IndexOf("CABLE Input",StringComparison.OrdinalIgnoreCase)>=0);}catch{}
                if(found)cable.Checked=MessageBox.Show("检测到 CABLE Input。重新运行原厂向导可能会卸载现有设备。仍要打开向导吗？",Text,MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)==DialogResult.Yes;
            }
            if(cable.Checked){
                try{
                    var dir=Path.Combine(folder,"VB-CABLE-"+Guid.NewGuid().ToString("N"));
                    using(var stream=Package("VB-CABLE.zip"))
                    using(var zip=new ZipArchive(stream,ZipArchiveMode.Read))zip.ExtractToDirectory(dir);
                    var exe=Environment.Is64BitOperatingSystem?"VBCABLE_Setup_x64.exe":"VBCABLE_Setup.exe";
                    Process.Start(new ProcessStartInfo(Path.Combine(dir,exe)){WorkingDirectory=dir,UseShellExecute=true,Verb="runas"});
                }catch{MessageBox.Show("驱动安装未启动。可稍后到 VB-Audio 官网安装，监控功能仍可使用。",Text);}
            }
            Process.Start(app);Close();
        }catch{
            MessageBox.Show("安装未完成。请退出已运行的开源预览版，并检查当前账户的写入权限。",Text);
            install.Enabled=true;
        }
    }
    [STAThread]static void Main(){Application.EnableVisualStyles();Application.Run(new Setup());}
}
