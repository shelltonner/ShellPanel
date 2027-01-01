using System;
using System.IO;
using System.Windows.Forms;
using Microsoft.Win32;

internal static class LoginStartup {
    const string Run=@"Software\Microsoft\Windows\CurrentVersion\Run";
    const string Name="ShellPanel.Open";

    internal static string Command(string exe){
        if(String.IsNullOrWhiteSpace(exe)||exe.IndexOfAny(new[]{'"','\r','\n','\0'})>=0||!Path.IsPathRooted(exe))
            throw new ArgumentException("启动路径无效");
        return "\""+exe+"\" --tray";
    }
    // Only manage the exact command written by this copy of the application.
    internal static bool Owned(object existing,string command){
        if(existing==null)return false;
        if(!String.Equals(existing as string,command,StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("该启动项已被占用");
        return true;
    }
    static object Read(RegistryKey key){
        if(key==null||Array.FindIndex(key.GetValueNames(),n=>String.Equals(n,Name,StringComparison.OrdinalIgnoreCase))<0)
            return null;
        if(key.GetValueKind(Name)!=RegistryValueKind.String)
            throw new InvalidOperationException("该启动项已被占用");
        return key.GetValue(Name,null,RegistryValueOptions.DoNotExpandEnvironmentNames);
    }
    internal static bool Enabled(){
        using(var key=Registry.CurrentUser.OpenSubKey(Run))
            return Owned(Read(key),Command(Application.ExecutablePath));
    }
    internal static void Set(bool enable){
        string command=Command(Application.ExecutablePath);
        // Windows limits the command line stored in a Run value to 260 characters.
        if(enable&&command.Length>260)throw new PathTooLongException();
        using(var key=enable?Registry.CurrentUser.CreateSubKey(Run):Registry.CurrentUser.OpenSubKey(Run,true)){
            if(Owned(Read(key),command)==enable)return;
            if(enable)key.SetValue(Name,command,RegistryValueKind.String);
            else key.DeleteValue(Name);
            if(Owned(Read(key),command)!=enable)throw new IOException();
        }
    }
}
