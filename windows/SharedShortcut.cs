using System;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

// One listener for both bindings. Only the hold state and counts of matched
// presses cross threads. Never queue keys, claim shortcuts or suppress messages.
internal sealed class SharedShortcut : IDisposable {
    const int WH_KEYBOARD_LL=13, LLKHF_INJECTED=0x10, LLKHF_UP=0x80;
    delegate IntPtr Handler(int code, IntPtr message, IntPtr data);
    [DllImport("user32.dll", CharSet=CharSet.Unicode,SetLastError=true)]
    static extern IntPtr SetWindowsHookEx(int type,Handler handler,IntPtr module,uint thread);
    [DllImport("user32.dll")] static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook,int code,IntPtr message,IntPtr data);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern IntPtr GetModuleHandle(string module);
    readonly TalkShortcut binding,mode;
    readonly Func<Keys,bool> down;
    volatile bool stopped, ready, failed, pressed;
    volatile int heartbeat;
    bool modeDown;
    int taps,switches,interrupted;
    internal int TakeTaps(){return Interlocked.Exchange(ref taps,0);}
    internal bool TakeSwitch(){return Interlocked.Exchange(ref switches,0)!=0;}
    internal bool Interrupted(int now){
        return Interlocked.Exchange(ref interrupted,0)!=0 ||
            (Ready && unchecked((uint)(now-heartbeat))>=500);
    }
    internal bool Failed {get{return failed;}}
    internal bool Ready {get{return ready && !stopped;}}
    internal bool Pressed {get{return PressedAt(Environment.TickCount);}}
    internal bool PressedAt(int now){return Ready && pressed && unchecked((uint)(now-heartbeat))<500;}

    internal SharedShortcut(string name,Func<Keys,bool> isDown,string modeKey=null){
        binding=new TalkShortcut(name);
        if(!String.IsNullOrEmpty(modeKey))mode=new TalkShortcut(modeKey);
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
                if(binding.Accepts(key) || (mode!=null && mode.Accepts(key))){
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
        if(mode!=null)mode.Listen(down);
        heartbeat=now;
        ready=true;
    }
    void Invalidate(){
        binding.Reset();
        if(mode!=null)mode.Reset();
        pressed=modeDown=false;
        Interlocked.Exchange(ref taps,0);
        Interlocked.Exchange(ref switches,0);
        Interlocked.Exchange(ref interrupted,1);
    }
    internal void Feed(Keys key,int flags,int stamp,int now){
        if(!Ready || (flags&LLKHF_INJECTED)!=0)return;
        if(unchecked((uint)(now-stamp))>500){Invalidate();return;}
        bool make=(flags&LLKHF_UP)==0;
        if(mode!=null && mode.Accepts(key)){
            bool active=mode.PhysicalKey(key,make,stamp);
            if(active && !modeDown)Interlocked.Exchange(ref switches,1);
            modeDown=active;
        }
        if(binding.Accepts(key)){
            bool active=binding.PhysicalKey(key,make,stamp);
            if(active && !pressed)Interlocked.Increment(ref taps);
            pressed=active;
        }
    }
    internal void Refresh(int now){
        if(!Ready)return;
        if(unchecked((uint)(now-heartbeat))>=500)Invalidate();
        pressed=binding.StillHeld(down,now);
        if(mode!=null)modeDown=mode.StillHeld(down,now);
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
