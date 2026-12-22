using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Text;
using System.Threading;

namespace GridBench
{
    // A quote is valid for exactly one set of input bytes and one executable in this session.
    sealed class TrainingTicket
    {
        internal string JobId, Python, ExeId, Quote;
        internal DateTime Issued;
        internal void Check(string raw, string path)
        {
            if (DateTime.UtcNow - Issued > TimeSpan.FromHours(1) ||
                String.IsNullOrEmpty(Quote) || !String.Equals(path,Python,StringComparison.OrdinalIgnoreCase) ||
                JobId != Payload.Hex(Payload.Utf8.GetBytes(raw)) || !File.Exists(path) ||
                ExeId != Payload.Hex(File.ReadAllBytes(path)))
                throw new InvalidOperationException("测速记录已过期，或环境与数据已更改。请重新测速。");
        }
    }

    static class TrainingRunner
    {
        internal static string Root { get { return Path.Combine(Payload.DataDir,"training"); } }
        internal static string Saved { get { return Path.Combine(Root,"saved"); } }
        internal static string Install()
        {
            string path=Path.Combine(Payload.DataDir,"runtime","fit-"+Payload.Hex(Payload.Read("trainer.zip")).Substring(0,18));
            using (var z=new ZipArchive(new MemoryStream(Payload.Read("trainer.zip"),false),ZipArchiveMode.Read))
            {
                foreach(var f in z.Entries)
                {
                    string rel=f.FullName.Replace('/','\\');
                    if(Path.IsPathRooted(rel) || rel.Contains("..") || rel.IndexOf(':')>=0 || f.Name.Length==0)
                        throw new InvalidDataException("训练资源名称无效。");
                    string folder=Path.GetDirectoryName(Path.Combine(path,rel));
                    Payload.Materialize(folder,f.Name,Payload.Bytes(f));
                }
            }
            return Path.Combine(path,"worker.py");
        }
        static string Quoted(string path)
        {
            if(path.IndexOfAny(new[]{'"','\n','\r','\0'})>=0)throw new InvalidDataException("路径字符无效。");
            return "\""+path+"\"";
        }

        internal static string Execute(string mode,string raw,string python,TrainingTicket ticket,
                                       CancellationToken stop,Action<string> progress)
        {
            bool probe=mode=="probe";
            if (!probe && mode!="train" && mode!="resume")throw new InvalidDataException("训练操作无效。");
            if (String.IsNullOrEmpty(python)||!File.Exists(python)||
                !String.Equals(Path.GetFileName(python),"python.exe",StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("请选择已安装 PyTorch 和 NumPy 的 python.exe。");
            if(String.IsNullOrEmpty(raw)||raw.Length>6500000)throw new InvalidDataException("训练输入大小异常。");
            if (!probe)
            {
                if(ticket==null)throw new InvalidOperationException("请先完成本机测速，再确认训练。");
                ticket.Check(raw,python);
            }
            string worker=Install();
            string folder=Path.Combine(Payload.DataDir,"jobs",Guid.NewGuid().ToString("N"));
            string req=Path.Combine(folder,"input.json"),quote=Path.Combine(folder,"probe.json"),
                   output=Path.Combine(folder,"out.json");
            Directory.CreateDirectory(folder);
            Directory.CreateDirectory(Root);
            try
            {
                stop.ThrowIfCancellationRequested();
                File.WriteAllText(req,raw,Payload.Utf8);
                string args="-I -B -X utf8 "+Quoted(worker)+" --mode "+mode+" --request "+Quoted(req)+
                    " --output "+Quoted(output)+" --cache "+Quoted(Root);
                if (!probe)
                {
                    File.WriteAllText(quote,ticket.Quote,Payload.Utf8);
                    args+=" --quote "+Quoted(quote)+" --confirm "+ticket.JobId;
                }
                var errors=new StringBuilder();
                var start=new ProcessStartInfo {
                    FileName=python,WorkingDirectory=folder,UseShellExecute=false,CreateNoWindow=true,Arguments=args,
                    RedirectStandardOutput=true,RedirectStandardError=true,
                    StandardOutputEncoding=new UTF8Encoding(false),StandardErrorEncoding=new UTF8Encoding(false)
                };
                using(var group=new ProcessGroup())
                using(var proc=new Process {StartInfo=start})
                {
                    proc.OutputDataReceived+=delegate(object o,DataReceivedEventArgs e){
                        if(e.Data!=null && e.Data.StartsWith("GB1 ",StringComparison.Ordinal) && e.Data.Length<8000)
                            progress(e.Data.Substring(4));
                    };
                    proc.ErrorDataReceived+=delegate(object o,DataReceivedEventArgs e){
                        if(String.IsNullOrEmpty(e.Data))return;
                        lock(errors){
                            errors.AppendLine(e.Data.Substring(0,Math.Min(e.Data.Length,2100)));
                            if(errors.Length>4600)errors.Remove(0,errors.Length-3600);
                        }
                    };
                    proc.Start();
                    group.Assign(proc);
                    proc.BeginOutputReadLine();
                    proc.BeginErrorReadLine();
                    using(stop.Register(group.Dispose)){
                        while(!proc.WaitForExit(300))stop.ThrowIfCancellationRequested();
                        stop.ThrowIfCancellationRequested();
                        group.Dispose();
                        proc.WaitForExit();
                    }
                    if(proc.ExitCode!=0 || !File.Exists(output))
                        throw new InvalidOperationException((probe?"本机测速未完成。":"本次训练未完成，已有检查点保留。")+
                            "\n"+errors.ToString().Trim());
                }
                if(new FileInfo(output).Length>(probe?200000:24000000))
                    throw new InvalidDataException("返回内容大小异常。");
                string result=File.ReadAllText(output,Payload.Utf8);
                if(probe)
                {
                    ticket.Quote=result;
                    ticket.JobId=Payload.Hex(Payload.Utf8.GetBytes(raw));
                    ticket.Python=python;
                    ticket.ExeId=Payload.Hex(File.ReadAllBytes(python));
                    ticket.Issued=DateTime.UtcNow;
                }
                return result;
            }
            finally
            {
                foreach(string p in new[]{req,quote,output,output+".partial"})
                    try{File.Delete(p);}catch(IOException){}catch(UnauthorizedAccessException){}
                try{Directory.Delete(folder,false);}catch(IOException){}catch(UnauthorizedAccessException){}
            }
        }
    }
}

