using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal sealed class Preset {
    public string name {get;set;}
    public string[][] slots {get;set;}
}
internal sealed class Settings {
    public Preset[] presets {get;set;}
    public string hotkey {get;set;}
    public bool voice {get;set;}
    public string device {get;set;}
    public int revision {get;set;}
    internal TalkShortcut Check(){
        if(presets==null || presets.Length<1 || presets.Length>12) throw new ArgumentException("请保留 1 至 12 套预设");
        var names=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach(var p in presets){
            if(p==null || String.IsNullOrWhiteSpace(p.name) || p.name.Length>20 ||
                Regex.IsMatch(p.name,@"[\p{Cc}<>]") || !names.Add(p.name=p.name.Trim()))
                throw new ArgumentException("预设名称需唯一，长度在 1 至 20 个字符之间");
            if(p.slots==null || p.slots.Length!=10) throw new ArgumentException("预设需要四个读数和六张图");
            for(int k=0;k<10;k++){
                var ids=p.slots[k];
                if(ids==null||ids.Length>(k<4?1:2)||ids.Distinct().Count()!=ids.Length||
                    ids.Any(id=>id==null||!Regex.IsMatch(id,@"\A[A-Z0-9_.:-]{1,64}\z")))
                    throw new ArgumentException("监控项目无效或重复");
            }
        }
        var binding=new TalkShortcut(hotkey);
        if(device==null || device.Length>128 || (voice&&String.IsNullOrWhiteSpace(device)))
            throw new ArgumentException("请选择音频输出设备");
        return binding;
    }
}
internal static class Store {
    public static string Root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"ShellPanel.Open","profile");
    public static string PathFor(string file){return Path.Combine(Root,file);}
    public static string Json(object o){return new JavaScriptSerializer().Serialize(o);}
    public static T Decode<T>(string json){return new JavaScriptSerializer {MaxJsonLength=65536,RecursionLimit=16}.Deserialize<T>(json);}
    public static void Put(string name,byte[] bytes){
        Directory.CreateDirectory(Root);
        string file=PathFor(name),tmp=file+"."+Guid.NewGuid().ToString("N");
        try{File.WriteAllBytes(tmp,bytes);if(File.Exists(file))File.Replace(tmp,file,null);else File.Move(tmp,file);}
        finally{if(File.Exists(tmp))File.Delete(tmp);}
    }
    public static long Now {get{return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();}}
}

