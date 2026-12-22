using System;
using System.IO;
using System.Drawing;
using System.Threading;
using System.Threading.Tasks;
using System.Runtime.Serialization;
using System.Windows.Forms;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Web.WebView2.Core;

namespace GridBench
{
    [DataContract]
    sealed class Request
    {
        [DataMember] public string op { get;set; }
        [DataMember] public string text { get;set; }
        [DataMember] public string name { get;set; }
        [DataMember] public string id { get;set; }
        [DataMember] public int days { get;set; }
        [DataMember] public bool value { get;set; }
        [DataMember] public bool custom { get;set; }
        [DataMember] public bool external { get;set; }
        [DataMember] public int ticket { get;set; }
    }
    [DataContract]
    sealed class Reply
    {
        [DataMember] public string op { get;set; }
        [DataMember] public string text { get;set; }
        [DataMember] public int ticket { get;set; }
        [DataMember] public int count { get;set; }
    }
    sealed class MainWindow : Form
    {
        const string AppUrl="https://gridbench.invalid/index.html";
        const string Product="GridBench   ·   IEEE 33 光储调度";
        readonly WebView2 view;
        readonly Label splash;
        readonly System.Windows.Forms.Timer testTimeout;
        CoreWebView2 core;
        CancellationTokenSource current;
        string customPolicy, externalInterpreter, trainingPython;
        TrainingTicket trainingTicket;
        string activeMode;
        bool loaded, confirmExit, closing, saving;
        public MainWindow()
        {
            Text=Product;
            Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            AutoScaleMode=AutoScaleMode.Dpi;
            var area=Screen.PrimaryScreen.WorkingArea;
            StartPosition=FormStartPosition.CenterScreen;
            MinimumSize=new Size(Math.Min(area.Width,940),Math.Min(area.Height,660));
            Size=new Size(Math.Min(1490,area.Width-34),Math.Min(991,area.Height-34));
            if(area.Width<1530||area.Height<925)WindowState=FormWindowState.Maximized;
            BackColor=Color.FromArgb(244,246,249);
            splash=new Label{Dock=DockStyle.Fill,TextAlign=ContentAlignment.MiddleCenter,
              ForeColor=Color.FromArgb(5,112,105),Font=new Font("Microsoft YaHei UI",16,FontStyle.Bold),
              Text="GridBench\r\n正在载入配电网算例…"};
            view=new WebView2 {Dock=DockStyle.Fill,DefaultBackgroundColor=BackColor,AllowExternalDrop=true};
            Controls.Add(view); Controls.Add(splash); splash.BringToFront();
            if(Program.Test){ShowInTaskbar=false;Opacity=0;WindowState=FormWindowState.Normal;}
            testTimeout=new System.Windows.Forms.Timer{Interval=Program.Test?165000:50000};
            testTimeout.Tick+=delegate{Fail(new TimeoutException("初始化超时，未收到界面响应。"));};
            Shown+=Initialize;
            FormClosing+=OnClosing;
        }

