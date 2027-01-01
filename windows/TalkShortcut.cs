using System;
using System.Collections.Generic;
using System.Windows.Forms;

// A push-to-talk shortcut has exactly one main key and an optional modifier set.
// Both the raw keyboard path and the polling fallback share the same release gate.
// Retain only the bound main key and the modifier mask, never a sequence of input.
internal sealed class TalkShortcut {
    [Flags] enum Mods { None=0, Ctrl=1, Alt=2, Shift=4, Win=8 }
    static readonly Dictionary<string,Keys> KeysByName = BuildKeys();
    static readonly string[] Modifiers = {"Ctrl","Alt","Shift","Win"};
    readonly Keys main;
    readonly Mods required;
    bool armed, held;

    static Dictionary<string,Keys> BuildKeys() {
        var map=new Dictionary<string,Keys>(StringComparer.Ordinal) {
            {"Space",Keys.Space}, {"Tab",Keys.Tab}, {"Enter",Keys.Enter}, {"Backspace",Keys.Back},
            {"Insert",Keys.Insert}, {"Delete",Keys.Delete}, {"Home",Keys.Home}, {"End",Keys.End},
            {"PageUp",Keys.PageUp}, {"PageDown",Keys.PageDown}, {"Left",Keys.Left}, {"Right",Keys.Right},
            {"Up",Keys.Up}, {"Down",Keys.Down}, {"CapsLock",Keys.CapsLock}, {"ScrollLock",Keys.Scroll},
            {"Pause",Keys.Pause}, {"NumLock",Keys.NumLock}, {"NumAdd",Keys.Add}, {"NumSubtract",Keys.Subtract},
            {"NumMultiply",Keys.Multiply}, {"NumDivide",Keys.Divide}, {"NumDecimal",Keys.Decimal},
            {"Minus",Keys.OemMinus}, {"Equal",Keys.Oemplus}, {"BracketLeft",Keys.OemOpenBrackets},
            {"BracketRight",Keys.OemCloseBrackets}, {"Backslash",Keys.OemPipe}, {"Semicolon",Keys.OemSemicolon},
            {"Quote",Keys.OemQuotes}, {"Comma",Keys.Oemcomma}, {"Period",Keys.OemPeriod},
            {"Slash",Keys.OemQuestion}, {"Backquote",Keys.Oemtilde}
        };
        for(char c='A';c<='Z';c++)map.Add(c.ToString(),(Keys)c);
        for(int n=0;n<=9;n++){
            map.Add(n.ToString(),Keys.D0+n);
            map.Add("Num"+n,Keys.NumPad0+n);
        }
        for(int f=1;f<=24;f++)map.Add("F"+f,Keys.F1+(f-1));
        return map;
    }

    internal TalkShortcut(string text) {
        if(String.IsNullOrEmpty(text)||text.Length>48)throw Invalid();
        var parts=text.Split('+');
        int previous=-1;
        for(int i=0;i<parts.Length-1;i++){
            int index=Array.IndexOf(Modifiers,parts[i]);
            if(index<=previous)throw Invalid();
            previous=index;
            required|=(Mods)(1<<index);
        }
        if(!KeysByName.TryGetValue(parts[parts.Length-1],out main))throw Invalid();
        if(((required&Mods.Alt)!=0 && (main==Keys.F4 || main==Keys.Tab ||
            ((required&Mods.Ctrl)!=0 && main==Keys.Delete))) ||
           ((required&Mods.Win)!=0 && main==Keys.L))
            throw new ArgumentException("该组合由系统使用，请选择其他快捷键");
    }
    static ArgumentException Invalid(){
        return new ArgumentException("请选择一个主键，可搭配 Ctrl、Alt、Shift 或 Win");
    }

    // A release is required after reconnect, recording, changing the shortcut,
    // or losing a modifier. Releasing an unrelated modifier must not start speech.
    bool physical;
    Mods modifiers;
    int lastMake;
    internal void Reset(){
        armed=held=physical=false;
        modifiers=Mods.None;
        lastMake=0;
    }

    static Mods ReadModifiers(Func<Keys,bool> down){
        Mods actual=Mods.None;
        if(down(Keys.ControlKey))actual|=Mods.Ctrl;
        if(down(Keys.Menu))actual|=Mods.Alt;
        if(down(Keys.ShiftKey))actual|=Mods.Shift;
        if(down(Keys.LWin)||down(Keys.RWin))actual|=Mods.Win;
        return actual;
    }
    bool Apply(bool pressed,Mods actual){
        if(!pressed){armed=true;held=false;return false;}
        if(!armed&&!held)return false;
        armed=false;
        held=actual==required;
        return held;
    }
    internal bool Update(Func<Keys,bool> down){
        bool pressed=down(main);
        return Apply(pressed,pressed?ReadModifiers(down):Mods.None);
    }
    static Mods Modifier(Keys key){
        switch(key){
            case Keys.ControlKey:case Keys.LControlKey:case Keys.RControlKey:return Mods.Ctrl;
            case Keys.Menu:case Keys.LMenu:case Keys.RMenu:return Mods.Alt;
            case Keys.ShiftKey:case Keys.LShiftKey:case Keys.RShiftKey:return Mods.Shift;
            case Keys.LWin:case Keys.RWin:return Mods.Win;
            default:return Mods.None;
        }
    }

    internal void Listen(Func<Keys,bool> down){
        Reset();
        modifiers=ReadModifiers(down);
        physical=down(main);
        armed=!physical;
    }
    internal bool Accepts(Keys key){return key==main||Modifier(key)!=Mods.None;}
    internal bool PhysicalKey(Keys key,bool pressed,int now){
        if(key==main){
            physical=pressed;
            if(pressed)lastMake=now;
            return Apply(physical,modifiers);
        }
        Mods flag=Modifier(key);
        if(flag==Mods.None)return held;
        if(pressed)modifiers|=flag;
        else modifiers&=~flag;
        return held && Apply(physical,modifiers);
    }
    // Secure desktops, an unplugged device or a stalled UI can hide the break
    // packet. Allow the normal key-repeat delay for a key consumed by another app.
    internal bool StillHeld(Func<Keys,bool> down,int now){
        if(held && !down(main) && unchecked((uint)(now-lastMake))>1800)Reset();
        return held;
    }
}
