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

internal static class Checks {
    static int count;
    static void Check(bool test,string msg){if(!test)throw new Exception(msg);count++;}
    static void Invalid(Action action){try{action();}catch(ArgumentException){count++;return;}throw new Exception("Expected rejection");}
    const BindingFlags Private=BindingFlags.NonPublic|BindingFlags.Instance;
    static FieldInfo Field(string name){return typeof(Link).GetField(name,Private);}
    static string Exchange(Link link,string command,bool frame,bool revoke){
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
                    foreach(int ack in new[]{0,-2,-3,-4}) {
                        byte[] bytesAck=BitConverter.GetBytes(IPAddress.HostToNetworkOrder(ack));
                        tls.Write(bytesAck,0,bytesAck.Length);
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
    static void Run(string[] args){
        if(args.Length!=1||Directory.Exists(args[0]))throw new Exception("Test needs a new disposable profile");
        Store.Root=args[0];Program.Register();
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
            Check(state.Frame().Contains("日常")&&state.Frame().Contains("游戏")&&state.Frame().Contains("散热"),"starter presets");
            Check(!state.Frame().Contains("模拟专用页"),"draft isolated");
            var json=Store.Json(draft);
            Call(editor,"/api/save",200,json);
            Check(state.Frame().Contains("模拟专用页"),"save pushed");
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
            Check(Exchange(link,auth,true,true)=="OK","reconnect");
            Check(Exchange(link,auth,false,false)=="ERR","revoked");
            state.Sample(new List<Sensor>());
            Check(state.Frame().Contains("\"online\":false"),"disconnect clears readings");
        }
        using(var state=new MonitorState(false))Check(state.Frame().Contains("模拟专用页"),"settings survived restart");
        var live=Sensors.Parse(Sensors.Read());
        Console.WriteLine("Windows checks: "+count+" passed. Local AIDA sample: "+live.Count+" numeric entries.");
    }
}