        async void Initialize(object sender,EventArgs e)
        {
            try{
                testTimeout.Start();
                var loader=Payload.RuntimePart("WebView2Loader.dll",Payload.Read("WebView2Loader.dll"));
                CoreWebView2Environment.SetLoaderDllFolderPath(Path.GetDirectoryName(loader));
                string profile=Path.Combine(Payload.DataDir,Program.Test?"WebViewTest":"WebView");
                Directory.CreateDirectory(profile);
                var options=new CoreWebView2EnvironmentOptions("--disable-background-networking --disable-sync --disable-component-update --no-first-run");
                var env=await CoreWebView2Environment.CreateAsync(null,profile,options);
                await view.EnsureCoreWebView2Async(env);
                core=view.CoreWebView2;
                var settings=core.Settings;
                settings.AreDevToolsEnabled=false;
                settings.AreHostObjectsAllowed=false;
                settings.AreDefaultContextMenusEnabled=false;
                settings.AreBrowserAcceleratorKeysEnabled=false;
                settings.AreDefaultScriptDialogsEnabled=false;
                settings.IsStatusBarEnabled=false;
                settings.IsWebMessageEnabled=true;
                settings.IsPasswordAutosaveEnabled=false;
                settings.IsGeneralAutofillEnabled=false;
                settings.IsZoomControlEnabled=true;
                core.WebMessageReceived+=OnMessage;
                core.ProcessFailed+=delegate(object o,CoreWebView2ProcessFailedEventArgs ev){
                    if(!closing&&(ev.ProcessFailedKind==CoreWebView2ProcessFailedKind.BrowserProcessExited||
                      ev.ProcessFailedKind==CoreWebView2ProcessFailedKind.RenderProcessExited))
                        Fail(new InvalidOperationException("界面进程已退出。"));
                };
                core.NavigationStarting+=delegate(object o, CoreWebView2NavigationStartingEventArgs ev){
                    if(ev.Uri!=AppUrl||loaded)ev.Cancel=true;
                };
                core.NewWindowRequested+=delegate(object o,CoreWebView2NewWindowRequestedEventArgs ev){ev.Handled=true;};
                core.PermissionRequested+=delegate(object o,CoreWebView2PermissionRequestedEventArgs ev){ev.State=CoreWebView2PermissionState.Deny;};
                core.DownloadStarting+=delegate(object o,CoreWebView2DownloadStartingEventArgs ev){ev.Cancel=true;};
                core.AddWebResourceRequestedFilter("*",CoreWebView2WebResourceContext.All);
                core.WebResourceRequested+=delegate(object o,CoreWebView2WebResourceRequestedEventArgs ev){
                    if(ev.Request.Uri==AppUrl && ev.Request.Method=="GET" && ev.ResourceContext==CoreWebView2WebResourceContext.Document){
                        ev.Response=env.CreateWebResourceResponse(new MemoryStream(Payload.Read("index.html"),false),200,"OK",
                            "Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer");
                    }
                    else ev.Response=env.CreateWebResourceResponse(null,403,"Forbidden","Cache-Control: no-store");
                };
                core.NavigationCompleted+=delegate(object o,CoreWebView2NavigationCompletedEventArgs ev){
                    if(!ev.IsSuccess&&!loaded)Fail(new InvalidOperationException("无法载入内置界面。"+ev.WebErrorStatus));
                };
                core.Navigate(AppUrl);
            }catch(Exception ex){Fail(ex);}
        }

