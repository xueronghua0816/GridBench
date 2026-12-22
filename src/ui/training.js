// The three screens form a consent boundary. Changing any input invalidates the quote.
let fitDraft=null,trainingEnv='',fitQuote=null,pendingFit=null,fitClock=null;
let bundleEdition='cpu',automaticBackend='cpu';
const editionName=k=>({cpu:'CPU',cu128:'CUDA 12.8',cu130:'CUDA 13.0'})[k]||'CPU';
const libraryText=()=>`内置 Python ${DATA.runtime} · NumPy ${DATA.portable.numpy} · PyTorch ${DATA.portable.torch}`;
const FIT_LABELS={generated:'独立模拟日',holdout:'按日期留出',replay:'同样本复算'};
const fitSteps=idx=>`<div class="fitSteps">${['数据划分','本机测速','确认训练'].map((v,i)=>
 `<div class="${i===idx?'active':i<idx?'past':''}"><span>${i<idx?icon('Check',13):i+1}</span>${v}</div>`).join('<i></i>')}</div>`;
function duration(seconds,precise=false){
 if(!numeric(seconds)||seconds<0)return '待估算';
 let n=Math.max(1,Math.round(seconds));
 if(n<60)return n+' 秒';
 let minutes=precise?Math.floor(n/60):Math.round(n/60);
 if(minutes<60)return minutes+' 分钟'+(precise?' '+n%60+' 秒':'');
 const hours=Math.floor(minutes/60),rest=minutes%60;
 return (hours>=24?Math.floor(hours/24)+' 天 ':'')+(hours%24||hours<24?hours%24+' 小时':'')+(rest?' '+rest+' 分钟':'');
}
const numbers=(label,id,value,min,max,other='')=>`<label class="fieldLabel">${label}<input type="number" id="${id}" value="${esc(value)}" min="${min}" max="${max}" ${other}></label>`;
function initFit(rows,source,noise){
 const n=rows.length,split=n>1?'holdout':noise?'generated':'replay';
 const d={format:'GridBenchFit/1',source,profiles:rows,split,noise,device:'auto',
  n_train:100,n_valid:20,n_test:100,sd:[5,8,5],tau:[60,30,30],seed:53001,runs:3};
 return setSplit(d,split);
}
function setSplit(d,split){
 const n=d.profiles.length;d.split=split;
 if(split==='generated'){
  d.noise=true;d.n_train=100;d.n_valid=20;d.n_test=n===1?100:n;
 }else if(split==='holdout'){
  d.n_train=Math.max(1,Math.floor(n*.6));d.n_valid=n===2?0:Math.max(1,Math.floor(n*.2));d.n_test=n-d.n_train-d.n_valid;
 }else{d.noise=false;d.n_train=n;d.n_valid=0;d.n_test=n}
 d.runs=d.n_valid?3:1;
 return d;
}
function profileDialog(noise=false){
 fitDraft=initFit(sceneDraft.rows,sceneDraft.source,noise);
 showSplit();
}
function editFit(spec){
 fitDraft=structuredClone(validateSpec(spec));
 sceneDraft={source:spec.source,rows:fitDraft.profiles,title:'已保存的训练配置'};
 showSplit();
}
function showSplit(){
 fitQuote=null;
 const d=fitDraft,n=d.profiles.length;
 const choices=[...(n>1?[['holdout','按日期留出 · 分开训练、验证与测试']]:[]),
  ['generated','公开模板 · 分别生成三组随机日'],['replay','同样本复算 · 仅用于调试']];
 const replay=d.split==='replay',generated=d.split==='generated';
 modal('自定义场景与离线训练',fitSteps(0)+`
 <div class="between wrap"><h3 class="ell">${esc(sceneDraft.title)}</h3>${tag(n+' 个输入日 · 每日 288 步','ok','CircleCheck')}</div>
 <label class="fieldLabel">日期用途${select('fitSplit',choices,d.split,'日期用途')}</label>
 <div class="grid3 fitInputs">
 ${numbers('训练日','fitTrain',d.n_train,1,100,replay?'disabled':'data-input="splitCount"')}
 ${numbers('验证日','fitValid',d.n_valid,generated?1:0,100,replay?'disabled':'data-input="splitCount"')}
 ${numbers('测试日','simulationDays',d.n_test,1,100,generated&&n===1?'':'disabled')}
 </div>
 <div id="fitExplanation"></div>
 <label class="option fitNoise"><input type="checkbox" id="addNoise" data-change="noise" ${d.noise?'checked':''}>
 <span><b>加入时间相关的上下波动</b><p>使用相互独立的 AR(1) 扰动，光伏上限 0.8 MW。</p></span></label>
 <div class="fitNoiseSettings" id="noiseBox" ${d.noise?'':'hidden'}>
 <div class="grid3 fitInputs">${['负荷','光伏','电价'].map((t,k)=>`<div class="vstack">
 ${numbers(t+'标准差 / %','sd'+k,d.sd[k],0,100,'step="any"')}
 ${numbers('相关时间 / 分钟','tau'+k,d.tau[k],1,1440,'step="any"')}</div>`).join('')}</div>
 <div class="between">${numbers('起始随机种子','sceneSeed',d.seed,0,4294967295)}
 <span class="sm">验证与测试分别偏移 10,000、20,000</span></div>
 </div>
 <div class="sm">网架、光伏位置、三台电池及全部物理参数已锁定。此步不会启动训练。</div>`,
 btn('取消','','close')+btn('选择设备与测速','ArrowRight','fitSetup','primary'),690);
 splitHint();
}
function readDraft(){
 const d=fitDraft;
 if(!by('fitTrain'))return d;
 const n=id=>by(id).valueAsNumber;
 d.n_train=n('fitTrain');d.n_valid=n('fitValid');d.n_test=n('simulationDays');
 d.noise=by('addNoise').checked;
 if(d.noise){
  d.seed=n('sceneSeed');d.sd=[0,1,2].map(i=>n('sd'+i));d.tau=[0,1,2].map(i=>n('tau'+i));
 }
 if(!d.n_valid)d.runs=1;
 return d;
}
function splitHint(){
 const d=fitDraft,el=by('fitExplanation');
 if(d.split==='holdout'){
  const left=d.profiles.length-by('fitTrain').valueAsNumber-by('fitValid').valueAsNumber;
  by('simulationDays').value=left;
  el.innerHTML=note(left<1?'请至少留出 1 个测试日。':'日期升序排列，最早一组用于训练，下一组用于选模，最后 '+left+' 日仅用于测试。典型曲线只由训练组计算。',left<1?'alert':'note');
 }else if(d.split==='generated')el.innerHTML=note('输入作为事先公开的模板。B 学习模板均值，R 学习随机训练日。验证日和测试日使用独立随机序列。');
 else el.innerHTML=note('原始曲线同时用于训练与复算。使用固定种子和最后一轮，关闭胜负与推断区间。需要独立模拟日时，请打开扰动。','alert');
}
inputs.splitCount=splitHint;
changes.fitSplit=v=>{readDraft();setSplit(fitDraft,v);showSplit()};
changes.noise=(v,el)=>{
 const d=readDraft();
 if(d.split==='replay'&&el.checked)setSplit(d,'generated');
 else if(d.split==='generated'&&!el.checked)setSplit(d,d.profiles.length>1?'holdout':'replay');
 showSplit();
};
act.fitBack=showSplit;
act.fitSetup=async()=>{
 const d=validateSpec(readDraft());
 fitQuote=null;
 if(bridge&&!trainingEnv)trainingEnv=await askNative('trainerInfo')||'';
 if(d===fitDraft&&dlg.open)showSetup();
};
const roleText=p=>`训练 ${p.n_train} 日　验证 ${p.n_valid} 日　测试 ${p.n_test} 日`;
function showSetup(){
 fitQuote=null;
 const d=fitDraft,local=!trainingEnv,canCuda=!local||automaticBackend!=='cpu';
 const devices=[['auto',canCuda?'自动 · 优先 CUDA':'自动 · 使用 CPU'],['cpu','CPU · 多线程']];
 if(canCuda||d.device==='cuda')devices.push(['cuda',canCuda?'NVIDIA 显卡 · CUDA':'CUDA · 当前不可用']);
 const blocked=!canCuda&&d.device==='cuda';
 const envName=trainingEnv||libraryText();
 const space=(d.device==='cpu'||!canCuda)?'0.7':bundleEdition==='cu128'?'5':'3.2';
 modal('按本机性能估算用时',fitSteps(1)+`
 <div class="fitSummary"><div class="between wrap"><b>${FIT_LABELS[d.split]}</b>${tag('IEEE 33','blue')}</div><p>${roleText(d)}</p></div>
 <div class="grid2">
 <label class="fieldLabel">计算设备${select('fitDevice',devices,d.device,'计算设备')}</label>
 <label class="fieldLabel">训练种子${select('fitRuns',[...(d.n_valid?[[3,'原实验 · 3 个种子']]:[]),[1,'固定单种子 · 202612']],d.runs,'训练种子')}</label></div>
 <div class="vstack"><div class="between wrap"><h3>训练环境</h3>${tag(local?'随软件提供 · '+editionName(bundleEdition):'外部环境',local?'ok':'blue')}</div>
 <div class="nativePath"><button class="pathBox" data-act="chooseTrainer"><span class="pathLabel" title="${esc(envName)}">${esc(envName)}</span>${icon('FolderOpen',17)}</button>
 ${local?btn('更换环境','Terminal','chooseTrainer','small'):btn('切回内置','RotateCcw','bundledTrainer','small')}</div>
 <p>${local?'无需安装。首次使用时自动解压，请预留约 '+space+' GiB，之后复用本机缓存。':'请使用可信的 Python 3.11+ 环境，需已安装 NumPy 和 PyTorch。点击路径可更换。'}</p>
 ${blocked?note('当前无法使用原配置的 CUDA。请改为自动或 CPU，重新测速。','alert'):
   local&&bundleEdition!=='cpu'&&!canCuda?note('没有检测到兼容的 NVIDIA 驱动，自动模式将使用内置 CPU 环境。','alert'):''}
 <details class="specDetails"><summary>计算量与设备说明</summary>
 <p>${local&&bundleEdition==='cpu'?'当前为通用 CPU 版。需要显卡加速时，可选用 CUDA 完整包或切换已有环境。':''}CPU 全量训练可能需要数天。请保持电源连接，避免休眠。</p>
 <p>每个种子都从头训练 B（960 个 epoch，6 次刷新）和 R（100 轮，每轮 18 个 epoch）。每步在 41³ 个联合动作中检查可行性。</p></details></div>
 ${note('测速会在本机执行短时计算，只使用临时张量，不更新权重。完成后先显示预计用时，由你确认是否训练。','note','Gauge')}`,
 btn('上一步','ArrowLeft','fitBack')+btn('保存配置','Save','saveFitPlan')+btn('开始本机测速','Gauge','startProbe','primary','',blocked?'disabled':''),700);
}
changes.fitDevice=v=>{fitDraft.device=v;fitQuote=null;showSetup()};
act.bundledTrainer=async()=>{await askNative('bundledTrainer');trainingEnv='';showSetup()};
changes.fitRuns=v=>{fitDraft.runs=Number(v);fitQuote=null};
act.saveFitPlan=()=>saveJson('GB33-training-plan.json',validateSpec(fitDraft));
act.chooseTrainer=async()=>{
 const v=await askNative('chooseTrainer');if(v){trainingEnv=v;showSetup()}
};
act.returnSetup=showSetup;
function stageBars(stages){
 const max=Math.max(...Object.values(stages),.001);
 return `<div class="fitBars">${FIT_KEYS.map(k=>`<div><span>${STAGE_NAMES[k]}</span><i><b style="width:${Math.max(0,Math.min(100,stages[k]*100/max))}%"></b></i><strong>${stages[k]?duration(stages[k]):'不适用'}</strong></div>`).join('')}</div>`;
}
function acceptQuote(q,p,id){
 ensure(q?.version===DATA.version&&q.job_id===id&&typeof q.device?.name==='string'&&
  [q.lower,q.seconds,q.upper,q.measured_at,q.probe_seconds,q.free_gib,q.disk_gib].every(n=>numeric(n)&&n>0)&&
  q.lower<=q.seconds&&q.seconds<=q.upper&&FIT_KEYS.every(k=>numeric(q.stages?.[k])&&q.stages[k]>=0),'未获得有效的本机测速结果，请重新测速。');
 verifyPlan(p,q.plan);
 return q;
}
function showEstimate(){
 const {q}=fitQuote,d=fitDraft,can=q.free_gib>=q.disk_gib;
 const gpu=q.device.device==='cuda';
 modal('确认本次离线训练',fitSteps(2)+`
 <div class="fitEstimate">
 <div class="between wrap"><span class="tight">${icon('Clock3',16)} 预计总用时</span>${tag('测速用时 · '+f(q.probe_seconds,1)+' 秒','ok','CircleCheck')}</div>
 <div class="fitBig">约 ${duration(q.seconds)}</div>
 <div class="sm">参考范围　${duration(q.lower)} 至 ${duration(q.upper)}</div></div>
 <div class="between wrap"><b class="tight">${icon('Cpu',16)} ${esc(q.device.name)}</b>
 ${tag(gpu?'CUDA · 可用显存 '+f(q.device.vram_free_gib,1)+' GiB':'CPU · '+Number(q.device.threads)+' 线程','blue')}</div>
 <p>${roleText(d)}　·　${d.runs} 个种子　·　预计需要 ${f(q.disk_gib)} GiB 磁盘空间</p>
 ${stageBars(q.stages)}
 ${!can?note('可用磁盘不足，请清理空间后重新测速。','alert error'):''}
 ${q.plan.exposed?note('样本有重复或与训练数据重合，结果仅供复算，关闭胜负统计。','alert'):''}
 ${q.resume?note('找到匹配的检查点，已完成约 '+f(q.resume.percent,1)+'%。续训预计还需 '+duration(q.resume.remaining)+'。','note','History'):''}
 <div class="fitFine">估算含全部种子和测试回放，实际用时会受负载和散热影响。测速结果在本次会话内有效 1 小时。<br>确认后才开始训练。可以中途停止。完成后自动保存到本机训练记录。</div>`,
 btn('取消','','close')+btn('调整配置','Settings2','returnSetup')+
 btn(q.resume?'从头训练':'确认并开始训练','Play','confirmTraining',q.resume?'':'primary','train',can?'':'disabled')+
 (q.resume?btn('确认续训','History','confirmTraining','primary','resume',can?'':'disabled'):''),700);
}

