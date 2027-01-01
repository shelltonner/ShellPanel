using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Threading;
using QRCoder;

// One user-selected LAN adapter, one paired phone. Never listen on a wildcard.
internal sealed class Link : IDisposable {
    const int Port=39761;
    readonly MonitorState monitor;
    readonly object gate=new object();
    readonly SemaphoreSlim slots=new SemaphoreSlim(4);
    TcpListener listener;
    TcpClient current;
    X509Certificate2 cert;
    string secret,offer;
    long expires;
    string address;
    bool disposed;
    public bool Paired{get{lock(gate)return secret!=null;}}
    public bool Connected{get{lock(gate)return current!=null;}}
    public static string Hex(byte[] bytes){return BitConverter.ToString(bytes).Replace("-","").ToLowerInvariant();}
    public static string RandomKey(){
        var bytes=new byte[32];using(var rng=RandomNumberGenerator.Create())rng.GetBytes(bytes);return Hex(bytes);
    }
    static bool Equal(string a,string b){
        if(a==null||b==null||a.Length!=b.Length)return false;
        int mismatch=0;for(int i=0;i<a.Length;i++)mismatch|=a[i]^b[i];return mismatch==0;
    }
    internal static bool Private(IPAddress ip){
        byte[] b=ip.GetAddressBytes();
        return b.Length==4 && (b[0]==10||b[0]==172&&b[1]>=16&&b[1]<=31||b[0]==192&&b[1]==168);
    }
    static IEnumerable<UnicastIPAddressInformation> Adapters(){
        foreach(var a in NetworkInterface.GetAllNetworkInterfaces()){
            if(a.OperationalStatus!=OperationalStatus.Up||
              (a.NetworkInterfaceType!=NetworkInterfaceType.Ethernet&&a.NetworkInterfaceType!=NetworkInterfaceType.Wireless80211))continue;
            foreach(var ip in a.GetIPProperties().UnicastAddresses)
                if(Private(ip.Address)&&ip.IPv4Mask!=null)yield return ip;
        }
    }
    public static string[] Addresses(){return Adapters().Select(a=>a.Address.ToString()).Distinct().ToArray();}
    internal static bool Same(IPAddress local,IPAddress remote,IPAddress mask){
        if(!Private(local)||!Private(remote)||local.Equals(remote))return false;
        var a=local.GetAddressBytes();var b=remote.GetAddressBytes();var m=mask.GetAddressBytes();
        if(m.Length!=4 || m[0]==0)return false;
        for(int i=0;i<4;i++)if(((a[i]^b[i])&m[i])!=0)return false;
        return true;
    }
    static byte[] Protect(byte[] b){return ProtectedData.Protect(b,null,DataProtectionScope.CurrentUser);}
    static byte[] Recover(string name){return ProtectedData.Unprotect(File.ReadAllBytes(Store.PathFor(name)),null,DataProtectionScope.CurrentUser);}
    internal static X509Certificate2 Identity(){
        const string file="identity.dpapi";
        if(!File.Exists(Store.PathFor(file))){
            using(var rsa=new RSACng(2048)){
                var req=new CertificateRequest("CN=ShellPanel",rsa,HashAlgorithmName.SHA256,RSASignaturePadding.Pkcs1);
                var now=DateTimeOffset.UtcNow;
                using(var created=req.CreateSelfSigned(now.AddDays(-1),now.AddYears(5)))
                    Store.Put(file,Protect(created.Export(X509ContentType.Pfx)));
            }
        }
        return new X509Certificate2(Recover(file),"",X509KeyStorageFlags.UserKeySet);
    }
    public Link(MonitorState state){
        monitor=state;
        if(File.Exists(Store.PathFor("peer.dpapi"))){
            var parts=Encoding.ASCII.GetString(Recover("peer.dpapi")).Split('|');
            if(parts.Length!=2||parts[1].Length!=64)throw new InvalidDataException();
            address=parts[0];secret=parts[1];
            Refresh();
        }
    }
    public void Refresh(){
        lock(gate){
            if(disposed)return;
            if(offer!=null&&Store.Now>=expires)Cancel();
            if(secret!=null&&listener==null&&Addresses().Contains(address)){
                try{Listen(address);}catch(SocketException){}
            }
        }
    }
    void Listen(string ip){
        if(!Addresses().Contains(ip))throw new ArgumentException("请选择本机的局域网地址");
        if(cert==null)cert=Identity();
        var server=new TcpListener(IPAddress.Parse(ip),Port);
        server.ExclusiveAddressUse=true;
        server.Start(4);
        address=ip;listener=server;
        ThreadPool.QueueUserWorkItem(_=>Accept(server));
    }
    public string Offer(string ip){
        lock(gate){
            if(secret!=null)throw new ArgumentException("请先解除现有配对");
            Cancel();
            try{
                Listen(ip);
                return Ticket(ip);
            }catch{Cancel();throw;}
        }
    }
    string Ticket(string ip){
        expires=Store.Now+120000;offer=RandomKey();
        string pin;using(var sha=SHA256.Create())pin=Hex(sha.ComputeHash(cert.RawData));
        string payload="SP1|"+ip+"|"+Port+"|"+pin+"|"+offer;
        using(var generator=new QRCodeGenerator())
        using(var data=generator.CreateQrCode(payload,QRCodeGenerator.ECCLevel.M))
        using(var qr=new PngByteQRCode(data)){
            var png=Convert.ToBase64String(qr.GetGraphic(6));
            return Store.Json(new{qr="data:image/png;base64,"+png,expires=expires});
        }
    }
    public void Cancel(){
        lock(gate){
            offer=null;expires=0;
            if(secret==null)StopListener();
        }
    }
    void StopListener(){if(listener!=null){listener.Stop();listener=null;}}
    public void Revoke(){
        lock(gate){
            if(File.Exists(Store.PathFor("peer.dpapi")))File.Delete(Store.PathFor("peer.dpapi"));
            secret=null;Cancel();Disconnect();
        }
    }
    void Disconnect(){
        if(current!=null){current.Close();current=null;}
        monitor.SetConnection(false);
    }
    void Accept(TcpListener server){
        while(true){
            TcpClient client;
            try{client=server.AcceptTcpClient();}catch{return;}
            if(!slots.Wait(0)){client.Close();continue;}
            ThreadPool.QueueUserWorkItem(_=>{
                try{
                    IPAddress local=((IPEndPoint)client.Client.LocalEndPoint).Address;
                    IPAddress peer=((IPEndPoint)client.Client.RemoteEndPoint).Address;
                    if(Adapters().Any(ip=>ip.Address.Equals(local)&&Same(local,peer,ip.IPv4Mask)))Serve(client,server);
                }catch(Exception){/* Do not persist transport data or credentials. */}
                finally{
                    lock(gate){if(current==client)Disconnect();}
                    client.Close();slots.Release();
                }
            });
        }
    }
    static void Write(Stream stream,string line){
        byte[] bytes=Encoding.UTF8.GetBytes(line+"\n");stream.Write(bytes,0,bytes.Length);
    }
    static string ReadLine(Stream stream){
        var b=new StringBuilder();
        while(b.Length<=80){int c=stream.ReadByte();if(c==10)return b.ToString();
            if(c<32||c>126)break;b.Append((char)c);}
        throw new InvalidDataException();
    }
    static void ReadFull(Stream s,byte[] buf){
        int off=0;while(off<buf.Length){int n=s.Read(buf,off,buf.Length-off);if(n==0)throw new EndOfStreamException();off+=n;}
    }
    internal void Serve(TcpClient client,TcpListener server){
        client.ReceiveTimeout=3200;client.SendTimeout=2500;client.NoDelay=true;
        using(var tls=new SslStream(client.GetStream(),false)){
            tls.AuthenticateAsServer(cert,false,SslProtocols.Tls12,false);
            string hello=ReadLine(tls),reply=null;
            lock(gate){
                if(disposed||server!=listener)return;
                if(hello.StartsWith("PAIR ",StringComparison.Ordinal)&&secret==null&&Store.Now<expires&&Equal(offer,hello.Substring(5))){
                    string key=RandomKey();
                    Store.Put("peer.dpapi",Protect(Encoding.ASCII.GetBytes(address+"|"+key)));
                    secret=key;offer=null;reply="OK "+key;
                }else if(hello.StartsWith("AUTH ",StringComparison.Ordinal)&&Equal(secret,hello.Substring(5)))reply="OK";
                if(reply!=null){Disconnect();current=client;monitor.SetConnection(true);}
            }
            if(reply==null){Write(tls,"ERR");return;}
            Write(tls,reply);
            ThreadPool.QueueUserWorkItem(_=>{
                try{
                    byte[] id=new byte[4],pcm=new byte[1920];
                    while(true){
                        ReadFull(tls,id);
                        int n=IPAddress.NetworkToHostOrder(BitConverter.ToInt32(id,0));
                        if(n>0)ReadFull(tls,pcm);
                        lock(gate){
                            if(current!=client)return;
                            if(n==-1){Revoke();return;}
                            if(n < -4)return;
                            if(n>0)monitor.Audio(n,pcm);
                            else monitor.PhoneStatus(n);
                        }
                    }
                }catch(Exception){}
                finally{client.Close();}
            });
            while(true){
                lock(gate){if(current!=client)return;}
                Write(tls,monitor.Frame());
                monitor.WaitForNextFrame();
            }
        }
    }
    public void Dispose(){
        lock(gate){disposed=true;StopListener();Disconnect();if(cert!=null)cert.Dispose();}
    }
}
