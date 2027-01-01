// Load the built executable with an isolated profile. The editor is loopback-only.
// No tray, browser profile, LAN listener, hardware changes or paired credentials.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
static class Embedded {
    public static int Main(string[] args){
        var app=Assembly.Load(File.ReadAllBytes("dist\\ShellPanel.exe"));
        var flags=BindingFlags.Static|BindingFlags.Public|BindingFlags.NonPublic;
        var profile=Path.GetFullPath(args[0]);
        if(Directory.Exists(profile))return 99;
        app.GetType("Store").GetField("Root",flags).SetValue(null,profile);
        app.GetType("Program").GetMethod("Register",flags).Invoke(null,null);
        Func<string,object[],IDisposable> make=(name,parameters)=>(IDisposable)Activator.CreateInstance(
            app.GetType(name),BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,parameters,null);
        using(var state=make("MonitorState",new object[]{false}))
        using(var link=make("Link",new object[]{state}))
        using(var editor=make("Editor",new object[]{state,link})){
            var method=BindingFlags.NonPublic|BindingFlags.Instance;
            var type=link.GetType();
            var id=type.GetMethod("Identity",flags).Invoke(null,null);
            type.GetField("cert",method).SetValue(link,id);
            var qr=(string)type.GetMethod("Ticket",method).Invoke(link,new object[]{"10.0.0.1"});
            if(!qr.Contains("data:image/png;base64,iVBOR"))return 5;
            var raw=qr.Split(',')[1].Split('"')[0];
            File.WriteAllBytes(Path.Combine(profile,"sample.png"),Convert.FromBase64String(raw));
            type.GetMethod("Cancel").Invoke(link,null);
            var start=new ProcessStartInfo("node.exe","tests\\preview.cjs"){UseShellExecute=false};
            start.EnvironmentVariables["SP_TEST_URI"]=(string)editor.GetType().GetProperty("Url").GetValue(editor,null);
            using(var process=Process.Start(start)){process.WaitForExit();if(process.ExitCode!=0)return process.ExitCode;}
        }
        var setup=Assembly.Load(File.ReadAllBytes("dist\\ShellPanel-Setup.exe"));
        foreach(var pair in new[]{new[]{"ShellPanel.exe","dist\\ShellPanel.exe"},new[]{"VB-CABLE.zip","build\\deps\\cable.zip"}}){
            if(pair[0]=="VB-CABLE.zip" && setup.GetManifestResourceInfo(pair[0])==null)continue;
            using(var packed=setup.GetManifestResourceStream(pair[0]))
            using(var actual=File.OpenRead(pair[1])){
                if(packed==null||packed.Length!=actual.Length)return 3;
                for(int i=0;i<packed.Length;i++)if(packed.ReadByte()!=actual.ReadByte())return 4;
            }
        }
        Console.WriteLine("Setup embedded payloads match original bytes");
        return 0;
    }
}
