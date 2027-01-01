using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Threading;

internal sealed class Editor : IDisposable {
    readonly MonitorState state;
    readonly Link link;
    readonly TcpListener server=new TcpListener(IPAddress.Loopback,0);
    readonly SemaphoreSlim requests=new SemaphoreSlim(12);
    readonly string token=Link.RandomKey();
    readonly string host;
    readonly Dictionary<string,string> files=new Dictionary<string,string>{
        {"index.html","text/html; charset=utf-8"},{"editor.css","text/css; charset=utf-8"},
        {"editor.js","text/javascript; charset=utf-8"},{"panel.js","text/javascript; charset=utf-8"},
        {"mono.ttf","font/ttf"},{"clock.ttf","font/ttf"},{"han.woff2","font/woff2"}
    };
    public string Url{get{return "http://"+host+"/#"+token;}}
    internal Editor(MonitorState s,Link l){
        state=s;link=l;
        server.Start(12);host=server.LocalEndpoint.ToString();
        ThreadPool.QueueUserWorkItem(_=>Accept());
    }
    public void Dispose(){server.Stop();}
    void Accept(){
        while(true){
            TcpClient c;
            try{c=server.AcceptTcpClient();}catch{return;}
            if(!requests.Wait(0)){c.Close();continue;}
            ThreadPool.QueueUserWorkItem(_=>{
                try{
                    c.ReceiveTimeout=3500;c.SendTimeout=4000;
                    using(var stream=c.GetStream())Handle(stream);
                }catch(Exception){}
                finally{c.Close();requests.Release();}
            });
        }
    }
    static void Header(Stream stream,int status,string mime,long size){
        string headers="HTTP/1.1 "+status+(status==200?" OK":" Error")+"\r\nContent-Type: "+mime+
            "\r\nContent-Length: "+size+"\r\nCache-Control: no-store\r\nConnection: close\r\n"+
            "X-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n"+
            "Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'\r\n\r\n";
        byte[] raw=Encoding.ASCII.GetBytes(headers);stream.Write(raw,0,raw.Length);
    }
    static void Json(Stream s,int status,string data){
        byte[] bytes=Encoding.UTF8.GetBytes(data);Header(s,status,"application/json; charset=utf-8",bytes.Length);
        s.Write(bytes,0,bytes.Length);
    }
    static void Error(Stream s,int code,string reason){Json(s,code,Store.Json(new{error=reason}));}
    void Handle(Stream stream){
        var header=new StringBuilder();int marker=0;
        for(;header.Length<12288;){
            int b=stream.ReadByte();if(b<0)return;
            header.Append((char)b);
            marker=unchecked((marker<<8)|b);
            if(marker==0x0d0a0d0a)break;
        }
        if(marker!=0x0d0a0d0a)return;
        string[] lines=header.ToString().Split(new[]{"\r\n"},StringSplitOptions.RemoveEmptyEntries);
        string[] request=lines[0].Split(' ');
        if(request.Length!=3||request[2]!="HTTP/1.1")return;
        string method=request[0],path=request[1];
        var h=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
        for(int i=1;i<lines.Length;i++){
            int at=lines[i].IndexOf(':');if(at<1)return;
            string k=lines[i].Substring(0,at);
            if(h.ContainsKey(k))return;
            h[k]=lines[i].Substring(at+1).Trim();
        }
        if(!h.ContainsKey("Host")||h["Host"]!=host||h.ContainsKey("Transfer-Encoding")||
            (h.ContainsKey("Origin")&&h["Origin"]!="http://"+host)){
            Error(stream,403,"来源无效");return;
        }
        if(!path.StartsWith("/api/",StringComparison.Ordinal)){
            string name=path=="/"?"index.html":path.Substring(1),mime;
            if(method!="GET"||!files.TryGetValue(name,out mime)){Error(stream,404,"找不到资源");return;}
            using(var src=Assembly.GetExecutingAssembly().GetManifestResourceStream(name)){
                if(src==null){Error(stream,404,"资源缺失");return;}
                Header(stream,200,mime,src.Length);src.CopyTo(stream);
            }
            return;
        }
        if(!h.ContainsKey("X-SP")||h["X-SP"]!=token){Error(stream,403,"请从托盘重新打开编辑器");return;}
        if(method=="GET"&&path=="/api/state"){Json(stream,200,state.State(link));return;}
        int size;
        if(method!="POST"||!h.ContainsKey("Content-Type")||h["Content-Type"].Split(';')[0]!="application/json"||
            !h.ContainsKey("Content-Length")||!Int32.TryParse(h["Content-Length"],out size)||size<0||size>65536){
            Error(stream,400,"无效请求");return;
        }
        byte[] raw=new byte[size];
        for(int pos=0;pos<size;){int n=stream.Read(raw,pos,size-pos);if(n<=0)return;pos+=n;}
        string body=Encoding.UTF8.GetString(raw);
        try{
            switch(path){
                case "/api/hotkey-capture":
                    string lease=state.BeginCapture();
                    if(lease==null){Error(stream,409,"另一个窗口正在录入快捷键，请稍后再试");return;}
                    Json(stream,200,Store.Json(new{ok=true,lease=lease}));return;
                case "/api/hotkey-release":
                    var requestLease=Store.Decode<Dictionary<string,string>>(body);
                    string received;
                    if(requestLease==null||!requestLease.TryGetValue("lease",out received)||String.IsNullOrEmpty(received)){
                        Error(stream,400,"缺少录入标记");return;
                    }
                    if(!state.EndCapture(received)){Error(stream,409,"录入窗口已改变");return;}
                    break;
                case "/api/save":
                    Settings draft;
                    try{draft=Store.Decode<Settings>(body);if(draft==null)throw new InvalidDataException();}
                    catch{Error(stream,400,"无效预设");return;}
                    if(!state.Save(draft)){Error(stream,409,"另一窗口已经保存更新，请刷新后再试");return;}
                    Json(stream,200,state.State(link));return;
                case "/api/pair":
                    var args=Store.Decode<Dictionary<string,string>>(body);
                    if(args==null||!args.ContainsKey("address"))throw new ArgumentException("缺少地址");
                    Json(stream,200,link.Offer(args["address"]));return;
                case "/api/cancel":link.Cancel();break;
                case "/api/revoke":link.Revoke();break;
                default:Error(stream,404,"未知操作");return;
            }
            Json(stream,200,"{\"ok\":true}");
        }catch(ArgumentException e){Error(stream,400,e.Message);}
        catch(SocketException){Error(stream,409,"局域网端口 39761 不可用，请检查网络和端口占用");}
        catch(Exception){Error(stream,500,"无法完成操作，请检查本机存储和设备状态");}
    }
}
