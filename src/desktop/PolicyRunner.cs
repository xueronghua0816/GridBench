using System;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.ComponentModel;
using System.Threading;
using System.Collections.Generic;
using System.Globalization;

namespace GridBench
{
    // Closing the job reaps the worker for the current day as well as gb_run.py.
    // This is lifetime management, not a security boundary.
    sealed class ProcessGroup : IDisposable
    {
        [StructLayout(LayoutKind.Sequential)]
        struct BasicLimits
        {
            public long ProcessTime, JobTime;
            public uint Flags;
            public UIntPtr MinWs, MaxWs;
            public uint ActiveLimit;
            public UIntPtr Affinity;
            public uint Priority, Scheduling;
        }
        [StructLayout(LayoutKind.Sequential)]
        struct JobLimits
        {
            public BasicLimits Basic;
            public ulong Read, Write, Other, ReadBytes, WriteBytes, OtherBytes;
            public UIntPtr ProcessMem, JobMem, PeakProcessMem, PeakJobMem;
        }
        [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)]
        static extern IntPtr CreateJobObject(IntPtr attributes, string name);
        [DllImport("kernel32.dll", SetLastError=true)]
        static extern bool SetInformationJobObject(IntPtr job, int info, ref JobLimits limits, uint length);
        [DllImport("kernel32.dll", SetLastError=true)]
        static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
        [DllImport("kernel32.dll", SetLastError=true)]
        static extern bool CloseHandle(IntPtr handle);
        IntPtr job;
        public ProcessGroup()
        {
            job=CreateJobObject(IntPtr.Zero,null);
            if (job==IntPtr.Zero) throw new Win32Exception();
            var limits=new JobLimits();
            limits.Basic.Flags=0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            if (!SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(typeof(JobLimits))))
            {
                var e=new Win32Exception(); Dispose(); throw e;
            }
        }
        public void Assign(Process process)
        {
            if (!AssignProcessToJobObject(job,process.Handle))
            {
                var e=new Win32Exception();
                try { process.Kill(); } catch(InvalidOperationException) {}
                throw e;
            }
        }
        public void Dispose()
        {
            var old=Interlocked.Exchange(ref job,IntPtr.Zero);
            if(old!=IntPtr.Zero) CloseHandle(old);
        }
    }

    static class PolicyRunner
    {
        public static byte[] ValidateSuite(string raw,string id)
        {
            if(String.IsNullOrEmpty(raw) || raw.Length>4500000)throw new InvalidDataException("场景数据超出范围");
            byte[] data=Payload.Utf8.GetBytes(raw);
            if (Payload.Hex(data)!=id)throw new InvalidDataException("场景校验未通过。请重新载入。");
            return data;
        }

        public static byte[] Sdk(string raw,string id)
        {
            byte[] data=ValidateSuite(raw,id);
            bool archive=Payload.Hex(Payload.Read("sdk/suite.json"))==id;
            using(var buffer=new MemoryStream())
            {
                using(var z=new ZipArchive(buffer,ZipArchiveMode.Create,true))
                using(var source=new ZipArchive(Payload.Stream(),ZipArchiveMode.Read))
                {
                    foreach(var f in source.Entries)
                    {
                        if(!f.FullName.StartsWith("sdk/",StringComparison.Ordinal))continue;
                        string name=f.Name;
                        if(!archive && (name.EndsWith(".gb.json",StringComparison.Ordinal)||name=="actions_example.csv")) continue;
                        var bytes=name=="suite.json"?data:name=="suite.sha256"?Payload.Utf8.GetBytes(id+"\n"):Payload.Bytes(f);
                        var entry=z.CreateEntry("GridBench-SDK/"+name,CompressionLevel.Optimal);
                        entry.LastWriteTime=new DateTimeOffset(2026,12,1,0,0,0,TimeSpan.Zero);
                        using(var s=entry.Open())s.Write(bytes,0,bytes.Length);
                    }
                }
                return buffer.ToArray();
            }
        }

        static string Quoted(string path)
        {
            if(path.IndexOfAny(new[]{'"','\r','\n','\0'})>=0)throw new InvalidDataException("文件路径中包含无效字符");
            return "\""+path+"\"";
        }

        public static string Run(string raw,string id,int days,string selected,string external,bool value,
                                 CancellationToken cancel,Action<int,string> progress)
        {
            byte[] data=ValidateSuite(raw,id);
            if(days<1||days>100)throw new InvalidDataException("运行天数必须在 1 到 100 天内");
            var folder=Path.Combine(Payload.DataDir,"jobs",Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(folder);
            var names=new List<string>{"gb_run.py","gb_model.py","gb_search.py","suite.json","suite.sha256","result.gb.json"};
            if (selected==null)names.Add(value?"value_policy.py":"policy.py");
            try
            {
                string python=external??(selected==null?Payload.Python():
                    PortableRuntime.Ensure(PortableRuntime.Automatic(),cancel,msg=>progress(0,msg)));
                if(!File.Exists(python)) throw new FileNotFoundException("找不到 Python 解释器",python);
                cancel.ThrowIfCancellationRequested();
                foreach(var n in names)
                {
                    if(n=="result.gb.json")continue;
                    var bytes=n=="suite.json"?data:n=="suite.sha256"?Payload.Utf8.GetBytes(id+"\n"):Payload.Read("sdk/"+n);
                    File.WriteAllBytes(Path.Combine(folder,n),bytes);
                }
                var policy=selected??Path.Combine(folder,value?"value_policy.py":"policy.py");
                if(!File.Exists(policy))throw new FileNotFoundException("找不到策略文件",policy);
                var result=Path.Combine(folder,"result.gb.json");
                var info=new ProcessStartInfo {
                    FileName=python,WorkingDirectory=folder,UseShellExecute=false,CreateNoWindow=true,
                    Arguments="-B -X utf8 "+Quoted(Path.Combine(folder,"gb_run.py"))+" "+Quoted(policy)+" --days "+days.ToString(CultureInfo.InvariantCulture)+" --out "+Quoted(result),
                    RedirectStandardError=true,RedirectStandardOutput=true,
                    StandardOutputEncoding=new UTF8Encoding(false),StandardErrorEncoding=new UTF8Encoding(false)
                };
                info.EnvironmentVariables["PYTHONUTF8"]="1";
                info.EnvironmentVariables["PYTHONDONTWRITEBYTECODE"]="1";
                info.EnvironmentVariables["PYTHONIOENCODING"]="utf-8";
                var errors=new StringBuilder();
                using(var group=new ProcessGroup())
                using(var process=new Process {StartInfo=info})
                {
                    process.OutputDataReceived+=delegate(object sender, DataReceivedEventArgs e){
                        string line=e.Data;
                        if(String.IsNullOrEmpty(line))return;
                        string s=line.TrimStart();
                        int ix=s.IndexOf('/'),completed;
                        if(ix>0 && ix<=3 && Int32.TryParse(s.Substring(0,ix),out completed)&&completed>=0 && completed<=days)
                            progress(completed,s.Substring(0,Math.Min(235,s.Length)));
                    };
                    process.ErrorDataReceived+=delegate(object sender, DataReceivedEventArgs e){
                        if(e.Data==null)return;
                        lock(errors)
                        {
                            errors.AppendLine(e.Data.Substring(0,Math.Min(e.Data.Length,3000)));
                            if(errors.Length>6000)errors.Remove(0,errors.Length-5000);
                        }
                    };
                    process.Start();
                    group.Assign(process);
                    process.BeginOutputReadLine();process.BeginErrorReadLine();
                    using(cancel.Register(group.Dispose))
                    {
                        var watch=Stopwatch.StartNew();
                        while(!process.WaitForExit(150)){
                            cancel.ThrowIfCancellationRequested();
                            if(watch.Elapsed.TotalSeconds>days*640+60)throw new TimeoutException("超过本轮任务最长等待时间");
                        }
                        cancel.ThrowIfCancellationRequested();
                        group.Dispose();
                        process.WaitForExit();
                    }
                    if((process.ExitCode!=0&&process.ExitCode!=2)||!File.Exists(result))
                        throw new InvalidOperationException("策略进程未生成记录。请检查 Python 版本、依赖或策略入口。\n"+errors.ToString().Trim());
                    if(new FileInfo(result).Length>12*1024*1024)throw new InvalidDataException("运行记录过大");
                    return File.ReadAllText(result,Payload.Utf8);
                }
            }
            finally
            {
                // Only remove files created by this job. Never recurse into a user's policy directory.
                foreach(var n in names)
                {
                    try {File.Delete(Path.Combine(folder,n));} catch(IOException){} catch(UnauthorizedAccessException){}
                }
                try{Directory.Delete(folder,false);} catch(IOException){} catch(UnauthorizedAccessException){}
            }
        }
    }
}
