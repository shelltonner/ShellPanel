using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.IO.MemoryMappedFiles;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;

internal sealed class Sensor {
    public string id, label, unit;
    public double? value, rpm;
    public bool needsMax, nativePercent;
    public Sensor(string key, string text, string suffix, double? reading) {
        id=key; label=text; unit=suffix; value=reading;
    }
}

internal static class Sensors {
    static readonly Regex Fields=new Regex(
        @"<id>\s*([A-Za-z0-9_.:-]{1,64})\s*</id>\s*(?:<label>([^<]{0,256})</label>\s*)?<value>\s*([-+]?\d+(?:[.,]\d+)?)\s*</value>",
        RegexOptions.CultureInvariant,TimeSpan.FromMilliseconds(150));
    static readonly Dictionary<string,string> Labels = new Dictionary<string,string> {
        {"TCPU","CPU 温度"},{"FCPU","CPU 风扇"},{"SCPUUTI","CPU 占用"},
        {"SMEMUTI","内存占用"},{"SVMEMUSAGE","显存占用"},{"SRTSSFPS","游戏帧率"},
        {"SVREFRATE","屏幕刷新率"},{"PCPUPKG","CPU 封装功耗"}
    };
    static string Unit(string id) {
        if(id=="SRTSSFPS") return "FPS";
        if(id=="SVREFRATE") return "Hz";
        if(id.StartsWith("SNIC") && id.EndsWith("RATE")) return "MB/s";
        if(id.EndsWith("UTI")||id=="SVMEMUSAGE"||id.StartsWith("DGPU")) return "%";
        switch(id[0]) {
            case 'T':return "°C"; case 'F':return "RPM"; case 'V':return "V";
            case 'P':return "W"; case 'C':return "A";
        }
        return "";
    }
    static string Label(string id, string supplied) {
        string name;
        if(Labels.TryGetValue(id,out name)) return name;
        var m=Regex.Match(id,@"^(TDIMMTS|THDD|TGPU|DGPU|FGPU|SGPU|SNIC)(\d+)(UTI|ULRATE|DLRATE)?$");
        if(m.Success){
            string n=m.Groups[2].Value;
            switch(m.Groups[1].Value) {
                case "TDIMMTS":return "内存 "+n;
                case "THDD":return "硬盘 "+n;
                case "TGPU":return "GPU "+n+" 温度";
                case "DGPU":case "FGPU":return "GPU "+n+" 风扇";
                case "SGPU":if(id.EndsWith("UTI"))return "GPU "+n+" 占用";break;
                case "SNIC":if(id.EndsWith("RATE"))return "网卡 "+n+(id.EndsWith("ULRATE")?" 上传":" 下载");break;
            }
        }
        string label=Regex.Replace(supplied,@"[\p{C}<>]","").Trim();
        return label.Length>0 && label.Length<=56 ? label : id;
    }
    internal static List<Sensor> Parse(string xml) {
        var rows=new List<Sensor>();
        var seen=new HashSet<string>();
        foreach(Match m in Fields.Matches(xml??"")) {
            string id=m.Groups[1].Value.ToUpperInvariant();
            double v;
            if(!Double.TryParse(m.Groups[3].Value.Replace(',','.'),NumberStyles.Float,CultureInfo.InvariantCulture,out v)
                || Math.Abs(v)>1e12 || !seen.Add(id)) continue;
            if(id=="SRTSSFPS" && (v<=0||v>5000)) continue;
            string unit=Unit(id);
            if(unit=="MB/s") v=Math.Round(v/1024.0,3);
            if(id.StartsWith("DGPU",StringComparison.Ordinal) && (v<0||v>100))continue;
            rows.Add(new Sensor(id,Label(id,m.Groups[2].Value),unit,v));
            if(rows.Count==512) break;
        }
        return rows;
    }
    // A fan percentage needs either a matching native duty reading or a user-supplied
    // rated speed. Never infer a maximum from what happened to be sampled so far.
    internal static Sensor[] Display(Sensor[] readings,Dictionary<string,int> limits){
        var duty=new Dictionary<string,double>();
        foreach(var s in readings){
            if(s.id.StartsWith("DGPU",StringComparison.Ordinal) && s.value>=0 && s.value<=100)
                duty["F"+s.id.Substring(1)]=s.value.Value;
        }
        var result=new Sensor[readings.Length];
        for(int i=0;i<readings.Length;i++){
            var row=readings[i];
            if(row.unit!="RPM"){
                result[i]=row;
                continue;
            }
            var fan=new Sensor(row.id,row.label,"%",null){needsMax=true,rpm=row.value>=0?row.value:null};
            double actual;
            int max;
            if(duty.TryGetValue(row.id,out actual)){
                fan.value=actual;
                fan.nativePercent=true;
            }else if(fan.rpm.HasValue && limits!=null && limits.TryGetValue(row.id,out max) && max>0){
                fan.value=Math.Min(100,Math.Round(100*fan.rpm.Value/max,1,MidpointRounding.AwayFromZero));
            }
            result[i]=fan;
        }
        return result;
    }
    internal static string Read() {
        foreach(string name in new[]{@"Global\AIDA64_SensorValues","AIDA64_SensorValues"}){
            try {
                using(var map=MemoryMappedFile.OpenExisting(name,MemoryMappedFileRights.Read))
                using(var stream=map.CreateViewStream(0,0,MemoryMappedFileAccess.Read)){
                    byte[] buf=new byte[Math.Min(262144L,stream.Length)];
                    int size=stream.Read(buf,0,buf.Length), end=Array.IndexOf(buf,(byte)0,0,size);
                    return Encoding.Default.GetString(buf,0,end<0?size:end);
                }
            }catch(IOException){}catch(UnauthorizedAccessException){}
        }
        return null;
    }

