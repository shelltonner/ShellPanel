using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

// One binding for a ready phone. Use only a boolean push-to-talk signal across
// threads. Never queue keyboard input, claim the shortcut or suppress a message.
internal sealed class SharedShortcut : IDisposable {
    const int WH_KEYBOARD_LL=13, LLKHF_INJECTED=0x10, LLKHF_UP=0x80;
    delegate IntPtr Handler(int code, IntPtr message, IntPtr data);
    [DllImport("user32.dll", CharSet=CharSet.Unicode,SetLastError=true)]
    static extern IntPtr SetWindowsHookEx(int type,Handler handler,IntPtr module,uint thread);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook,int code,IntPtr message,IntPtr data);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern IntPtr GetModuleHandle(string module);
    readonly TalkShortcut binding;
    readonly Func<Keys,bool> down;
    volatile bool stopped, ready, failed, pressed;
    volatile int heartbeat;
    internal bool Failed {get{return failed;}}
    internal bool Ready {get{return ready && !stopped;}}
    internal bool Pressed {get{return PressedAt(Environment.TickCount);}}
    internal bool PressedAt(int now){return Ready && pressed && unchecked((uint)(now-heartbeat))<500;}

    internal SharedShortcut(string name,Func<Keys,bool> isDown){
        binding=new TalkShortcut(name);
        down=isDown;
    }
    internal void Start(){
        try{
            var thread=new Thread(Run){IsBackground=true,Name="SP push-to-talk"};
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
        }catch(System.Threading.ThreadStateException){failed=true;}
        catch(System.Security.SecurityException){failed=true;}
    }
    // Only the message thread touches the matcher. Keep the callback independent
    // of the monitor lock, audio driver, network I/O and WinForms tray thread.
    IntPtr Observe(int code,IntPtr message,IntPtr data){
        try{
            if(code==0 && Ready){
                Keys key=(Keys)Marshal.ReadInt32(data);
                if(binding.Accepts(key)){
                    int flags=Marshal.ReadInt32(data,8);
                    int stamp=Marshal.ReadInt32(data,12);
                    Feed(key,flags,stamp,Environment.TickCount);
                }
            }
        }catch(Exception){pressed=false;failed=true;ready=false;}
        return CallNextHookEx(IntPtr.Zero,code,message,data);
    }
    internal void Begin(int now){
        binding.Listen(down);
        heartbeat=now;
        ready=true;
    }
    internal void Feed(Keys key,int flags,int stamp,int now){
        if(!Ready || !binding.Accepts(key) || (flags&LLKHF_INJECTED)!=0)return;
        if(unchecked((uint)(now-stamp))>500){
            binding.Reset();pressed=false;
            return;
        }
        pressed=binding.PhysicalKey(key,(flags&LLKHF_UP)==0,stamp);
    }
    internal void Refresh(int now){
        if(!Ready)return;
        if(unchecked((uint)(now-heartbeat))>=500)binding.Reset();
        pressed=binding.StillHeld(down,now);
        heartbeat=now;
    }
    void Run(){
        IntPtr hook=IntPtr.Zero;
        Handler handler=Observe;
        try{
            if(stopped)return;
            using(var watch=new System.Windows.Forms.Timer()){
                watch.Interval=35;
                watch.Tick+=(sender,args)=>{
                    if(stopped||failed)Application.ExitThread();
                    else Refresh(Environment.TickCount);
                };
                watch.Start();
                hook=SetWindowsHookEx(WH_KEYBOARD_LL,handler,GetModuleHandle(null),0);
                if(hook==IntPtr.Zero)return;
                Begin(Environment.TickCount);
                if(!stopped)Application.Run();
            }
        }catch(Exception){ /* Fall back to Raw Input for this session. */ }
        finally{
            ready=pressed=false;
            if(hook!=IntPtr.Zero)UnhookWindowsHookEx(hook);
            GC.KeepAlive(handler);
            if(!stopped)failed=true;
        }
    }
    public void Dispose(){
        stopped=true;
        pressed=false;
    }
}
