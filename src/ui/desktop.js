// Native bridge. Only messages from the bundled origin are handled by MainWindow.
const bridge=window.chrome?.webview;
let requestNo=0, jobActive=false, lastDirty=false;
const outstanding=new Map();
function post(msg){bridge?.postMessage(JSON.stringify(msg))}
function askNative(op,body={},progress=null){
 return new Promise((resolve,reject)=>{
  if(!bridge)return reject(new Error('本机操作请在 GridBench.exe 中使用。'));
  const ticket=++requestNo;
  outstanding.set(ticket,{resolve,reject,progress});
  try{post({op,...body,ticket})}catch(e){outstanding.delete(ticket);reject(e)}
 });
}
function updateDirty(){
 const dirty=!!(st.run?!st.run.saved:(!st.cand.example||!!custom));
 if(lastDirty!==dirty){lastDirty=dirty;post({op:'state',custom:dirty})}
}
function connectDesktop(){
 if(!bridge)return;
 bridge.addEventListener('message',evt=>{
  const r=JSON.parse(evt.data);
  if(r.op==='bundle'){[bundleEdition,automaticBackend]=JSON.parse(r.text);return}
  if(r.op==='selftest'){runDiagnostics();return}
  const pending=outstanding.get(r.ticket);
  if(!pending)return;
  if(r.op==='progress'){pending.progress?.(r.count,r.text);return}
  outstanding.delete(r.ticket);
  if(r.op==='error')pending.reject(new Error(r.text));
  else pending.resolve(r.op==='cancelled'?null:r.text);
 });
 post({op:'ready'});
}
async function saveViaHost(name,text,kit=false){
 if(!bridge){
  if(kit){toast('请在 GridBench.exe 内导出接入包。',true);return}
  const data=new Blob([text],{type:'application/octet-stream'}),url=URL.createObjectURL(data);
  const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
  return;
 }
 try{
  const which=st.run;
  const written=await askNative(kit?'sdk':'save',{name,text,id:sid});
  if(!written)return;
  if(name.endsWith('-review.json')&&which&&st.run===which){st.run.saved=true;updateDirty()}
  if(dlg.open){
   const target=dlg.querySelector('.modalBody');
   by('savedInfo')?.remove();
   target?.insertAdjacentHTML('afterbegin','<div id="savedInfo">'+note('已保存 '+esc(written),'note','CircleCheck')+'</div>');
   dlg.scrollTop=0;
  }else toast('已保存 '+written);
 }catch(e){explainError(e)}
}
function runEntry(value){
 return `<div class="runBlock"><div class="grow"><h3>${icon('Cpu',15)} 本机运行</h3><p>${value?'加载自研估值函数或使用线性估值模板。':'选择自己的 .py 文件，或先用内置示例试跑。'}</p></div>
 ${btn('运行 Python','Play','launch','soft')}</div>`;
}
const launchState={script:'',env:'',useScript:false,useEnv:false,n:1};
act.launch=()=>{
 const x=launchState,value=st.tab==='value';
 if(x.n!==1)x.n=ALL.length;
 modal('运行 Python 策略',`<div class="between wrap"><b class="tight">${labelIcon('SquareTerminal')}${value?'后续价值估计 · future_cost':'完整控制器 · decide(obs)'}</b>${tag(C.schema,'blue')}</div>
 <div class="vstack">
 <div class="between"><h3>策略入口</h3><button class="link" data-act="sdk">导出当前接入包 ${icon('Download',14)}</button></div>
 <div class="nativePath"><button class="pathBox" data-act="choosePolicy"><span class="pathLabel">${esc(x.useScript&&x.script?x.script:value?'value_policy.py · 内置估值示例':'policy.py · 内置分时示例')}</span>${icon('FolderOpen',17)}</button>
 ${btn(x.useScript?'更换脚本':'选择 .py','FileCode','choosePolicy','small')}</div>
 ${x.useScript?'<div><button class="link" data-act="defaultPolicy">切回内置示例</button></div>':''}
 </div>
 <div class="vstack"><h3>运行环境</h3>
 <div class="nativePath"><button class="pathBox" data-act="choosePython"><span class="pathLabel">${esc(x.useEnv&&x.env?x.env:libraryText())}</span>${icon('FolderOpen',17)}</button>
 ${btn('选择解释器','Terminal','choosePython','small')}</div>
 ${x.useEnv?'<div><button class="link" data-act="defaultPython">切回内置环境</button></div>':''}
 <p>自研脚本可直接使用内置 NumPy 和 PyTorch。需要其他依赖时再选择自己的 python.exe。</p>
 </div>
 <div class="vstack"><h3>运行范围</h3>
 ${select('nativeDays',[[1,'首日调试 · '+ALL[0]+' · 288 步'],...(ALL.length>1?[[ALL.length,'全部 '+ALL.length+' 日 · '+f(ALL.length*288,0)+' 步']]:[])],x.n,'运行范围')}
 <p>初始化上限 30 秒，每步等待 2 秒。记录生成后在右侧检查响应，再选择对照。</p></div>
 ${note('只运行可信代码。导入结果会替换本次会话的接入记录和评测，必要时请先保存。','alert','ShieldCheck')}`,
 btn('取消','','close')+btn('开始运行','Play','startNative','primary'),675);
};
changes.nativeDays=v=>{launchState.n=Number(v)};
act.choosePolicy=async()=>{
 const picked=await askNative('choosePolicy');if(!picked)return;
 launchState.script=picked;launchState.useScript=true;act.launch();
};
act.choosePython=async()=>{
 const picked=await askNative('choosePython');if(!picked)return;
 launchState.env=picked;launchState.useEnv=true;act.launch();
};
act.defaultPolicy=()=>{launchState.useScript=false;act.launch()};
act.defaultPython=()=>{launchState.useEnv=false;act.launch()};
act.cancelNative=()=>{
 if(!jobActive)return;
 post({op:'stop'});
 if(by('jobReport'))by('jobReport').textContent='正在停止策略和子进程…';
};
dlg.addEventListener('cancel',e=>{if(jobActive){e.preventDefault();act.cancelNative()}});
const closeNormal=act.close;
act.close=()=>{if(jobActive)act.cancelNative();else if(converting)stopConverting();else closeNormal()};
act.startNative=async()=>{
 if(jobActive||running||converting)return;
 const opt=launchState,value=st.tab==='value',days=opt.n;
 jobActive=true;
 modal('正在本机运行',`<div class="between"><b id="jobReport">启动 Python 环境…</b><b id="jobPercent">0%</b></div>
 <div class="progress"><span id="jobLine" style="width:0%"></span></div>
 <p id="lastOutput" class="detailsText">${days} 个日期 · 每天 288 次调用</p>
 ${note('每个模拟日使用独立进程。发生超时或越限时，保留已完成的指令和失败原因。')}`,
 btn('停止运行','X','cancelNative'),560);
 try{
  const record=await askNative('run',{text:activeRaw,id:sid,days,value,custom:opt.useScript,external:opt.useEnv},(done,msg)=>{
   if(!by('jobPercent'))return;
   const p=Math.min(100,Math.round(done/days*100));by('jobLine').style.width=p+'%';
   by('jobPercent').textContent=p+'%';by('jobReport').textContent=done===0?'准备运行环境':'已处理 '+done+' / '+days+' 日';
   by('lastOutput').textContent=msg;
  });
  if(record===null){dlg.close();toast('已取消运行，保留当前记录。');return}
  const bundle=JSON.parse(record),c=parseBundle(bundle);
  c.source=opt.useScript?'本机策略进程':'本机运行的内置示例';
  c.example=!opt.useScript;
  c.live=true;
  st.tab=c.interface==='value'?'value':'py';st.last=null;
  dlg.close();
  setCandidate(c);
  const failure=Array.from(c.days.values()).find(d=>d.failure);
  if(failure){st.day=failure.day;st.t=failure.failure.t;st.cand.preview=null;render()}
  toast(failure?'运行在第 '+failure.day+' 天停止。已定位失败时段。':'已载入 '+c.days.size+' 天策略指令，可设置对比。',!!failure);
 }catch(e){modal('运行未完成',note(esc(errText(e)),'alert error','CircleAlert')+'<p>请检查解释器、脚本路径和依赖环境。原接入记录仍保留。</p>',btn('关闭','','close')+btn('返回设置','Settings2','launch','primary'))}
 finally{jobActive=false}
};
act.saveRecord=()=>{
 const c=st.cand;
 if(c.type==='plan'){
  saveCsv('GB33-actions-'+sid.slice(0,8)+'.csv',[['day','t',...ORDER],...Array.from(c.days.values()).flatMap(d=>d.actions.map((a,t)=>[d.day,t,...a]))]);return;
 }
 saveJson('GB33-policy-'+sid.slice(0,8)+'.gb.json',{
  format:'GridBenchLocal/1',protocol:'step-local-v1',suite_id:sid,policy_sha256:c.sha,action_unit:'MW',
  positive:'charge',order:ORDER,name:c.name,scope:c.scope,interface:c.interface,helper_sha256:c.helper||undefined,
  days:[...c.days.values()]
 });
};
async function runDiagnostics(){
 const facts=[];
 try{
  const ok=(test,label)=>{if(!test)throw new Error(label);facts.push(label)};
  ok(!!by('inspector')&&await digestText(activeRaw)===sid,'Embedded resources and suite identity');
  await startRun('results');
  ok(st.run&&st.run.totals.mine.n===100&&Math.abs(st.run.totals.br.cost-47179.154682947425)<1e-6,'Archive and 100-day AC replay');
  const before=snapshot();
  ok(compareRows().length===708&&stepRows(73001).length===2017,'CSV export tables');
  before.totals.mine.cost=0;
  await importReview(JSON.parse(JSON.stringify(before)));
  ok(Math.abs(st.run.totals.mine.cost-47431.0497669)<1e-5,'Review recalculates daily bills');
  go('access');act.badPlan();
  ok(previewDay().failure?.t===58,'Undervoltage fixture');
  restoreCandidate('py');
  const native=await askNative('run',{text:activeRaw,id:sid,days:1,custom:false,value:false,external:false});
  const candidate=parseBundle(JSON.parse(native));
  ok(Math.abs(simulate('mine',73001,candidate).cost-47715.40007835)<1e-5,'Bundled Python day');
  const csv=profileData(DAYS.slice(0,2)).map(r=>r.join(',')).join('\n');
  const p=validateSpec(initFit(readProfiles(csv),'csv',false));
  ok(p.split==='holdout'&&p.n_train===1&&p.n_test===1&&p.n_valid===0,'Held-out custom days');
  const val=await askNative('run',{text:activeRaw,id:sid,days:1,custom:false,value:true,external:false});
  const parsed=parseBundle(JSON.parse(val));
  ok(Math.abs(simulate('mine',73001,parsed).cost-47773.2230223)<1e-5,'Native estimator on reference day');
  act.typical();
  ok(!!by('fitTrain')&&!fitQuote&&!converting&&!custom,'No auto-training on setup');
  dlg.close();
  let locked=false;
  try{await askNative('train',{text:'{}',value:false})}catch(e){locked=true}
  ok(locked&&!custom&&!converting,'Training cannot start in self-test');
  post({op:'done',custom:true,text:JSON.stringify({ok:true,checks:facts})});
 }catch(e){post({op:'done',custom:false,text:JSON.stringify({ok:false,checks:facts,error:errText(e),stack:e.stack})})}
}