    internal static Sensor Placeholder(string id) { return new Sensor(id,Label(id,""),Unit(id),null); }
    internal static string[][] Recommend(IEnumerable<Sensor> sensors) {
        var ids=new HashSet<string>(sensors.Select(s=>s.id));
        Func<string,string[]> ordered=pattern=>ids.Where(id=>Regex.IsMatch(id,pattern))
            .OrderBy(id=>id.Length).ThenBy(id=>id,StringComparer.Ordinal).ToArray();
        var ram=ordered(@"^TDIMMTS\d+$"); var disks=ordered(@"^THDD\d+$");
        Func<string[],int,string,string[]> at=(matches,i,fallback)=>new[]{i<matches.Length?matches[i]:
            matches.Contains(fallback)?fallback.Substring(0,fallback.Length-1)+"1":fallback};
        var cards=ordered(@"^(TGPU|SGPU|FGPU|DGPU)\d+(UTI)?$").Select(id=>Regex.Match(id,@"\d+").Value).Distinct();
        string gpu=cards.OrderByDescending(n=>new[]{"TGPU"+n,"SGPU"+n+"UTI","DGPU"+n,"FGPU"+n}.Count(ids.Contains)).FirstOrDefault()??"1";
        string nic=ordered(@"^SNIC\d+(UL|DL)RATE$").Select(id=>Regex.Match(id,@"\d+").Value)
            .OrderByDescending(n=>new[]{"SNIC"+n+"ULRATE","SNIC"+n+"DLRATE"}.Count(ids.Contains)).FirstOrDefault()??"1";
        return new[]{
            at(ram,0,"TDIMMTS1"),at(ram,1,"TDIMMTS2"),at(disks,0,"THDD1"),at(disks,1,"THDD2"),
            new[]{"TCPU","FCPU"},new[]{"SCPUUTI","SGPU"+gpu+"UTI"},new[]{"SMEMUTI","SVMEMUSAGE"},
            new[]{"TGPU"+gpu,ids.Contains("DGPU"+gpu)?"DGPU"+gpu:"FGPU"+gpu},
            new[]{"SRTSSFPS"},new[]{"SNIC"+nic+"ULRATE","SNIC"+nic+"DLRATE"}
        };
    }
}
