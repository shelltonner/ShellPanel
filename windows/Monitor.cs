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
    public string talkMode {get;set;}
    public string modeHotkey {get;set;}
    public Dictionary<string,double> netMax {get;set;}
    public bool voice {get;set;}
    public string device {get;set;}
    public int revision {get;set;}
    public Dictionary<string,string> aliases {get;set;}
    public Dictionary<string,int> fanMax {get;set;}
    static bool ValidId(string id){
        return id!=null && Regex.IsMatch(id,@"\A[A-Z0-9_.:-]{1,64}\z");
    }
    internal TalkShortcut Check(int pageLimit=10){
        if(aliases==null)aliases=new Dictionary<string,string>();
        if(fanMax==null)fanMax=new Dictionary<string,int>();
        if(netMax==null)netMax=new Dictionary<string,double>();
        if(talkMode==null)talkMode="hold";
        if(talkMode!="hold" && talkMode!="toggle")throw new ArgumentException("请选择有效的语音模式");
        if(modeHotkey==null)modeHotkey="";
        if(modeHotkey.Length>0){
            new TalkShortcut(modeHotkey);
            if(modeHotkey==hotkey)throw new ArgumentException("切换模式和传音请使用不同的快捷键");
        }
        foreach(var max in netMax){
            if(!ValidId(max.Key) || !max.Key.StartsWith("SNIC",StringComparison.Ordinal) ||
                !max.Key.EndsWith("RATE",StringComparison.Ordinal) || !(max.Value>0 && max.Value<=1000000))
                throw new ArgumentException("网速上限须大于 0 且不超过 1000000 MB/s");
        }
        if(aliases.Count>512 || fanMax.Count>512 || netMax.Count>512)throw new ArgumentException("自定义监控项目过多");
        foreach(var key in aliases.Keys.ToArray()){
            string label=aliases[key];
            if(!ValidId(key) || String.IsNullOrWhiteSpace(label) || label.Trim().Length>20 ||
                Regex.IsMatch(label,@"[\p{Cc}\p{Cf}<>]"))
                throw new ArgumentException("监控名称需为 1 至 20 个字符，不能包含控制符或尖括号");
            aliases[key]=label.Trim();
        }
        foreach(var max in fanMax){
            if(!ValidId(max.Key)||!max.Key.StartsWith("F",StringComparison.Ordinal)||max.Value<1||max.Value>100000)
                throw new ArgumentException("风扇最高转速需为 1 至 100000 之间的整数");
        }
        if(presets==null || presets.Length<1 || presets.Length>pageLimit) throw new ArgumentException("请保留 1 至 10 套预设，旧版超出部分可以逐步删减");
        var names=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach(var p in presets){
            if(p==null || String.IsNullOrWhiteSpace(p.name) || p.name.Length>20 ||
                Regex.IsMatch(p.name,@"[\p{Cc}<>]") || !names.Add(p.name=p.name.Trim()))
                throw new ArgumentException("预设名称需唯一，长度在 1 至 20 个字符之间");
            if(p.slots==null || p.slots.Length!=10) throw new ArgumentException("预设需要四个读数和六张图");
            for(int k=0;k<10;k++){
                var ids=p.slots[k];
                if(ids==null||ids.Length>(k<4?1:2)||ids.Distinct().Count()!=ids.Length||
                    ids.Any(id=>!ValidId(id)))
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
    TalkShortcut modeShortcut;
    bool talkDown,modeDown;
    string captureLease;
    readonly System.Diagnostics.Stopwatch captureTime=new System.Diagnostics.Stopwatch();
    int lastId,talk;
    string phoneMic="off",phoneView="";
    // Empty means an older client that only sends microphone status.
    bool AllowsVoice {get{return phoneView==""||phoneView=="normal"||phoneView=="dedicated";}}
    AudioSink output;
    readonly System.Threading.Timer timer;
    readonly TalkInput input;
    SharedShortcut shared;
    string talkStatus="";
    int talkStart,talkDuration;
    bool receivedAudio;
    int TalkMs {get{return talk==0?talkDuration:Math.Max(0,unchecked(Environment.TickCount-talkStart));}}
    void ClearResult(){talkStatus="";talkDuration=0;receivedAudio=false;}
    IntPtr focus;
    bool disposed;
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
    public MonitorState(bool start){
        if(File.Exists(Store.PathFor("settings.json"))){
            config=Store.Decode<Settings>(File.ReadAllText(Store.PathFor("settings.json")));shortcut=config.Check(12);
            if(config.modeHotkey.Length>0)modeShortcut=new TalkShortcut(config.modeHotkey);
        }
        if(start) Poll();
        else Sample(new List<Sensor>());
        if(start){
            input=new TalkInput(this);
            timer=new System.Threading.Timer(t=>Tick(),null,0,35);
        }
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
        return new[]{new Preset{name="1",slots=slots},new Preset{name="2",slots=games},
            new Preset{name="3",slots=cooling}};
    }
    internal void Sample(List<Sensor> rows){
        lock(gate){
            online=rows.Count>0;
            defaults=Sensors.Recommend(rows);
            if(config==null||config.revision==0){
                config=new Settings{presets=StarterPages(defaults),hotkey="F8",voice=false,device="",revision=0,
                    aliases=new Dictionary<string,string>(),fanMax=new Dictionary<string,int>(),
                    netMax=new Dictionary<string,double>(),talkMode="hold",modeHotkey=""};
            }
            var ids=new HashSet<string>(rows.Select(s=>s.id));
            foreach(string id in defaults.Concat(config.presets.SelectMany(p=>p.slots)).SelectMany(t=>t))
                if(ids.Add(id))rows.Add(Sensors.Placeholder(id));
            values=rows.ToArray();
        }
    }
    static string[] Devices(){try{return AudioSink.Devices();}catch{return new string[0];}}
    internal bool Save(Settings next){
        // Previously saved 11/12-page collections can shrink without losing other pages.
        int limit;
        lock(gate){
            limit=Math.Max(10,config.presets.Length);
            // Older editors omit new properties. Only explicit empty values clear them.
            if(next.netMax==null)next.netMax=new Dictionary<string,double>(config.netMax);
            if(next.talkMode==null)next.talkMode=config.talkMode;
            if(next.modeHotkey==null)next.modeHotkey=config.modeHotkey;
            if(next.aliases==null)next.aliases=new Dictionary<string,string>(config.aliases);
            if(next.fanMax==null)next.fanMax=new Dictionary<string,int>(config.fanMax);
        }
        var nextShortcut=next.Check(limit);
        if(next.voice && Devices().Count(n=>n==next.device)!=1) throw new ArgumentException("音频设备已断开或重名，请重新选择");
        lock(gate){
            if(config.revision!=next.revision)return false;
            next.revision=checked(next.revision+1);
            byte[] payload=Encoding.UTF8.GetBytes(Store.Json(next));
            if(payload.Length>65536)throw new ArgumentException("预设数据过大，请精简自定义名称");
            // Keep the live snapshot detached from the editor's mutable draft.
            var committed=Store.Decode<Settings>(Encoding.UTF8.GetString(payload));
            Store.Put("settings.json",payload);
            ReleaseInput();ClearResult();config=committed;shortcut=nextShortcut;
            modeShortcut=committed.modeHotkey.Length==0?null:new TalkShortcut(committed.modeHotkey);
            changed.Set();
            return true;
        }
    }
    string Mic {get{return config.voice?(talk>0?"live":"ready"):"off";}}
    public string State(Link link){
        bool paired=link.Paired,connected=link.Connected;
        string[] addresses=Link.Addresses(),devices=Devices();
        lock(gate){
            return Store.Json(new{at=Store.Now,online=online,sensors=Sensors.Display(values,config.fanMax),defaults=defaults,presets=config.presets,
                aliases=config.aliases,fanMax=config.fanMax,netMax=config.netMax,level=Level,
                modeHotkey=config.modeHotkey,talkMode=config.talkMode,
                inputMode=!CanTalk()||focus==IntPtr.Zero?"off":shared!=null&&!shared.Failed?
                    (shared.Ready?"shared":"off"):input!=null&&input.Listening?"raw":"poll",
                talkStatus=active&&config.voice?talkStatus:"",talkMs=TalkMs,
                revision=config.revision,paired=paired,connected=connected,phoneView=connected?phoneView:"",mic=active && config.voice ? phoneMic : "off",devices=devices,device=config.device,
                hotkey=config.hotkey,voice=config.voice,addresses=addresses});
        }
    }
    public string Frame(){
        lock(gate){
            // Only send readings that the user has chosen for the phone.
            var keys=new HashSet<string>(config.presets.SelectMany(p=>p.slots).SelectMany(a=>a));
            keys.Add("SVREFRATE");
            var readings=Sensors.Display(values,config.fanMax).Where(v=>keys.Contains(v.id)).Select(v=>{
                string alias;
                double max;
                return new {id=v.id,label=config.aliases.TryGetValue(v.id,out alias)?alias:v.label,unit=v.unit,value=v.value,
                    maxRate=config.netMax.TryGetValue(v.id,out max)?(double?)max:null};
            }).ToArray();
            return Store.Json(new{desktopVersion="0.1.0-alpha.7",at=Store.Now,online=online,sensors=readings,
                presets=config.presets,displayStatus=true,voice=config.voice,mic=Mic,level=Level,talk=talk});
        }
    }
    volatile bool active;
    public void SetConnection(bool connected){
        lock(gate){active=connected;phoneView="";phoneMic="off";ReleaseInput();ClearResult();}
    }
    double peak;
    int sampleTick;
    double Level {
        get{return active && config.voice && talk>0 && phoneMic=="live" &&
            unchecked((uint)(Environment.TickCount-sampleTick))<500 ? peak : 0;}
    }
    internal static double Peak(byte[] pcm){
        int high=0;
        for(int i=0;i+1<pcm.Length;i+=2){
            int value=(short)(pcm[i] | (pcm[i+1]<<8));
            high=Math.Max(high,Math.Abs(value));
        }
        return high/32768.0;
    }
    void StopTalk(string cause="interrupted"){
        peak=0;
        if(talk>0){
            talkDuration=TalkMs;
            talkStatus=cause=="released"&&!receivedAudio?"short":cause;
            changed.Set();
        }
        if(phoneMic=="live")phoneMic="ready";
        talk=0;
        if(output!=null){try{output.Dispose();}catch{} output=null;}
    }
    bool Capturing(){
        if(captureLease==null)return false;
        if(captureTime.ElapsedMilliseconds<12000)return true;
        captureLease=null;
        ResetBindings();
        return false;
    }
    internal string BeginCapture(){
        lock(gate){
            if(Capturing())return null;
            ReleaseInput();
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
            ResetBindings();
            return true;
        }
    }
    static bool KeyDown(Keys key){return (GetAsyncKeyState((int)key)&0x8000)!=0;}
    bool CanTalk(){
        return !disposed && active && AllowsVoice && config.voice &&
               (phoneMic=="ready" || phoneMic=="live") && !Capturing();
    }
    void ReleaseInput(string cause="interrupted"){
        if(shared!=null){shared.Dispose();shared=null;}
        StopTalk(cause);
        ResetBindings();
        focus=IntPtr.Zero;
        if(input!=null && input.Listening)input.Enable(false);
    }
    internal void InterruptShortcut(){lock(gate)ReleaseInput();}
    void ResetBindings(){
        shortcut.Reset();
        if(modeShortcut!=null)modeShortcut.Reset();
        talkDown=modeDown=false;
    }
    void Listen(){
        shortcut.Listen(KeyDown);
        if(modeShortcut!=null)modeShortcut.Listen(KeyDown);
        talkDown=modeDown=false;
    }
    void SwitchMode(){
        // Stop first, including on a disk error. A mode switch must not start
        // speech or allow a key held through the switch to trigger again.
        ReleaseInput();
        try{
            var next=Store.Decode<Settings>(Store.Json(config));
            next.talkMode=Toggle?"hold":"toggle";
            next.revision=checked(next.revision+1);
            byte[] payload=Encoding.UTF8.GetBytes(Store.Json(next));
            if(payload.Length>65536)throw new InvalidOperationException();
            Store.Put("settings.json",payload);
            config=next;
            ClearResult();
            changed.Set();
        }catch(Exception ex){
            if(!(ex is IOException || ex is UnauthorizedAccessException || ex is System.Security.SecurityException ||
                 ex is OverflowException || ex is InvalidOperationException || ex is ArgumentException))throw;
            talkStatus="modeError";
        }
    }
    bool Toggle {get{return config.talkMode=="toggle";}}
    void ApplyShortcut(bool held,int taps,bool switchMode){
        if(switchMode){SwitchMode();return;}
        if(Toggle){
            if(taps==0)return;
            if(talk!=0){StopTalk("released");return;}
            if(taps!=1)return; // A double tap within one tick must not latch recording.
        }else if(!held){
            if(talk!=0)StopTalk("released");
            return;
        }
        if(talk==0&&phoneMic=="ready"){
            lastId=lastId==Int32.MaxValue?1:lastId+1;
            receivedAudio=false;
            talkStart=Environment.TickCount;
            talkStatus="pressed";
            talk=lastId;
            changed.Set();
        }
    }
    void SampleBindings(bool speech,bool mode){
        int taps=speech&&!talkDown?1:0;
        bool switchMode=mode&&!modeDown;
        talkDown=speech;modeDown=mode;
        ApplyShortcut(speech,taps,switchMode);
    }
    internal bool CheckFocus(IntPtr current){
        if(current==IntPtr.Zero || (!Toggle && focus!=IntPtr.Zero && focus!=current)){
            ReleaseInput();
            return false;
        }
        return true;
    }
    void Tick(){
        lock(gate){
            if(!CanTalk()){
                if(focus!=IntPtr.Zero)ReleaseInput();
                return;
            }
            IntPtr current=input.Foreground(Toggle);
            if(!CheckFocus(current))return;
            if(focus==IntPtr.Zero){
                focus=current;
                // Use one input source at a time to avoid processing a tap twice.
                if(input.Enable(true))Listen();
                shared=new SharedShortcut(config.hotkey,KeyDown,config.modeHotkey);
                shared.Start();
            }
            if(shared!=null && !shared.Failed){
                if(shared.Interrupted(Environment.TickCount)){ReleaseInput();return;}
                if(shared.Ready)ApplyShortcut(shared.Pressed,shared.TakeTaps(),shared.TakeSwitch());
                return;
            }
            if(shared!=null){
                shared.Dispose();shared=null;
                StopTalk();Listen();
                return;
            }
            if(input.Listening){
                int now=Environment.TickCount;
                SampleBindings(shortcut.StillHeld(KeyDown,now),modeShortcut!=null && modeShortcut.StillHeld(KeyDown,now));
            }else SampleBindings(shortcut.Update(KeyDown),modeShortcut!=null && modeShortcut.Update(KeyDown));
        }
    }
    internal void PhysicalShortcut(Keys key,bool pressed){
        lock(gate){
            if(!CanTalk() || shared!=null || input==null || !input.Listening ||
               (!shortcut.Accepts(key) && (modeShortcut==null || !modeShortcut.Accepts(key))))return;
            if(focus==IntPtr.Zero || !CheckFocus(input.Foreground(Toggle)))return;
            int now=Environment.TickCount;
            SampleBindings(shortcut.PhysicalKey(key,pressed,now),modeShortcut!=null && modeShortcut.PhysicalKey(key,pressed,now));
        }
    }
    internal void SampleShortcut(Func<Keys,bool> down){
        lock(gate){
            if(!CanTalk()){ResetBindings();return;}
            SampleBindings(shortcut.Update(down),modeShortcut!=null && modeShortcut.Update(down));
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
                ReleaseInput();
                return;
            }
            if(!config.voice){phoneMic="off";return;}
            if(status==-3||status==0){
                phoneMic=status==-3?"muted":"off";
                ReleaseInput();
            }else if(status==-2)phoneMic="ready";
            else if(status==-4&&talk>0){
                phoneMic="live";
                if(!receivedAudio)talkStatus="capturing";
            }
        }
    }
    public void Audio(int id,byte[] pcm){
        lock(gate){
            if(id==0||talk!=id||!active||!AllowsVoice||!config.voice)return;
            try{if(output==null)output=new AudioSink(config.device);output.Push(pcm);
                receivedAudio=true;talkStatus="audio";
                peak=Peak(pcm);sampleTick=Environment.TickCount;}
            catch{ReleaseInput("outputError");}
        }
    }
    public void Dispose(){
        if(timer!=null)timer.Dispose();
        lock(gate){disposed=true;SetConnection(false);}
        if(input!=null)input.Dispose();
    }
}
