using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;

// A message-only window on the tray thread receives physical make/break events
// as a fallback and reports device removal. No hotkey ownership or input
// suppression. Registration is limited to active phone push-to-talk sessions.
internal sealed class TalkInput : NativeWindow, IDisposable {
    const int WM_INPUT=0xFF, WM_INPUT_DEVICE_CHANGE=0xFE, WM_WTSSESSION_CHANGE=0x2B1;
    const uint RIDEV_REMOVE=1, RIDEV_INPUTSINK=0x100, RIDEV_DEVNOTIFY=0x2000;
    const uint RID_INPUT=0x10000003, RIM_TYPEKEYBOARD=1, DESKTOP_READOBJECTS=1;
    const int RI_KEY_BREAK=1;
    [StructLayout(LayoutKind.Sequential)]
    struct Device {
        internal ushort page,usage;
        internal uint flags;
        internal IntPtr target;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Header {
        internal uint type,size;
        internal IntPtr device,param;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Packet {
        internal Header header;
        internal ushort make,flags,reserved,key;
        internal uint message,extra;
    }
    [DllImport("user32.dll")] static extern bool RegisterRawInputDevices(ref Device device,uint count,uint size);
    [DllImport("user32.dll")] static extern uint GetRawInputData(IntPtr input,uint command,out Packet packet,ref uint length,uint header);
    [DllImport("user32.dll")] static extern int GetMessageTime();
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags,bool inherit,uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("wtsapi32.dll")] static extern bool WTSRegisterSessionNotification(IntPtr window,int scope);
    [DllImport("wtsapi32.dll")] static extern bool WTSUnRegisterSessionNotification(IntPtr window);
    static readonly uint headerSize=(uint)Marshal.SizeOf(typeof(Header));
    static readonly uint packetSize=(uint)Marshal.SizeOf(typeof(Packet));
    readonly MonitorState owner;
    readonly IntPtr target;
    bool subscribed;
    volatile bool unavailable;
    int firstMessage;
    volatile bool locked, listening;

    internal TalkInput(MonitorState state){
        owner=state;
        try{
            CreateHandle(new CreateParams {Parent=new IntPtr(-3)});
            target=Handle;
            subscribed=WTSRegisterSessionNotification(target,0);
        }catch(System.ComponentModel.Win32Exception){unavailable=true;}
        catch(EntryPointNotFoundException){unavailable=true;}
        catch(DllNotFoundException){unavailable=true;}
    }

    // Gate keyboard access on an accessible interactive input desktop. Secure
    // desktop transitions also stop speech if no key-up packet is delivered.
    internal IntPtr Foreground(bool allowSwitch=false){
        if(locked)return IntPtr.Zero;
        IntPtr window=GetForegroundWindow();
        // Windows may briefly have no foreground window while switching apps.
        // A locked or inaccessible input desktop always cancels transmission.
        if(window==IntPtr.Zero && !allowSwitch)return IntPtr.Zero;
        IntPtr desktop=OpenInputDesktop(0,false,DESKTOP_READOBJECTS);
        if(desktop==IntPtr.Zero)return IntPtr.Zero;
        CloseDesktop(desktop);
        return window==IntPtr.Zero?new IntPtr(-1):window;
    }
    internal bool Listening{get{return listening;}}
    internal bool Enable(bool enabled){
        if(enabled==listening)return listening;
        if(enabled && (unavailable||target==IntPtr.Zero))return false;
        var keyboard=new Device{page=1,usage=6,flags=enabled?RIDEV_INPUTSINK|RIDEV_DEVNOTIFY:RIDEV_REMOVE,
            target=enabled?target:IntPtr.Zero};
        bool ok=RegisterRawInputDevices(ref keyboard,1,(uint)Marshal.SizeOf(typeof(Device)));
        if(!ok)unavailable=true;
        if(enabled && ok)firstMessage=Environment.TickCount;
        listening=enabled&&ok;
        return listening;
    }
    protected override void WndProc(ref Message message){
        if(message.Msg==WM_INPUT && listening){
            Packet p;
            uint size=packetSize;
            int stamp=GetMessageTime();
            if(GetRawInputData(message.LParam,RID_INPUT,out p,ref size,headerSize)!=packetSize || p.header.type!=RIM_TYPEKEYBOARD){
                // Malformed or unsupported packets switch this process to polling.
                unavailable=true;
                owner.InterruptShortcut();
            }else if(p.make==0xff || unchecked((uint)(Environment.TickCount-stamp))>500){
                owner.InterruptShortcut();
            }else if(unchecked(stamp-firstMessage)>=0 && p.key>0 && p.key<255){
                owner.PhysicalShortcut((Keys)p.key,(p.flags&RI_KEY_BREAK)==0);
            }
        }else if((message.Msg==WM_INPUT_DEVICE_CHANGE && message.WParam.ToInt32()==2) || message.Msg==0x218){
            owner.InterruptShortcut();
        }else if(message.Msg==WM_WTSSESSION_CHANGE){
            int reason=message.WParam.ToInt32();
            if(reason==7 || reason==2 || reason==4 || reason==6)locked=true;
            if(reason==8 || reason==1 || reason==3 || reason==5)locked=false;
            owner.InterruptShortcut();
        }
        // NativeWindow forwards WM_INPUT for the system's cleanup.
        base.WndProc(ref message);
    }
    public void Dispose(){
        Enable(false);
        if(subscribed)WTSUnRegisterSessionNotification(target);
        if(Handle!=IntPtr.Zero)DestroyHandle();
    }
}
