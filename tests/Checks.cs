using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Net.Security;
using System.Reflection;
using System.Security.Authentication;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal static class Checks {
    static int count;
    static void Check(bool test,string msg){if(!test)throw new Exception(msg);count++;}
    static void Invalid(Action action){try{action();}catch(ArgumentException){count++;return;}throw new Exception("Expected rejection: "+action.Method.Name);}
    const BindingFlags Private=BindingFlags.NonPublic|BindingFlags.Instance;
    static FieldInfo Field(string name){return typeof(Link).GetField(name,Private);}
    static string Exchange(Link link,string command,bool frame,bool revoke,MonitorState state=null,bool badStatus=false){
        var test=new TcpListener(IPAddress.Loopback,0);test.Start();
        var accepted=new ManualResetEvent(false);
        ThreadPool.QueueUserWorkItem(_=>{
            using(var peer=test.AcceptTcpClient()){
                accepted.Set();
                try{link.Serve(peer,null);}catch(IOException){}catch(ObjectDisposedException){}catch(SocketException){}
            }
        });
        using(var client=new TcpClient()){
            client.Connect((IPEndPoint)test.LocalEndpoint);accepted.WaitOne();test.Stop();
            client.ReceiveTimeout=4000;
            var ident=(System.Security.Cryptography.X509Certificates.X509Certificate2)Field("cert").GetValue(link);
            using(var tls=new SslStream(client.GetStream(),false,(s,c,h,e)=>c.GetRawCertData().SequenceEqual(ident.RawData))){
                tls.AuthenticateAsClient("ShellPanel",null,SslProtocols.Tls12,false);
                var bytes=Encoding.ASCII.GetBytes(command+"\n");tls.Write(bytes,0,bytes.Length);
                var input=new StreamReader(tls,Encoding.UTF8);
                string response=input.ReadLine();
                if(frame){
                    string json=input.ReadLine();
                    Check(json.Contains("\"presets\"")&&json.Contains("\"talk\":0")&&!json.Contains("TOTHER"),"frame data minimization");
                    Check(json.Contains("\"desktopVersion\":\"0.1.0-alpha.7\""),"authenticated phone receives desktop version");
                    Check(json.Contains("\"displayStatus\":true")&&!json.Contains("\"phoneView\""),"report support, keep editor state private");
                    if(state!=null){
                        Check(state.State(link).Contains("\"phoneView\":\"\""),"authenticated legacy client has no display report");
                        if(badStatus){
                            byte[] invalid=BitConverter.GetBytes(IPAddress.HostToNetworkOrder(-10));
                            tls.Write(invalid,0,invalid.Length);
                            Check(SpinWait.SpinUntil(()=>!((TcpClient)Field("current").GetValue(link)).Connected,2300),
                                "unknown status closes the transport");
                            return response;
                        }
                    }
                    foreach(int ack in new[]{0,-2,-3,-4}) {
                        byte[] bytesAck=BitConverter.GetBytes(IPAddress.HostToNetworkOrder(ack));
                        tls.Write(bytesAck,0,bytesAck.Length);
                    }
                    if(state!=null){
                        foreach(var display in new Dictionary<int,string>{{-5,"normal"},{-6,"background"},{-7,"dedicated"},{-8,"standby"},{-9,"locked"}}){
                            byte[] report=BitConverter.GetBytes(IPAddress.HostToNetworkOrder(display.Key));
                            tls.Write(report,0,report.Length);
                            Check(SpinWait.SpinUntil(()=>state.State(link).Contains("\"phoneView\":\""+display.Value+"\""),2000),
                                  "authenticated view "+display.Value);
                            Check(link.Connected&&state.State(link).Contains("\"connected\":true"),"report retains connection");
                        }
                    }
                    if(revoke){
                        tls.Write(new byte[]{255,255,255,255},0,4);
                        Check(SpinWait.SpinUntil(()=>!link.Paired,2000),"remote revoke");
                    }
                }
                return response;
            }
        }
    }
    static string Call(Editor editor,string route,int status,string body=null,bool auth=true){
        var uri=new Uri(editor.Url);
        var req=(HttpWebRequest)WebRequest.Create(new Uri(uri,route));
        req.Proxy=null;req.Timeout=5000;req.KeepAlive=false;
        if(auth)req.Headers.Add("X-SP",uri.Fragment.Substring(1));
        if(body!=null){
            byte[] bytes=Encoding.UTF8.GetBytes(body);req.Method="POST";req.ContentType="application/json";
            req.ContentLength=bytes.Length;req.ServicePoint.Expect100Continue=false;
            using(var dest=req.GetRequestStream())dest.Write(bytes,0,bytes.Length);
        }
        HttpWebResponse response;
        try{response=(HttpWebResponse)req.GetResponse();}
        catch(WebException ex){if(ex.Response==null)throw;response=(HttpWebResponse)ex.Response;}
        using(response){
            Check((int)response.StatusCode==status,"HTTP "+route+" "+response.StatusCode);
            using(var reader=new StreamReader(response.GetResponseStream()))return reader.ReadToEnd();
        }
    }
    static int Main(string[] args){try{Run(args);return 0;}catch(Exception ex){Console.Error.WriteLine("Checks before error: "+count);for(;ex!=null;ex=ex.InnerException)Console.Error.WriteLine(ex.GetType().Name+" "+ex.Message);return 1;}}

    static void ShortcutChecks() {
        foreach(var input in new[]{"",null,"A+B","+A","Ctrl++V","Alt+Ctrl+T","Ctrl+Ctrl+V","Ctrl","Shift+",
            "F0","F25","Escape","Meta+A","Space+Tab","Ctrl+Alt+Delete","Ctrl+Shift+Alt+Delete","Alt+F4",
            "Ctrl+Alt+F4","Alt+Tab","Win+L","Shift+Win+L","ControlKey","a","A\n","Control+A","0x41"})
            Invalid(()=>new TalkShortcut(input));
        var pressed=new HashSet<Keys>();
        Func<Keys,bool> down=pressed.Contains;
        foreach(var pair in new Dictionary<string,Keys>{
            {"F8",Keys.F8},{"A",Keys.A},{"V",Keys.V},{"F24",Keys.F24},{"Space",Keys.Space},
            {"0",Keys.D0},{"9",Keys.D9},{"Num9",Keys.NumPad9},{"Minus",Keys.OemMinus},
            {"PageDown",Keys.PageDown},{"Backquote",Keys.Oemtilde},{"NumAdd",Keys.Add}
        }) {
            var key=new TalkShortcut(pair.Key);
            pressed.Clear();key.Update(down);pressed.Add(pair.Value);
            Check(key.Update(down),"main key "+pair.Key);
            pressed.Add(Keys.ControlKey);
            Check(!key.Update(down),"extra modifier stops "+pair.Key);
            pressed.Remove(Keys.ControlKey);
            Check(!key.Update(down),"no implicit resume "+pair.Key);
        }
        var combo=new TalkShortcut("Ctrl+Shift+V");
        pressed.Clear();pressed.Add(Keys.ControlKey);pressed.Add(Keys.ShiftKey);
        Check(!combo.Update(down),"modifiers alone");
        pressed.Add(Keys.V);
        Check(combo.Update(down)&&combo.Update(down),"held combo");
        pressed.Remove(Keys.ShiftKey);
        Check(!combo.Update(down),"release modifier");
        pressed.Add(Keys.ShiftKey);
        Check(!combo.Update(down),"do not resume before main key is released");
        pressed.Remove(Keys.V);combo.Update(down);pressed.Add(Keys.V);
        Check(combo.Update(down),"next press");
        combo.Reset();
        Check(!combo.Update(down),"no held key activation at startup");
        var win=new TalkShortcut("Ctrl+Alt+Shift+Win+F16");
        pressed.Clear();win.Update(down);
        pressed.UnionWith(new[]{Keys.ControlKey,Keys.Menu,Keys.ShiftKey,Keys.RWin,Keys.F16});
        Check(win.Update(down),"right Windows modifier");
        pressed.Remove(Keys.F16);Check(!win.Update(down),"main released");
    }

    static void RawShortcutChecks(){
        var combo=new TalkShortcut("Ctrl+A");
        Func<Keys,bool> consumed=k=>false;
        combo.Listen(consumed);
        Check(!combo.Accepts(Keys.B)&&combo.Accepts(Keys.ControlKey)&&combo.Accepts(Keys.A),
            "physical detector filters to selected key and modifiers");
        Check(!combo.PhysicalKey(Keys.LControlKey,true,1),"modifier alone stays quiet");
        Check(combo.PhysicalKey(Keys.A,true,2),"shared chord works with async state suppressed");
        Check(combo.StillHeld(consumed,1200),"do not lose consumed chord before initial repeat");
        Check(combo.PhysicalKey(Keys.A,true,1300)&&combo.StillHeld(consumed,2800),"physical repeat renews hold");
        Check(!combo.PhysicalKey(Keys.A,false,2900),"physical break immediately stops");
        Check(combo.PhysicalKey(Keys.A,true,3000),"next main press with retained Ctrl");
        Check(!combo.PhysicalKey(Keys.ControlKey,false,3001),"release modifier immediately");
        Check(!combo.PhysicalKey(Keys.ControlKey,true,3002)&&!combo.PhysicalKey(Keys.A,true,3003),
              "no auto restart on modifier return or typematic");
        combo.PhysicalKey(Keys.A,false,3004);
        Check(combo.PhysicalKey(Keys.A,true,3005),"physical re-press");
        Check(!combo.StillHeld(consumed,4900),"missed break watchdog");
        Check(!combo.PhysicalKey(Keys.A,true,5000),"late repeat cannot restart speech");
        combo.Listen(k=>k==Keys.ControlKey || k==Keys.A);
        Check(!combo.PhysicalKey(Keys.A,true,5001),"held key at registration");
        combo.PhysicalKey(Keys.A,false,5002);
        Check(combo.PhysicalKey(Keys.A,true,5003),"press after initial release");
        Check(!combo.PhysicalKey(Keys.RWin,true,5004),"extra modifier stops immediately");
        combo.Reset();
        Check(!combo.StillHeld(consumed,5005)&&!combo.PhysicalKey(Keys.A,true,5006),"interrupt clears all remembered state");
        var key=new TalkShortcut("F8");
        key.Listen(consumed);
        Check(key.PhysicalKey(Keys.F8,true,Int32.MaxValue-100),"physical single key");
        Check(key.StillHeld(consumed,Int32.MinValue+100),"watchdog clock wraps");
        Check(!key.StillHeld(consumed,Int32.MinValue+1800),"watchdog timeout after clock wrap");
        key.Listen(consumed);
        Check(key.PhysicalKey(Keys.F8,true,5001)&&key.StillHeld(k=>k==Keys.F8,13000),"normal non-repeating key");
        Check(!key.PhysicalKey(Keys.F8,false,13001),"physical single key release");
    }
    static void SharedChecks(){
        Func<Keys,bool> hidden=k=>false;
        using(var shared=new SharedShortcut("Ctrl+A",hidden)){
            int t=Environment.TickCount;
            shared.Feed(Keys.LControlKey,0,t,t);
            shared.Feed(Keys.A,0,t,t);
            Check(!shared.Pressed,"unarmed filter is inert");
            shared.Begin(t);
            shared.Feed(Keys.LControlKey,0,t,t);
            shared.Feed(Keys.B,0,t,t);
            shared.Feed(Keys.A,0x10,t,t);
            Check(!shared.Pressed,"other key and software playback cannot begin speech");
            shared.Feed(Keys.A,0,t,t);
            Check(shared.Pressed,"shared shortcut before downstream suppression");
            shared.Feed(Keys.A,0x90,t,t);
            Check(shared.Pressed,"software replay does not impersonate a physical release");
            for(int i=1;i<=50;i++){
                // A dictation overlay consumes A. Neither raw nor async reports it.
                shared.Feed(Keys.A,0,t+100*i,t+100*i);
                shared.Refresh(t+100*i);
            }
            Check(shared.PressedAt(t+5000),"five second press persists while raw and async remain quiet");
            shared.Refresh(Environment.TickCount);
            Check(!shared.Pressed,"out of order time fails closed");
            shared.Feed(Keys.A,0x80,t,t);
            shared.Feed(Keys.RControlKey,0,t,t);
            shared.Feed(Keys.A,0,t,t);
            Check(shared.Pressed,"fresh press after silence");
            shared.Feed(Keys.RControlKey,0x80,t,t);
            Check(!shared.Pressed,"release of first modifier ends talk");
            shared.Feed(Keys.RControlKey,0,t,t);
            shared.Feed(Keys.A,0,t,t);
            Check(!shared.Pressed,"holding the main key cannot rearm");
            shared.Feed(Keys.A,0x80,t,t);
            shared.Feed(Keys.A,0,t,t);
            Check(shared.Pressed,"main key after release");
            shared.Feed(Keys.A,0x80,t,t);
            Check(!shared.Pressed,"main release ends shared session");
            shared.Feed(Keys.A,0,t-600,t);
            Check(!shared.Pressed,"stale event cannot arm");
            shared.Dispose();
            shared.Feed(Keys.A,0,t,t);
            Check(!shared.Ready&&!shared.Pressed,"dispose cuts off queued events");
        }
        using(var shared=new SharedShortcut("Ctrl+A",k=>k==Keys.A||k==Keys.ControlKey)){
            int t=Environment.TickCount;
            shared.Begin(t);
            shared.Feed(Keys.A,0,t,t);
            Check(!shared.Pressed,"no held shortcut on attach");
            shared.Feed(Keys.A,0x80,t,t);
            shared.Feed(Keys.A,0,t,t);
            Check(shared.Pressed,"fresh main after attach");
            shared.Feed(Keys.LShiftKey,0,t,t);
            Check(!shared.Pressed,"unexpected modifier is not the configured shortcut");
        }
    }
    static void VerifyCapture(Editor editor,MonitorState state) {
        // Simulate a ready phone and a held key without opening any audio devices.
        var config=(Settings)typeof(MonitorState).GetField("config",Private).GetValue(state);
        config.voice=true;
        state.SetConnection(true);
        state.PhoneStatus(-2);
        Func<Keys,bool> none=k=>false, f8=k=>k==Keys.F8;
        state.SampleShortcut(none);state.SampleShortcut(f8);
        Check(state.Frame().Contains("\"mic\":\"live\""),"simulate active key");
        Check(Call(editor,"/api/state",200).Contains("\"talkStatus\":\"pressed\""),"editor reports key received");
        state.PhoneStatus(-4);
        Check(Call(editor,"/api/state",200).Contains("\"talkStatus\":\"capturing\""),"phone acknowledged capture");
        Check(!state.Frame().Contains("talkStatus")&&!state.Frame().Contains("talkMs"),"diagnostics stay on the editor");
        state.SampleShortcut(none);
        Check(Call(editor,"/api/state",200).Contains("\"talkStatus\":\"short\""),"released before audio");
        state.SampleShortcut(f8);
        Call(editor,"/api/hotkey-capture",403,"",false);
        var response=Call(editor,"/api/hotkey-capture",200,"{}");
        string lease=Store.Decode<Dictionary<string,object>>(response)["lease"] as string;
        Check(!String.IsNullOrEmpty(lease)&&state.Frame().Contains("\"talk\":0"),"recording interrupts talk");
        Call(editor,"/api/hotkey-capture",409,"{}");
        Call(editor,"/api/hotkey-release",409,"{\"lease\":\"unrelated\"}");
        Call(editor,"/api/hotkey-release",400,"{}");
        state.SampleShortcut(none);state.SampleShortcut(f8);
        Check(state.Frame().Contains("\"talk\":0"),"old binding suppressed");
        Call(editor,"/api/hotkey-release",200,Store.Json(new{lease=lease}));
        state.SampleShortcut(f8);
        Check(state.Frame().Contains("\"talk\":0"),"recorded key still held");
        state.SampleShortcut(none);state.SampleShortcut(f8);
        Check(state.Frame().Contains("\"mic\":\"live\""),"re-armed after release");
        state.PhoneStatus(-3);state.PhoneStatus(-2);state.SampleShortcut(f8);
        Check(state.Frame().Contains("\"talk\":0"),"mute stops and requires a fresh press");
        state.SampleShortcut(none);state.SampleShortcut(f8);
        state.InterruptShortcut();
        Check(state.Frame().Contains("\"talk\":0"),"focus loss or session lock stops speech");
        Check(Call(editor,"/api/state",200).Contains("\"talkStatus\":\"interrupted\""),"interruption remains visible");
        state.SampleShortcut(f8);
        Check(state.Frame().Contains("\"talk\":0"),"no held key activation after interruption");
        state.SampleShortcut(none);state.SampleShortcut(f8);
        Check(state.Frame().Contains("\"mic\":\"live\""),"fresh key after focus returns");
        state.SetConnection(false);
        Check(state.Frame().Contains("\"talk\":0")&&state.Frame().Contains("\"level\":0"),"disconnect clears speech and measured level");
        Check(Call(editor,"/api/state",200).Contains("\"talkStatus\":\"\""),"disconnect clears last result");
        config.voice=false;
    }
    static void LoginChecks(){
        Check(Program.InTray(new[]{"--tray"})&&!Program.InTray(new string[0])&&
            !Program.InTray(new[]{"--tray","unexpected"})&&!Program.InTray(new[]{"tray"}),"exact startup option");
        string app=@"C:\User Space\显示器\ShellPanel.exe";
        string command=LoginStartup.Command(app);
        Check(command=="\""+app+"\" --tray","quote the entire path for tray startup");
        Check(!LoginStartup.Owned(null,command),"default off");
        Check(LoginStartup.Owned(command,command)&&LoginStartup.Owned(command.ToUpperInvariant(),command),"current installation owns its command");
        foreach(object value in new object[]{@"C:\Other\ShellPanel.exe --tray",command+" --extra",
                "\""+app+"\"", "", 42, new byte[]{1,2}}){
            bool rejected=false;
            try{LoginStartup.Owned(value,command);}catch(InvalidOperationException){rejected=true;}
            Check(rejected,"foreign value preserved");
        }
        Invalid(()=>LoginStartup.Command("relative.exe"));
        Invalid(()=>LoginStartup.Command(app+"\" --other"));
    }

    static void VerifyView(MonitorState state){
        var cfg=(Settings)typeof(MonitorState).GetField("config",Private).GetValue(state);
        cfg.voice=true;
        Func<Keys,bool> release=k=>false, held=k=>k==Keys.F8;
        state.SetConnection(true);
        state.PhoneStatus(-2);
        state.SampleShortcut(release);state.SampleShortcut(held);
        Check(state.Frame().Contains("\"mic\":\"live\""),"older phone supports voice without display reports");
        state.PhoneStatus(-5);
        Check(state.Frame().Contains("\"mic\":\"live\""),"repeated foreground report preserves active speech");
        foreach(int dim in new[]{-6,-8,-9}){
            state.PhoneStatus(dim);
            Check(state.Frame().Contains("\"talk\":0"),"inactive display stops speech "+dim);
            state.PhoneStatus(-2);state.PhoneStatus(-4);
            state.SampleShortcut(release);state.SampleShortcut(held);
            Check(state.Frame().Contains("\"talk\":0"),"late acknowledgements blocked "+dim);
            state.PhoneStatus(-7);
            state.SampleShortcut(release);state.SampleShortcut(held);
            Check(state.Frame().Contains("\"talk\":0"),"visible display requires a new ready ack");
            state.PhoneStatus(-2);state.SampleShortcut(held);
            Check(state.Frame().Contains("\"talk\":0"),"held shortcut cannot re-arm");
            state.SampleShortcut(release);state.PhoneStatus(-7);state.SampleShortcut(held);
            Check(state.Frame().Contains("\"mic\":\"live\""),"fresh press after explicit ready");
        }
        state.PhoneStatus(-9);state.SetConnection(false);state.PhoneStatus(-6);
        state.SetConnection(true);state.PhoneStatus(-2);state.SampleShortcut(release);state.SampleShortcut(held);
        Check(state.Frame().Contains("\"mic\":\"live\""),"legacy reconnect clears prior lock state");
        state.SetConnection(false);cfg.voice=false;
    }
    static void SensorChecks(){
        var rows=Sensors.Parse("<id>FCPU</id><value>1201</value><id>FGPU1</id><value>1100</value>"+
            "<id>DGPU1</id><value>67</value><id>FCHA1</id><value>0</value>"+
            "<id>FGPU2</id><value>-1</value><id>TDIMMTS1</id><value>46</value>"+
            "<id>DGPU8</id><value>112</value><id>FCHA2</id><value>1800</value>");
        var max=new Dictionary<string,int>{{"FCPU",2000},{"FGPU1",2200},{"FCHA1",2000},{"FGPU2",3000},{"FCHA2",1200}};
        var plain=Sensors.Display(rows.ToArray(),null);
        Check(plain[0].needsMax && plain[0].unit=="%" && plain[0].rpm==1201 && plain[0].value==null,
              "RPM alone has no invented fan percentage");
        Check(plain[1].needsMax&&plain[1].nativePercent&&plain[1].rpm==1100&&plain[1].value==67,
              "old GPU slot uses matching direct duty");
        Check(plain[2].value==67&&!plain[2].needsMax&&plain[2].rpm==null,"direct reading");
        Check(plain[5].label=="内存 1"&&plain[5].unit=="°C","memory label");
        Check(!plain.Any(x=>x.id=="DGPU8"),"invalid native fan percentage");
        var calibrated=Sensors.Display(rows.ToArray(),max);
        Check(calibrated[0].value==60.1&&calibrated[1].value==67,"calibrated vs native");
        Check(calibrated[3].value==0&&calibrated[4].value==null&&calibrated[6].value==100,"zero, invalid and capped");
        Check(rows[0].value==1201&&rows[0].unit=="RPM","calibration leaves samples untouched");
        Check(Sensors.Recommend(rows)[7][1]=="DGPU1","native default preferred");
        Check(MonitorState.Peak(new byte[]{0,0,0,0})==0,"PCM silence");
        Check(MonitorState.Peak(new byte[]{0,192,255,0})==0.5,"PCM negative signal");
        Check(MonitorState.Peak(new byte[]{0,128})==1,"PCM negative full scale");
    }

    static void PresetChecks(){
        var pages=Enumerable.Range(1,12).Select(i=>new Preset{name="旧页"+i,slots=Sensors.Recommend(new Sensor[0])}).ToArray();
        var x=new Settings{presets=pages,hotkey="F8",device=""};
        Invalid(()=>x.Check());
        var legacy=Store.Decode<Settings>(Store.Json(new{x.presets,x.hotkey,x.device,revision=1}));
        legacy.Check(12);
        Check(legacy.aliases.Count==0 && legacy.fanMax.Count==0,"older settings have empty maps");
        Invalid(()=>legacy.Check(11));
        x.presets=pages.Take(10).ToArray();
        x.Check();
        Check(x.presets.Length==10,"ten pages allowed");
        foreach(string bad in new[]{null," ","line\nbreak","<tag>",new String('x',21),"\u202eabc"}){
            x.aliases["TCPU"]=bad;
            Invalid(()=>x.Check());
        }
        x.aliases.Clear();
        foreach(string bad in new[]{"invalid","T?","A\n","",new String('X',65)}){
            x.aliases[bad]="A";Invalid(()=>x.Check());x.aliases.Clear();
        }
        foreach(int bad in new[]{0,-1,100001}){
            x.fanMax["FCPU"]=bad;Invalid(()=>x.Check());
        }
        x.fanMax.Clear();
        x.fanMax["TCPU"]=100;Invalid(()=>x.Check());x.fanMax.Clear();
        x.aliases["TCPU"]=" 温度 ";x.fanMax["FCPU"]=100000;x.Check();
        Check(x.aliases["TCPU"]=="温度","alias trimmed");
        // Exercise the actual save path including old profiles with 11 or 12 pages.
        string original=Store.Root;
        try{
            Store.Root=Path.Combine(original,"migration");
            Store.Put("settings.json",Encoding.UTF8.GetBytes(Store.Json(legacy)));
            using(var state=new MonitorState(false)){
                Check(Store.Decode<Settings>(state.Frame()).presets.Length==12,"all legacy pages loaded");
                var next=Store.Decode<Settings>(Store.Json(legacy));
                Check(state.Save(next),"preserve 12 pages");
                next.presets=pages.Take(11).ToArray();Check(state.Save(next),"reduce to 11");
                next.presets=pages;Invalid(()=>state.Save(next));
                next.presets=x.presets;Check(state.Save(next),"reduce to 10");
                next.presets=pages.Take(11).ToArray();Invalid(()=>state.Save(next));
                x.revision=next.revision;
                Check(state.Save(x),"commit hand-edited calibrations");
                var oldEditor=Store.Decode<Settings>(Store.Json(new{x.presets,x.hotkey,x.device,x.revision}));
                Check(state.Save(oldEditor),"older editor payload still accepted");
            }
            using(var state=new MonitorState(false)){
                var cfg=(Settings)typeof(MonitorState).GetField("config",Private).GetValue(state);
                Check(cfg.aliases["TCPU"]=="温度"&&cfg.fanMax["FCPU"]==100000,"older editor preserves new fields");
                var preserved=Store.Decode<Settings>(state.Frame()).presets;
                Check(preserved.Length==10 && preserved[9].name=="旧页10","migration persists existing names");
            }
        }finally{Store.Root=original;}
    }

    static void Alpha7Checks(){
        Func<Keys,bool> up=k=>false,speech=k=>k==Keys.F8,mode=k=>k==Keys.F9;
        using(var shared=new SharedShortcut("F8",up,"Ctrl+F8")){
            int t=Environment.TickCount;
            shared.Begin(t);
            shared.Feed(Keys.F8,0,t,t);
            shared.Feed(Keys.F8,0,t,t);
            shared.Feed(Keys.F8,128,t,t);
            Check(!shared.Pressed && shared.TakeTaps()==1 && shared.TakeTaps()==0,"sub-tick tap, no repeat");
            shared.Feed(Keys.LControlKey,0,t,t);
            shared.Feed(Keys.F8,16,t,t);
            Check(!shared.TakeSwitch(),"ignore injected mode key");
            shared.Feed(Keys.F8,0,t,t);
            shared.Feed(Keys.F8,0,t,t);
            Check(shared.TakeSwitch() && !shared.TakeSwitch() && shared.TakeTaps()==0,"separate mode chord");
            shared.Feed(Keys.F8,128,t,t);
            Check(shared.Interrupted(t+501),"stale listener cancels latched audio");
        }
        string original=Store.Root;
        try{
            Store.Root=Path.Combine(original,"modes");
            var cfg=new Settings{presets=new[]{new Preset{name="1",slots=Sensors.Recommend(new Sensor[0])}},
                hotkey="F8",device="",revision=1};
            cfg.Check();
            Check(cfg.talkMode=="hold"&&cfg.modeHotkey==""&&cfg.netMax.Count==0,"alpha.6 defaults");
            cfg.talkMode="invalid";Invalid(()=>cfg.Check());cfg.talkMode="toggle";
            cfg.modeHotkey="F8";Invalid(()=>cfg.Check());
            cfg.modeHotkey="Alt+F4";Invalid(()=>cfg.Check());cfg.modeHotkey="F9";
            cfg.netMax["TCPU"]=1;Invalid(()=>cfg.Check());cfg.netMax.Clear();
            foreach(var bad in new[]{Double.NaN,Double.PositiveInfinity,-5,0,1000001}){
                cfg.netMax["SNIC1ULRATE"]=bad;Invalid(()=>cfg.Check());
            }
            cfg.netMax["SNIC1ULRATE"]=2.5;cfg.netMax["SNIC1DLRATE"]=100;
            cfg.netMax["SNIC2DLRATE"]=123;
            cfg.presets[0].slots[9]=new[]{"SNIC1ULRATE","SNIC1DLRATE"};
            using(var state=new MonitorState(false)){
                cfg.revision=0;Check(state.Save(cfg),"save independent scales");
                var legacy=Store.Decode<Settings>(Store.Json(new{cfg.presets,cfg.hotkey,cfg.device,cfg.revision}));
                Check(state.Save(legacy),"save legacy editor with new settings");
                Check(legacy.netMax.Count==3 && legacy.talkMode=="toggle" && legacy.modeHotkey=="F9","old payload preserves new settings");
                state.Sample(Sensors.Parse("<id>SNIC1ULRATE</id><value>4096</value><id>SNIC1DLRATE</id><value>8192</value>"));
                string frame=state.Frame();
                Check(frame.Contains("\"maxRate\":2.5") && frame.Contains("\"maxRate\":100") &&
                    !frame.Contains("SNIC2DLRATE") && !frame.Contains("modeHotkey"),"publish visible rates only");
            }
            // No real key presses, audio, network or user settings in this test.
            cfg=Store.Decode<Settings>(File.ReadAllText(Store.PathFor("settings.json")));
            cfg.voice=true;cfg.device="test";
            Store.Put("settings.json",Encoding.UTF8.GetBytes(Store.Json(cfg)));
            using(var state=new MonitorState(false)){
                Func<bool> live=()=>!state.Frame().Contains("\"talk\":0");
                state.SetConnection(true);state.PhoneStatus(-2);
                state.SampleShortcut(up);state.SampleShortcut(speech);state.SampleShortcut(speech);state.SampleShortcut(up);
                Check(live(),"toggle keeps talking after release");
                typeof(MonitorState).GetField("focus",Private).SetValue(state,new IntPtr(1));
                Check(state.CheckFocus(new IntPtr(2)) && live(),"switch window keeps toggle session");
                state.SampleShortcut(speech);state.SampleShortcut(speech);state.SampleShortcut(up);
                Check(!live(),"second tap stops once");
                state.SampleShortcut(speech);state.SampleShortcut(up);
                Check(live()&&!state.CheckFocus(IntPtr.Zero)&&!live(),"secure desktop still stops");
                state.SampleShortcut(up);state.SampleShortcut(speech);state.PhoneStatus(-9);state.PhoneStatus(-7);
                state.PhoneStatus(-2);state.SampleShortcut(speech);
                Check(!live(),"no recording from held key after phone unlock");
                state.SampleShortcut(up);state.SampleShortcut(speech);state.SampleShortcut(up);
                state.SetConnection(false);state.SetConnection(true);state.PhoneStatus(-2);
                state.SampleShortcut(up);
                Check(!live(),"no automatic transmission on reconnect");
                state.SampleShortcut(speech);state.SampleShortcut(up);state.SampleShortcut(mode);state.SampleShortcut(mode);
                Check(!live(),"switch mode stops audio");
                var saved=Store.Decode<Settings>(File.ReadAllText(Store.PathFor("settings.json")));
                Check(saved.revision==cfg.revision+1&&saved.talkMode=="hold","mode persisted once");
                state.SampleShortcut(up);state.SampleShortcut(speech);
                Check(live(),"hold after shortcut switch");
                state.SampleShortcut(up);Check(!live(),"hold releases");
                state.SampleShortcut(mode);state.SampleShortcut(up);
                state.SampleShortcut(speech);state.SampleShortcut(up);
                Check(live(),"back to toggle");
                state.PhoneStatus(-3);Check(!live(),"manual mute stops toggle");
            }
        }finally{Store.Root=original;}
    }

    static void Run(string[] args){
        if(args.Length!=1||Directory.Exists(args[0]))throw new Exception("Test needs a new disposable profile");
        Store.Root=args[0];Program.Register();
        ShortcutChecks();
        RawShortcutChecks();
        SharedChecks();
        LoginChecks();
        SensorChecks();
        PresetChecks();
        Alpha7Checks();
        var data=Sensors.Parse("<id>TCPU</id><label>CPU</label><value>62,5</value>"+
          "<id>TGPU2</id><value>54</value><id>SGPU2UTI</id><value>30</value>"+
          "<id>TDIMMTS3</id><value>51</value><id>SNIC5ULRATE</id><value>2048</value>"+
          "<id>SVREFRATE</id><value>165</value><id>TOTHER</id><value>80</value>");
        Check(data.Count==7&&data[0].value==62.5,"AIDA comma");
        Check(data[4].unit=="MB/s"&&data[4].value==2,"rate");
        Check(!data.Any(x=>x.id=="SRTSSFPS"),"refresh rate is not FPS");
        var slots=Sensors.Recommend(data);
        Check(slots.Length==10&&slots[0][0]=="TDIMMTS3"&&slots[7][0]=="TGPU2"&&slots[9][0]=="SNIC5ULRATE","automatic selection");
        Check(Sensors.Parse(null).Count==0&&Sensors.Parse("<id>SRTSSFPS</id><value>0</value>").Count==0,"absence");
        Func<string,IPAddress> ip=IPAddress.Parse;
        Check(Link.Same(ip("10.8.0.8"),ip("10.8.0.12"),ip("255.255.255.0")),"same subnet");
        Check(!Link.Same(ip("10.8.0.8"),ip("10.8.1.12"),ip("255.255.255.0"))&&!Link.Private(ip("127.0.0.1")),"different subnet");
        var one=Sensors.Recommend(new[]{Sensors.Placeholder("THDD2")});
        Check(one[2][0]!=one[3][0],"a single disk never appears twice by default");
        var draft=new Settings{presets=new[]{new Preset{name="模拟专用页",slots=slots}},hotkey="F8",device=""};
        using(var state=new MonitorState(false))
        using(var link=new Link(state))
        using(var editor=new Editor(state,link)){
            state.Sample(data);
            Check(Call(editor,"/",200).Contains("ShellPanel"),"embedded editor");
            Call(editor,"/api/state",403,null,false);
            Check(Call(editor,"/api/state",200).Contains("\"revision\":0"),"first use");
            var initial=Store.Decode<Settings>(state.Frame());
            Check(initial.presets.Select(p=>p.name).SequenceEqual(new[]{"1","2","3"}),"numeric starter presets");
            Check(!state.Frame().Contains("模拟专用页"),"draft isolated");
            Check(state.State(link).Contains("\"inputMode\":\"off\""),"keyboard off by default");
            using(var window=new TalkInput(state)){
                Check(window.Handle!=IntPtr.Zero&&!window.Listening,"message window created without keyboard registration");
            }
            VerifyCapture(editor,state);
            VerifyView(state);
            draft.hotkey="Ctrl+Alt+Delete";
            Call(editor,"/api/save",400,Store.Json(draft));
            draft.hotkey="Ctrl+Shift+V";
            draft.aliases=new Dictionary<string,string>{{"TCPU","核心温度"},{"TOTHER","未选择的私有传感器"}};
            draft.fanMax=new Dictionary<string,int>{{"FCPU",2400}};
            state.Sample(Sensors.Parse("<id>TCPU</id><value>52</value><id>FCPU</id><value>1200</value>"+
                "<id>TOTHER</id><value>92</value><id>SVREFRATE</id><value>60</value>"));
            var json=Store.Json(draft);
            foreach(var bad in new[]{"1.5","true","null","-3","0","100001"}){
                Call(editor,"/api/save",400,json.Replace("\"FCPU\":2400","\"FCPU\":"+bad));
            }
            Call(editor,"/api/save",200,json);
            Check(state.Frame().Contains("模拟专用页"),"save pushed");
            string wire=state.Frame(),editorState=Call(editor,"/api/state",200);
            Check(wire.Contains("核心温度") && wire.Contains("\"unit\":\"%\"") && wire.Contains("\"value\":50"),"saved alias and calibrated fan");
            Check(!wire.Contains("TOTHER")&&!wire.Contains("未选择的私有传感器")&&!wire.Contains("\"rpm\"")&&
                !wire.Contains("aliases")&&!wire.Contains("fanMax")&&!wire.Contains("needsMax"),"phone excludes raw settings and hidden labels");
            Check(editorState.Contains("CPU 温度")&&editorState.Contains("\"rpm\":1200")&&editorState.Contains("\"needsMax\":true")
                &&editorState.Contains("\"FCPU\":2400")&&editorState.Contains("\"TCPU\":\"核心温度\""),"editor retains originals for future edits");
            Call(editor,"/api/save",409,json);
            Call(editor,"/api/save",400,"{}");
            Call(editor,"/api/pair",400,"{\"address\":\"127.0.0.1\"}");
            Invalid(()=>{draft.hotkey="";draft.Check();});
            Invalid(()=>{draft.hotkey="F11";draft.presets[0].slots[4]=new[]{"X","X"};draft.Check();});
            var identity=Link.Identity();
            Field("cert").SetValue(link,identity);
            Field("address").SetValue(link,"127.0.0.1");
            var ticket=typeof(Link).GetMethod("Ticket",Private);
            string qr=(string)ticket.Invoke(link,new object[]{"10.0.0.1"});
            Check(qr.Contains("data:image/png;base64,iVBOR"),"QR generated");
            string offer=(string)Field("offer").GetValue(link);
            Field("expires").SetValue(link,Store.Now-1);
            Check(Exchange(link,"PAIR "+offer,false,false)=="ERR","expired offer");
            ticket.Invoke(link,new object[]{"10.0.0.1"});
            string code=(string)Field("offer").GetValue(link);
            string result=Exchange(link,"PAIR "+code,true,false);
            Check(result.StartsWith("OK ")&&result.Length==67,"paired");
            Check(Exchange(link,"PAIR "+code,false,false)=="ERR","one-time only");
            string auth="AUTH "+result.Substring(3);
            Check(Exchange(link,auth,true,false,state,true)=="OK"&&link.Paired,"unknown code keeps pairing");
            Check(Exchange(link,auth,true,true,state)=="OK","reconnect");
            Check(state.State(link).Contains("\"phoneView\":\"\"")&&!link.Connected,"revoke resets display");
            Check(Exchange(link,auth,false,false)=="ERR","revoked");
            state.Sample(new List<Sensor>());
            Check(state.Frame().Contains("\"online\":false"),"disconnect clears readings");
        }
        using(var state=new MonitorState(false)){
            Check(state.Frame().Contains("模拟专用页"),"settings survived restart");
            var saved=(Settings)typeof(MonitorState).GetField("config",Private).GetValue(state);
            Check(saved.hotkey=="Ctrl+Shift+V","shortcut survived restart");
            Check(saved.aliases["TCPU"]=="核心温度" && saved.fanMax["FCPU"]==2400,"alias and fan limits survived restart");
            saved.voice=true;
            state.SetConnection(true);state.PhoneStatus(-2);state.SampleShortcut(k=>false);
            state.SampleShortcut(k=>k==Keys.V);
            Check(state.Frame().Contains("\"talk\":0"),"no trigger on V alone");
            state.SampleShortcut(k=>false);
            state.SampleShortcut(k=>k==Keys.V||k==Keys.ShiftKey||k==Keys.ControlKey);
            Check(state.Frame().Contains("\"mic\":\"live\""),"combo starts talk");
            state.SampleShortcut(k=>k==Keys.V||k==Keys.ShiftKey);
            Check(state.Frame().Contains("\"talk\":0"),"modifier release stops talk");
        }
        var live=Sensors.Parse(Sensors.Read());
        Console.WriteLine("Windows checks: "+count+" passed. Local AIDA sample: "+live.Count+" numeric entries.");
    }
}
