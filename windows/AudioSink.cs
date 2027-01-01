using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

internal sealed class AudioSink : IDisposable
{
    const int FrameSize = 1920;
    const int Capacity = 4;
    const int Prepared = 2;
    const int Done = 1;
    readonly object gate = new object();
    readonly List<IntPtr> buffers = new List<IntPtr>(Capacity);
    IntPtr handle;
    byte[] first;
    int firstTick;
    static readonly int headerSize = Marshal.SizeOf(typeof(Header));

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Caps
    {
        public ushort manufacturer, product;
        public uint version;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)]
        public string name;
        public uint formats;
        public ushort channels, reserved;
        public uint support;
    }

    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    struct Format
    {
        public ushort tag, channels;
        public uint rate, bytesPerSecond;
        public ushort alignment, bits, extra;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct Header
    {
        public IntPtr data;
        public uint length, recorded;
        public UIntPtr user;
        public uint flags, loops;
        public IntPtr next, reserved;
    }

    [DllImport("winmm.dll")] static extern uint waveOutGetNumDevs();
    [DllImport("winmm.dll")] static extern uint waveOutGetDevCapsW(UIntPtr id, out Caps caps, int size);
    [DllImport("winmm.dll")] static extern uint waveOutOpen(out IntPtr device, uint id, ref Format format, IntPtr callback, IntPtr instance, uint flags);
    [DllImport("winmm.dll")] static extern uint waveOutPrepareHeader(IntPtr device, IntPtr header, int size);
    [DllImport("winmm.dll")] static extern uint waveOutWrite(IntPtr device, IntPtr header, int size);
    [DllImport("winmm.dll")] static extern uint waveOutUnprepareHeader(IntPtr device, IntPtr header, int size);
    [DllImport("winmm.dll")] static extern uint waveOutReset(IntPtr device);
    [DllImport("winmm.dll")] static extern uint waveOutClose(IntPtr device);

    static void Check(uint result)
    {
        if (result != 0) throw new InvalidOperationException("waveOut error " + result);
    }

    public static string[] Devices()
    {
        string[] names = new string[waveOutGetNumDevs()];
        for (uint id = 0; id < names.Length; id++)
        {
            Caps caps;
            Check(waveOutGetDevCapsW(new UIntPtr(id), out caps, Marshal.SizeOf(typeof(Caps))));
            names[id] = caps.name;
        }
        return names;
    }

    public AudioSink(string name)
    {
        if (String.IsNullOrWhiteSpace(name)) throw new ArgumentException("Select an output device.", "name");
        string[] names = Devices();
        int id = Array.IndexOf(names, name);
        if (id < 0 || id != Array.LastIndexOf(names, name))
            throw new ArgumentException("Output device missing or ambiguous.", "name");
        Format format = new Format { tag = 1, channels = 1, rate = 48000, bytesPerSecond = 96000, alignment = 2, bits = 16 };
        IntPtr opened;
        Check(waveOutOpen(out opened, (uint)id, ref format, IntPtr.Zero, IntPtr.Zero, 0));
        handle = opened;
    }

    public void Push(byte[] pcm)
    {
        if (pcm == null || pcm.Length != FrameSize) throw new ArgumentException("Expected 1920 bytes.", "pcm");
        lock (gate)
        {
            if (handle == IntPtr.Zero) throw new ObjectDisposedException("AudioSink");
            try
            {
                while (buffers.Count > 0 && (Flags(buffers[0]) & Done) != 0)
                    ReleaseFirst();
                if (buffers.Count == Capacity) return;
                if (buffers.Count == 0)
                {
                    int now = Environment.TickCount;
                    if (first == null || unchecked((uint)(now - firstTick)) >= 60)
                    {
                        first = (byte[])pcm.Clone();
                        firstTick = now;
                        return;
                    }
                    Write(first);
                    first = null;
                }
                Write(pcm);
            }
            catch
            {
                Close();
                throw;
            }
        }
    }

    static int Flags(IntPtr buffer)
    {
        return Marshal.ReadInt32(buffer, Marshal.OffsetOf(typeof(Header), "flags").ToInt32());
    }

    void Write(byte[] pcm)
    {
        IntPtr buffer = Marshal.AllocHGlobal(headerSize + FrameSize);
        IntPtr data = IntPtr.Add(buffer, headerSize);
        Marshal.StructureToPtr(new Header { data = data, length = FrameSize }, buffer, false);
        buffers.Add(buffer);
        Marshal.Copy(pcm, 0, data, FrameSize);
        Check(waveOutPrepareHeader(handle, buffer, headerSize));
        Check(waveOutWrite(handle, buffer, headerSize));
    }

    void ReleaseFirst()
    {
        IntPtr buffer = buffers[0];
        if ((Flags(buffer) & Prepared) != 0)
            Check(waveOutUnprepareHeader(handle, buffer, headerSize));
        buffers.RemoveAt(0);
        Marshal.FreeHGlobal(buffer);
    }

    void Close()
    {
        first = null;
        if (handle == IntPtr.Zero) return;
        Check(waveOutReset(handle));
        while (buffers.Count > 0) ReleaseFirst();
        Check(waveOutClose(handle));
        handle = IntPtr.Zero;
    }

    public void Dispose()
    {
        lock (gate) Close();
        GC.SuppressFinalize(this);
    }

    ~AudioSink()
    {
        try { Close(); }
        catch { /* The driver may still own the buffers. */ }
    }
}