internal sealed class MonitorState : IDisposable {
    readonly object gate=new object();
    readonly AutoResetEvent changed=new AutoResetEvent(false);
    internal void WaitForNextFrame(){changed.WaitOne(400);}
    Settings config;
    Sensor[] values=new Sensor[0];
    string[][] defaults;
    bool online;
    TalkShortcut shortcut=new TalkShortcut("F8");
    string captureLease;
    readonly System.Diagnostics.Stopwatch captureTime=new System.Diagnostics.Stopwatch();
    int lastId,talk;
    string phoneMic="off",phoneView="";
    // Empty means an older client that only sends microphone status.
    bool AllowsVoice {get{return phoneView==""||phoneView=="normal"||phoneView=="dedicated";}}
    AudioSink output;
    readonly System.Threading.Timer timer;
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    public MonitorState(bool start){
        if(File.Exists(Store.PathFor("settings.json"))){
            config=Store.Decode<Settings>(File.ReadAllText(Store.PathFor("settings.json")));shortcut=config.Check();
        }
        if(start) Poll();
        else Sample(new List<Sensor>());
        if(start)timer=new System.Threading.Timer(t=>Tick(),null,0,35);
    }
    internal void Poll(){
        List<Sensor> rows;
        try{rows=Sensors.Parse(Sensors.Read());}
        catch(Exception){rows=new List<Sensor>();}
        Sample(rows);
    }
    static Preset[] StarterPages(string[][] slots){
        var games=(string[][])slots.Clone();
        var cooling=(string[][])slots.Clone();
        games[4]=slots[8];games[8]=slots[4];
        games[5]=new[]{slots[4][0],slots[7][0]};
        cooling[5]=new[]{slots[2][0],slots[3][0]};
        cooling[6]=new[]{slots[0][0],slots[1][0]};
        cooling[8]=games[5];cooling[9]=new[]{slots[4][1],slots[7][1]};
        return new[]{new Preset{name="日常",slots=slots},new Preset{name="游戏",slots=games},
            new Preset{name="散热",slots=cooling}};
    }
    internal void Sample(List<Sensor> rows){
        lock(gate){
            online=rows.Count>0;
            defaults=Sensors.Recommend(rows);
            if(config==null||config.revision==0){
                config=new Settings{presets=StarterPages(defaults),hotkey="F8",voice=false,device="",revision=0};
            }
            var ids=new HashSet<string>(rows.Select(s=>s.id));
            foreach(string id in defaults.Concat(config.presets.SelectMany(p=>p.slots)).SelectMany(t=>t))
                if(ids.Add(id))rows.Add(Sensors.Placeholder(id));
            values=rows.ToArray();
        }
    }
    static string[] Devices(){try{return AudioSink.Devices();}catch{return new string[0];}}
    internal bool Save(Settings next){
        var nextShortcut=next.Check();
        if(next.voice && Devices().Count(n=>n==next.device)!=1) throw new ArgumentException("音频设备已断开或重名，请重新选择");
        lock(gate){
            if(config.revision!=next.revision)return false;
            next.revision=checked(next.revision+1);
            Store.Put("settings.json",Encoding.UTF8.GetBytes(Store.Json(next)));
            StopTalk();config=next;shortcut=nextShortcut;changed.Set();
            return true;
        }
    }
    string Mic {get{return config.voice?(talk>0?"live":"ready"):"off";}}
    public string State(Link link){
        bool paired=link.Paired,connected=link.Connected;
        string[] addresses=Link.Addresses(),devices=Devices();
        lock(gate){
            return Store.Json(new{at=Store.Now,online=online,sensors=values,defaults=defaults,presets=config.presets,
                revision=config.revision,paired=paired,connected=connected,phoneView=connected?phoneView:"",mic=active && config.voice ? phoneMic : "off",devices=devices,device=config.device,
                hotkey=config.hotkey,voice=config.voice,addresses=addresses});
        }
    }
    public string Frame(){
        lock(gate){
            // Only send readings that the user has chosen for the phone.
            var keys=new HashSet<string>(config.presets.SelectMany(p=>p.slots).SelectMany(a=>a));
            keys.Add("SVREFRATE");
            return Store.Json(new{at=Store.Now,online=online,sensors=values.Where(v=>keys.Contains(v.id)).ToArray(),
                presets=config.presets,displayStatus=true,mic=Mic,talk=talk});
        }
    }
    volatile bool active;
    public void SetConnection(bool connected){
        lock(gate){active=connected;phoneView="";phoneMic="off";shortcut.Reset();StopTalk();}
    }
    void StopTalk(){
        if(talk>0)changed.Set();
        if(phoneMic=="live")phoneMic="ready";
        talk=0;
        if(output!=null){try{output.Dispose();}catch{} output=null;}
    }
    bool Capturing(){
        if(captureLease==null)return false;
        if(captureTime.ElapsedMilliseconds<12000)return true;
        captureLease=null;
        shortcut.Reset();
        return false;
    }
    internal string BeginCapture(){
        lock(gate){
            if(Capturing())return null;
            StopTalk();
            shortcut.Reset();
            captureTime.Restart();
            captureLease=Guid.NewGuid().ToString("N");
            return captureLease;
        }
    }
    internal bool EndCapture(string lease){
        lock(gate){
            if(captureLease==null)return true;
            if(lease!=captureLease)return false;
            captureLease=null;
            captureTime.Reset();
            shortcut.Reset();
            return true;
        }
    }
    static bool KeyDown(Keys key){return (GetAsyncKeyState((int)key)&0x8000)!=0;}
    void Tick(){SampleShortcut(KeyDown);}
    internal void SampleShortcut(Func<Keys,bool> down){
        lock(gate){
            if(!active||!AllowsVoice||!config.voice||Capturing())return;
            if(phoneMic!="ready" && phoneMic!="live"){shortcut.Reset();return;}
            if(!shortcut.Update(down)){
                if(talk!=0)StopTalk();
                return;
            }
            if(talk==0&&phoneMic=="ready"){
                lastId=lastId==Int32.MaxValue?1:lastId+1;
                talk=lastId;
                changed.Set();
            }
        }
    }
    public void PhoneStatus(int status){
        lock(gate){
            if(!active)return;
            // Authenticated display reports are independent of microphone permissions.
            switch(status){
                case -5:phoneView="normal";break;
                case -6:phoneView="background";break;
                case -7:phoneView="dedicated";break;
                case -8:phoneView="standby";break;
                case -9:phoneView="locked";break;
            }
            if(!AllowsVoice){
                phoneMic="off";
                shortcut.Reset();
                StopTalk();
                return;
            }
            if(!config.voice){phoneMic="off";return;}
            if(status==-3||status==0){
                phoneMic=status==-3?"muted":"off";
                shortcut.Reset();
                if(talk!=0)StopTalk();
            }else if(status==-2)phoneMic="ready";
            else if(status==-4&&talk>0)phoneMic="live";
        }
    }
    public void Audio(int id,byte[] pcm){
        lock(gate){
            if(id==0||talk!=id||!active||!AllowsVoice||!config.voice)return;
            try{if(output==null)output=new AudioSink(config.device);output.Push(pcm);}
            catch{StopTalk();shortcut.Reset();}
        }
    }
    public void Dispose(){if(timer!=null)timer.Dispose();SetConnection(false);}
}
