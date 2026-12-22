using System;
using System.IO;
using System.Linq;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Security.Cryptography;
using System.Text;
using System.Windows.Forms;
using System.Threading;
using System.Collections.Generic;
using System.Collections.Concurrent;

[assembly: AssemblyTitle("GridBench")]
[assembly: AssemblyDescription("IEEE 33 节点配电网光储调度算法评测")]
[assembly: AssemblyProduct("GridBench")]
[assembly: AssemblyCompany("GridBench Contributors")]
[assembly: AssemblyCopyright("Copyright © 2026 GridBench contributors")]
[assembly: AssemblyVersion("1.2.0.0")]
[assembly: AssemblyFileVersion("1.2.0.0")]
[assembly: AssemblyInformationalVersion("1.2.0")]

namespace GridBench
{
    static class Payload
    {
        public static readonly string DataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "GridBench");
        public static readonly Encoding Utf8 = new UTF8Encoding(false, true);
        static readonly ConcurrentDictionary<string, byte[]> Cache = new ConcurrentDictionary<string, byte[]>();
        public static Stream Stream()
        {
            return Assembly.GetExecutingAssembly().GetManifestResourceStream("GridBench.payload.zip");
        }
        public static byte[] Read(string name)
        {
            return Cache.GetOrAdd(name, delegate(string n) {
                using (var zip = new ZipArchive(Stream(), ZipArchiveMode.Read))
                {
                    var entry = zip.GetEntry(n);
                    if (entry == null) throw new FileNotFoundException("应用资源缺失", n);
                    return Bytes(entry);
                }
            });
        }
        public static byte[] Bytes(ZipArchiveEntry entry)
        {
            using (var s = entry.Open())
            using (var m = new MemoryStream((int)entry.Length)) { s.CopyTo(m); return m.ToArray(); }
        }
        public static string Hex(byte[] data)
        {
            using (var s = SHA256.Create())
                return BitConverter.ToString(s.ComputeHash(data)).Replace("-", "").ToLowerInvariant();
        }
        public static string Materialize(string folder, string name, byte[] bytes)
        {
            if (String.IsNullOrWhiteSpace(name) || name != Path.GetFileName(name)) throw new InvalidDataException("资源路径有误");
            Directory.CreateDirectory(folder);
            var path = Path.Combine(folder, name);
            if (File.Exists(path) && Hex(File.ReadAllBytes(path)) == Hex(bytes)) return path;
            var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                File.WriteAllBytes(temp, bytes);
                if (File.Exists(path)) File.Replace(temp, path, null);
                else
                {
                    try { File.Move(temp, path); }
                    catch (IOException) { if (!File.Exists(path) || Hex(File.ReadAllBytes(path)) != Hex(bytes)) throw; }
                }
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
            return path;
        }
        public static string RuntimePart(string file, byte[] data)
        {
            return Materialize(Path.Combine(DataDir, "runtime", Hex(data).Substring(0,20)), file, data);
        }
        public static string Python()
        {
            var blob = Read("python.zip");
            var folder = Path.Combine(DataDir, "runtime", "py-" + Hex(blob).Substring(0,20));
            using(var zip = new ZipArchive(new MemoryStream(blob, false),ZipArchiveMode.Read))
            {
                foreach(var e in zip.Entries) Materialize(folder,e.FullName,Bytes(e));
            }
            return Path.Combine(folder,"python.exe");
        }
        public static string Serialize<T>(T value)
        {
            using(var stream = new MemoryStream())
            {
                new DataContractJsonSerializer(typeof(T)).WriteObject(stream, value);
                return Utf8.GetString(stream.ToArray());
            }
        }
        public static T Deserialize<T>(string json)
        {
            using(var stream = new MemoryStream(Utf8.GetBytes(json)))
                return (T)new DataContractJsonSerializer(typeof(T)).ReadObject(stream);
        }
    }

    static class Program
    {
        internal static bool Test;
        internal static int Code;
        private static readonly ConcurrentDictionary<string, Assembly> Managed = new ConcurrentDictionary<string, Assembly>();
        private static Assembly Resolve(object sender, ResolveEventArgs e)
        {
            string name = new AssemblyName(e.Name).Name;
            if (name!="Microsoft.Web.WebView2.Core" && name!="Microsoft.Web.WebView2.WinForms") return null;
            return Managed.GetOrAdd(name, x => Assembly.Load(Payload.Read(x+".dll")));
        }
        [STAThread]
        static int Main(string[] args)
        {
            Test = args.Length==1 && args[0]=="--self-test";
            if (Test) Code=10;
            try
            {
                AppDomain.CurrentDomain.AssemblyResolve += Resolve;
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
                Launch();
            }
            catch (Exception e) { Fatal(e); }
            return Code;
        }
        [MethodImpl(MethodImplOptions.NoInlining)]
        static void Launch()
        {
            using (var app=new MainWindow()) Application.Run(app);
        }
        internal static void Fatal(Exception e)
        {
            Code=2;
            if (Test) Console.Error.WriteLine(e);
            else MessageBox.Show("启动或运行失败。请确认 Microsoft Edge WebView2 Runtime 已安装，且本机用户目录可写入。\n\n"+e.GetBaseException().Message+
                "\n\nWebView2 下载地址\nhttps://developer.microsoft.com/microsoft-edge/webview2/", "GridBench",MessageBoxButtons.OK,MessageBoxIcon.Error);
        }
    }
}