        void Fail(Exception e)
        {
            if(closing)return;
            testTimeout.Stop();confirmExit=false;Program.Fatal(e);closing=true;Close();
        }
        void OnClosing(object sender,FormClosingEventArgs e)
        {
            if(!closing && !Program.Test && (confirmExit||current!=null) && e.CloseReason==CloseReason.UserClosing)
            {
                string msg=current!=null?(activeMode=="probe"?"本机测速进行中，停止并退出？":
                    activeMode!=null?"离线训练仍在运行。停止并退出？已完成的检查点可用于续训。":"策略仍在运行。停止任务并退出？"):
                    "当前有未保存的评测或输入。退出会丢失本次会话。仍要退出？";
                if(MessageBox.Show(this,msg,"GridBench",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes){e.Cancel=true;return;}
            }
            closing=true;
            testTimeout.Stop();
            if(current!=null)current.Cancel();
        }
        protected override void Dispose(bool disposing)
        {
            if(disposing){closing=true;if(current!=null)current.Cancel();if(testTimeout!=null)testTimeout.Dispose();}
            base.Dispose(disposing);
        }
        void Send(string op,string text,int ticket,int count=0)
        {
            if(closing||IsDisposed||core==null)return;
            if(InvokeRequired)
            {
                try{BeginInvoke((Action)(()=>Send(op,text,ticket,count)));}catch(InvalidOperationException){}
                return;
            }
            core.PostWebMessageAsString(Payload.Serialize(new Reply{op=op,text=text??"",ticket=ticket,count=count}));
        }

        static void ValidateName(string name,bool sdk)
        {
            if(String.IsNullOrEmpty(name) || name.Length>150 || Path.GetFileName(name)!=name ||
                !Regex.IsMatch(name,@"^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(csv|json|zip)$") ||
                (Path.GetExtension(name)==".zip")!=sdk)
                throw new InvalidDataException("导出文件名不受支持。");
        }
        async Task Save(Request req)
        {
            if(saving)throw new InvalidOperationException("请等待上一次保存完成。");
            saving=true;
            try
            {
                bool sdk=req.op=="sdk";
                ValidateName(req.name,sdk);
                var ext=Path.GetExtension(req.name);
                string path;
                using(var select=new SaveFileDialog{FileName=req.name,DefaultExt=ext.Substring(1),
                    Filter=ext.Substring(1).ToUpperInvariant()+" 文件|*"+ext,
                    OverwritePrompt=true,AddExtension=true,RestoreDirectory=true,CheckPathExists=true,Title="保存到本机"})
                {
                    if(select.ShowDialog(this)!=DialogResult.OK){Send("cancelled","",req.ticket);return;}
                    path=select.FileName;
                }
                if(!String.Equals(Path.GetExtension(path),ext,StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("请保留原有的 "+ext+" 扩展名。");
                await Task.Run(delegate{
                    byte[] bytes=sdk?PolicyRunner.Sdk(req.text,req.id):Payload.Utf8.GetBytes(req.text);
                    string temp=path+"."+Guid.NewGuid().ToString("N")+".tmp";
                    try{
                        File.WriteAllBytes(temp,bytes);
                        if(File.Exists(path))File.Replace(temp,path,null);
                        else File.Move(temp,path);
                    }finally{if(File.Exists(temp))File.Delete(temp);}
                });
                Send("saved",Path.GetFileName(path),req.ticket);
            }finally{saving=false;}
        }
        void Pick(bool interpreter,int ticket,bool forTraining=false)
        {
            if(current!=null||Program.Test)throw new InvalidOperationException("当前不能选择文件。");
            using(var select=new OpenFileDialog {
                Title=interpreter?"选择已有环境中的 python.exe":"选择你信任的 Python 策略",
                Filter=interpreter?"Python 解释器|python.exe":"Python 脚本 (*.py)|*.py",
                CheckFileExists=true,CheckPathExists=true,Multiselect=false,RestoreDirectory=true})
            {
                if(select.ShowDialog(this)!=DialogResult.OK){Send("cancelled","",ticket);return;}
                string path=Path.GetFullPath(select.FileName);
                if(interpreter){
                    if(!String.Equals(Path.GetFileName(path),"python.exe",StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("请选择名为 python.exe 的解释器。");
                    if(forTraining){trainingPython=path;trainingTicket=null;}
                    else externalInterpreter=path;
                }else{
                    if(!String.Equals(Path.GetExtension(path),".py",StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("请选择 .py 文件。");
                    customPolicy=path;
                }
                Send("chosen",path,ticket);
            }
        }
        async Task Training(Request r)
        {
            if(Program.Test)throw new InvalidOperationException("桌面自检禁止启动训练和测速进程。");
            if(current!=null)throw new InvalidOperationException("请先结束当前任务。");
            string mode=r.op,python=trainingPython;
            bool probe=mode=="probe";
            if(probe)
            {
                trainingTicket=null;
                string msg="测速将调用下列本机环境\n\n"+(python??"GridBench 内置 Python")+
                    "\n\n请确认该解释器及其依赖可信。测速只做本机计算，不会启动正式训练。是否开始测速？";
                if(python!=null && MessageBox.Show(this,msg,"本机测速",MessageBoxButtons.YesNo,MessageBoxIcon.Question,
                   MessageBoxDefaultButton.Button2)!=DialogResult.Yes){Send("cancelled","",r.ticket);return;}
            }
            else if(!r.value || trainingTicket==null || r.id!=trainingTicket.JobId)
                throw new InvalidOperationException("请先完成本机测速并确认本次训练。");
            var bound=probe?new TrainingTicket():trainingTicket;
            using(var cancel=new CancellationTokenSource())
            {
                current=cancel;
                activeMode=mode;
                try{
                    string result=await Task.Run(delegate{
                        if(python==null){
                            string edition=PortableRuntime.Mode(r.name);
                            python=PortableRuntime.Ensure(edition,cancel.Token,detail=>{
                                var update=Payload.Serialize(detail);
                                Send("progress","{\"stage\":\"environment\",\"detail\":"+update+"}",r.ticket);
                            });
                        }
                        return TrainingRunner.Execute(mode,r.text,python,bound,cancel.Token,
                            msg=>Send("progress",msg,r.ticket));
                    });
                    if(cancel.IsCancellationRequested)Send("cancelled","",r.ticket);
                    else{
                        trainingTicket=probe?bound:null;
                        Send(probe?"timing":"trained",result,r.ticket);
                    }
                }catch(OperationCanceledException){Send("cancelled","",r.ticket);}
                finally{current=null;activeMode=null;if(!probe)trainingTicket=null;}
            }
        }
        void PickTrained(int ticket)
        {
            if(current!=null||Program.Test)throw new InvalidOperationException("当前不能选择文件。");
            Directory.CreateDirectory(TrainingRunner.Saved);
            using(var sel=new OpenFileDialog{Title="打开本机训练场景或待续配置",InitialDirectory=TrainingRunner.Saved,
                  Filter="训练记录 (*.json)|*.json|已训练场景|*-scene.json|待续配置|*-training-plan.json",CheckFileExists=true,RestoreDirectory=true}){
                if(sel.ShowDialog(this)!=DialogResult.OK){Send("cancelled","",ticket);return;}
                var f=new FileInfo(sel.FileName);
                if(f.Length>32000000 || !String.Equals(f.Extension,".json",StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("请选择有效的训练场景或配置 JSON。");
                Send("scene",File.ReadAllText(f.FullName,Payload.Utf8),ticket);
            }
        }
        async Task Run(Request r)
        {
            if(current!=null)throw new InvalidOperationException("已有策略在运行。");
            if(r.custom && customPolicy==null)throw new InvalidOperationException("请先选择自己的策略。");
            if(r.external && externalInterpreter==null)throw new InvalidOperationException("请先选择 Python 解释器。");
            string script=r.custom?customPolicy:null,python=r.external?externalInterpreter:null;
            if(script!=null||python!=null)
            {
                string text="请核对即将执行的本地代码。\n\n策略　"+(script??(r.value?"内置估值示例":"内置分时策略"))+
                    "\n解释器　"+(python??("GridBench 内置 Python · "+PortableRuntime.Description(PortableRuntime.Automatic())))+
                    "\n\n脚本拥有当前用户的本机权限，可能读取或修改文件、发起网络请求。请只运行你信任的代码。是否继续？";
                if(Program.Test||MessageBox.Show(this,text,"确认运行本机策略",MessageBoxButtons.YesNo,
                   MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes){Send("cancelled","",r.ticket);return;}
            }
            using(var cancel=new CancellationTokenSource())
            {
                current=cancel;
                try{
                    string record=await Task.Run(()=>PolicyRunner.Run(r.text,r.id,r.days,script,python,r.value,cancel.Token,
                        (count,msg)=>Send("progress",msg,r.ticket,count)));
                    if(cancel.IsCancellationRequested)Send("cancelled","",r.ticket);
                    else Send("record",record,r.ticket);
                }catch(OperationCanceledException){Send("cancelled","",r.ticket);}
                finally{current=null;}
            }
        }
        async void OnMessage(object sender,CoreWebView2WebMessageReceivedEventArgs e)
        {
            if(e.Source!=AppUrl||closing)return;
            int ticket=0;
            try
            {
                string encoded=e.TryGetWebMessageAsString();
                if(encoded.Length>50*1024*1024)throw new InvalidDataException("输入超出允许的大小。");
                Request r=Payload.Deserialize<Request>(encoded);
                ticket=r.ticket;
                // Leave the WebView2 callback before opening modal Windows dialogs.
                await Task.Yield();
                if(closing)return;
                switch(r.op)
                {
                    case "ready":
                        if(loaded)return;
                        loaded=true;splash.Hide();view.BringToFront();view.Focus();
                        Send("bundle",PortableRuntime.Info(),0);
                        if(Program.Test)Send("selftest","",0);
                        else testTimeout.Stop();
                        break;
                    case "state":confirmExit=r.custom;break;
                    case "choosePolicy":Pick(false,ticket);break;
                    case "choosePython":Pick(true,ticket);break;
                    case "trainerInfo":Send("env",trainingPython,ticket);break;
                    case "bundledTrainer":
                        if(current!=null)throw new InvalidOperationException("请先结束当前任务。");
                        trainingPython=null;trainingTicket=null;Send("env","",ticket);break;
                    case "chooseTrainer":Pick(true,ticket,true);break;
                    case "trainedFiles":PickTrained(ticket);break;
                    case "probe":case "train":case "resume":await Training(r);break;
                    case "run":await Run(r);break;
                    case "stop":if(current!=null)current.Cancel();break;
                    case "save":case "sdk":
                        if(Program.Test)throw new InvalidOperationException("自检期间禁止外部保存。");
                        await Save(r);break;
                    case "done":
                        if(!Program.Test)return;
                        Console.WriteLine(r.text);
                        Program.Code=r.custom?0:5;
                        closing=true;Close();break;
                    case "fatal":Fail(new InvalidOperationException(r.text));break;
                    default:throw new InvalidDataException("不支持的操作。");
                }
            }
            catch(Exception ex){Send("error",ex.GetBaseException().Message,ticket);}
        }
    }
}
