using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Runtime.Serialization;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

namespace GridBench
{
    [DataContract]
    sealed class RuntimeWheel
    {
        [DataMember] public string name { get; set; }
        [DataMember] public string mode { get; set; }
        [DataMember] public string version { get; set; }
        [DataMember] public string sha { get; set; }
        [DataMember] public string file { get; set; }
        [DataMember] public long size { get; set; }
    }

    [DataContract]
    sealed class RuntimeCatalog
    {
        [DataMember] public string key { get; set; }
        [DataMember] public RuntimeWheel[] shared { get; set; }
        [DataMember] public RuntimeWheel[] flavors { get; set; }
    }

    // The EXE holds CPython, the common wheels and a full CPU wheel. A GPU edition
    // adds one pinned archive next to the executable. No system Python or pip is used.
    static class PortableRuntime
    {
        static readonly RuntimeCatalog Pins=Payload.Deserialize<RuntimeCatalog>(
            Payload.Utf8.GetString(Payload.Read("runtimes.json")));
        static readonly string Base=Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
        static readonly string RuntimeRoot=Path.Combine(Payload.DataDir,"runtime");
        const string Modules=@"Lib\site-packages";
        const string Pth="python312.zip\r\n.\r\nLib\\site-packages\r\n";
        static string Asset(RuntimeWheel w){return Path.Combine(Base,w.file);}
        static RuntimeWheel Flavor(string mode){return Pins.flavors.Single(w=>w.mode==mode);}
        static string Active(string mode){return Path.Combine(RuntimeRoot,"gb-"+Pins.key+"-"+mode+".active");}
        static string Cached(string mode)
        {
            string marker=Active(mode);
            if(!File.Exists(marker))return null;
            var f=new FileInfo(marker);
            if(f.Length!=19)return null;
            string name=File.ReadAllText(marker,Encoding.ASCII);
            if(name.Length!=19||!name.StartsWith("rt-",StringComparison.Ordinal)||
               !name.Substring(3).All(ch=>"0123456789abcdef".IndexOf(ch)>=0))return null;
            var dir=Path.Combine(RuntimeRoot,name);
            return Ready(dir,mode)?dir:null;
        }
        static bool Present(RuntimeWheel w){return w.mode=="cpu" || File.Exists(Asset(w));}
        internal static string Edition()
        {
            foreach(var w in Pins.flavors)
                if(w.mode!="cpu"&&Present(w))return w.mode;
            return "cpu";
        }
        // No CUDA work or Python import takes place in discovery.
        internal static string Automatic()
        {
            var path=Path.Combine(Environment.SystemDirectory,"nvcuda.dll");
            if(!File.Exists(path))return "cpu";
            try{
                var driver=FileVersionInfo.GetVersionInfo(path);
                int branch=((driver.FileBuildPart%10)*10000+driver.FilePrivatePart)/100;
                if(Present(Flavor("cu128")) && branch>=525)return "cu128";
                if(Present(Flavor("cu130")) && branch>=580)return "cu130";
            }catch(IOException){}catch(System.ComponentModel.Win32Exception){}
            return "cpu";
        }
        internal static string Mode(string requested)
        {
            if(requested=="cpu")return "cpu";
            if(requested=="auto"||String.IsNullOrEmpty(requested))return Automatic();
            if(requested!="cuda")throw new InvalidDataException("计算设备选项无效。");
            string mode=Edition();
            if(mode=="cpu")throw new InvalidOperationException("当前为 CPU 版。如需 NVIDIA 加速，请使用完整 CUDA 版。");
            if(Automatic()=="cpu")throw new InvalidOperationException("未找到兼容的 NVIDIA 驱动。请改用自动或 CPU，或选择兼容的 CUDA 包。");
            return mode;
        }
        internal static string Info()
        {
            return Payload.Serialize(new[]{Edition(),Automatic()});
        }
        internal static string Description(string mode)
        {
            return mode=="cu128"?"CUDA 12.8":mode=="cu130"?"CUDA 13.0":"CPU";
        }
        static string Fingerprint(string home)
        {
            // Check the interpreter, its import paths, application-local CRT and package entry points.
            var names=new[]{"python.exe","python312._pth","python312.dll","python312.zip","msvcp140.dll",
                "vcruntime140_1.dll",Modules+@"\numpy\__init__.py",Modules+@"\torch\__init__.py",
                Modules+@"\typing_extensions.py",Modules+@"\sympy\__init__.py",Modules+@"\mpmath\__init__.py",
                Modules+@"\networkx\__init__.py",Modules+@"\torch\optim\adamw.py",Modules+@"\torch\_dynamo\__init__.py",
                Modules+@"\torch\_C.cp312-win_amd64.pyd",Modules+@"\torch\lib\torch_python.dll"};
            var b=new StringBuilder(Pins.key);
            foreach(var rel in names){
                string path=Path.Combine(home,rel);
                if(!File.Exists(path))return "";
                b.Append(Payload.Hex(File.ReadAllBytes(path)));
            }
            return Payload.Hex(Encoding.ASCII.GetBytes(b.ToString()));
        }
        static bool Ready(string home,string mode)
        {
            try{
                var state=Path.Combine(home,"gridbench.ready");
                if(!File.Exists(state))return false;
                string[] lines=File.ReadAllLines(state,Encoding.UTF8);
                if(lines.Length<3||lines[0]!=Pins.key+"-"+mode||lines[1].Length!=64||lines[1]!=Fingerprint(home))return false;
                // Cheap size checks keep large numeric libraries out of memory on a warm start.
                foreach(string line in lines.Skip(2)){
                    string[] fields=line.Split('|');
                    if(fields.Length!=2||fields[0].Contains("..")||fields[0].Contains(":")||Path.IsPathRooted(fields[0]))return false;
                    var f=new FileInfo(Path.Combine(home,fields[0]));
                    if(!f.Exists||f.Length.ToString(System.Globalization.CultureInfo.InvariantCulture)!=fields[1])return false;
                }
                return true;
            }catch(IOException){return false;}catch(UnauthorizedAccessException){return false;}
        }
        static Stream Wheel(RuntimeWheel w)
        {
            if(w.mode=="cu128"||w.mode=="cu130")
                return new FileStream(Asset(w),FileMode.Open,FileAccess.Read,FileShare.Read,1048576);
            return Assembly.GetExecutingAssembly().GetManifestResourceStream("GridBench.Wheel."+w.name);
        }
        static void Verify(Stream s,RuntimeWheel w,CancellationToken stop,Action<string> progress)
        {
            if(s==null||s.Length!=w.size)throw new InvalidDataException("内置组件不完整，请将整个发布包重新解压到同一目录。");
            using(var h=new SHA256CryptoServiceProvider()){
                byte[] block=new byte[1024*1024];
                int n;
                while((n=s.Read(block,0,block.Length))>0){
                    stop.ThrowIfCancellationRequested();
                    h.TransformBlock(block,0,n,block,0);
                    if(w.size>200000000&&s.Position%(128L*1024*1024)==0)
                        progress("核对 "+Description(w.mode)+" 组件　"+(s.Position*100/w.size)+"%");
                }
                h.TransformFinalBlock(block,0,0);
                if(BitConverter.ToString(h.Hash).Replace("-","").ToLowerInvariant()!=w.sha)
                    throw new InvalidDataException("组件 "+w.name+" 校验失败，请重新解压原始发布包。");
                s.Position=0;
            }
        }
        static string Relative(string entry,string package)
        {
            if(entry.EndsWith("/",StringComparison.Ordinal))return null;
            string n=entry.Replace('/','\\');
            if(n.Contains("..")||n.IndexOf(':')>=0||Path.IsPathRooted(n))
                throw new InvalidDataException("组件内部路径无效。");
            if(package=="python")return n;
            // Apply the wheel data scheme. Keep headers and static link libraries out of a runtime.
            if(package=="torch"&&(n.StartsWith(@"torch\include\",StringComparison.Ordinal) ||
                n.EndsWith(".lib",StringComparison.OrdinalIgnoreCase)))return null;
            // setuptools ships sample eggs for its own test suite. Their deeply nested dummy
            // metadata exceeds the legacy Windows path limit in redirected user profiles.
            if(package=="setuptools"&&(n.StartsWith(@"pkg_resources\tests\",StringComparison.Ordinal)||
                n.StartsWith(@"setuptools\tests\",StringComparison.Ordinal)))return null;
            int data=n.IndexOf(@".data\data\",StringComparison.Ordinal);
            if(data>=0){
                string f=n.Substring(data+11);
                if(package=="msvc-runtime"){
                    if(f.StartsWith(@"Scripts\",StringComparison.Ordinal))return null;
                    return f;
                }
                return f;
            }
            return Path.Combine(Modules,n);
        }
        static void Unpack(Stream stream,string name,string home,CancellationToken stop,
                           Action<string> progress,List<string> sizes)
        {
            using(var z=new ZipArchive(stream,ZipArchiveMode.Read,true)){
                long total=z.Entries.Sum(e=>e.Length),done=0;
                var folders=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                var buffer=new byte[256*1024];
                var timer=Stopwatch.StartNew();
                foreach(var e in z.Entries){
                    stop.ThrowIfCancellationRequested();
                    string rel=Relative(e.FullName,name);
                    if(rel==null){done+=e.Length;continue;}
                    string dest=Path.GetFullPath(Path.Combine(home,rel));
                    if(!dest.StartsWith(home+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("组件目录无效。");
                    var folder=Path.GetDirectoryName(dest);
                    if(folders.Add(folder))Directory.CreateDirectory(folder);
                    using(var input=e.Open())
                    using(var output=new FileStream(dest,FileMode.CreateNew,FileAccess.Write,FileShare.None,65536)){
                        int n;
                        while((n=input.Read(buffer,0,buffer.Length))>0){
                            stop.ThrowIfCancellationRequested();
                            output.Write(buffer,0,n);
                            done+=n;
                            if(timer.ElapsedMilliseconds>=350){
                                progress("首次准备 "+name+"　"+(done*100/Math.Max(total,1))+"%");
                                timer.Restart();
                            }
                        }
                        if(output.Length!=e.Length)throw new InvalidDataException("组件写入不完整。");
                        if(rel.EndsWith(".dll",StringComparison.OrdinalIgnoreCase)||rel.EndsWith(".pyd",StringComparison.OrdinalIgnoreCase))
                            sizes.Add(rel+"|"+e.Length.ToString(System.Globalization.CultureInfo.InvariantCulture));
                    }
                }
            }
        }
        static string Install(string mode,CancellationToken stop,Action<string> progress)
        {
            var wheel=Flavor(mode);
            long minBytes=(mode=="cpu"?700L:mode=="cu130"?3200L:5100L)*1024*1024;
            if(new DriveInfo(Path.GetPathRoot(RuntimeRoot)).AvailableFreeSpace<minBytes)
                throw new IOException("用户目录所在磁盘空间不足。首次准备此版本需要约 "+(minBytes/1048576)+" MiB 可用空间。");
            progress("首次准备内置 Python 和计算库，无需联网…");
            // Keep the short physical path stable even if a scanner holds a freshly unpacked DLL.
            // Only the small pointer below becomes visible to a second process after validation.
            var dir=Path.Combine(RuntimeRoot,"rt-"+Guid.NewGuid().ToString("N").Substring(0,16));
            bool committed=false;
            Directory.CreateDirectory(dir);
            try{
                var sizes=new List<string>();
                using(var p=new MemoryStream(Payload.Read("python.zip"),false))Unpack(p,"python",dir,stop,progress,sizes);
                File.WriteAllText(Path.Combine(dir,"python312._pth"),Pth,Encoding.ASCII);
                foreach(var w in Pins.shared.Concat(new[]{wheel})){
                    using(var s=Wheel(w)){
                        Verify(s,w,stop,progress);
                        Unpack(s,w.name,dir,stop,progress,sizes);
                    }
                }
                string fp=Fingerprint(dir);
                if(fp.Length!=64)throw new InvalidDataException("内置 Python 环境缺少必要文件。");
                File.WriteAllLines(Path.Combine(dir,"gridbench.ready"),new[]{Pins.key+"-"+mode,fp}.Concat(sizes),Payload.Utf8);
                if(!Ready(dir,mode))throw new InvalidDataException("内置环境完整性检查失败。");
                stop.ThrowIfCancellationRequested();
                File.WriteAllText(Active(mode),Path.GetFileName(dir),Encoding.ASCII);
                committed=true;
                progress("内置环境已就绪，正在载入计算库…");
                return dir;
            }finally{
                // Only a new staging folder created by this invocation is eligible for removal.
                if(!committed&&Directory.Exists(dir)&&Path.GetDirectoryName(Path.GetFullPath(dir))==RuntimeRoot&&
                   Path.GetFileName(dir).StartsWith("rt-",StringComparison.Ordinal)){
                    try{Directory.Delete(dir,true);}catch(IOException){}catch(UnauthorizedAccessException){}
                }
            }
        }
        internal static string Ensure(string mode,CancellationToken stop,Action<string> progress)
        {
            if(!Present(Flavor(mode)))throw new FileNotFoundException("缺少当前版本的 CUDA 组件。请完整解压。");
            stop.ThrowIfCancellationRequested();
            Directory.CreateDirectory(RuntimeRoot);
            using(var gate=new Mutex(false,@"Local\GridBench-Runtime-"+Pins.key+"-"+mode)){
                bool held=false;
                try{
                    while(!held){
                        stop.ThrowIfCancellationRequested();
                        try{held=gate.WaitOne(400);}catch(AbandonedMutexException){held=true;}
                        if(!held)progress("正在等待另一窗口准备内置环境…");
                    }
                    var home=Cached(mode)??Install(mode,stop,progress);
                    stop.ThrowIfCancellationRequested();
                    return Path.Combine(home,"python.exe");
                }finally{if(held)gate.ReleaseMutex();}
            }
        }
    }
}
