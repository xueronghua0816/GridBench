function displayProgress(){
 const x=pendingFit;if(!x||!by('fitElapsed'))return;
 const elapsed=(performance.now()-x.start)/1000;
 by('fitElapsed').textContent=elapsed<1?'0 秒':duration(elapsed,true);
 if(!x.probe&&by('fitRemaining')){
  const remaining=x.remaining-(performance.now()-x.last)/1000;
  by('fitRemaining').textContent=remaining>0?duration(remaining):'正在重新估算';
 }
}
function drawProgress(probe){
 const x=pendingFit;
 const label=probe?'本机测速':'正在离线训练';
 modal(label,`<div class="between wrap"><b id="fitStage">${probe?'启动本机环境':'核对数据、设备与测速记录'}</b><b id="fitPercent">0%</b></div>
 <div class="progress"><span id="fitMeter" style="width:0%"></span></div>
 <div id="fitDetail" class="detailsText">${probe?'只做计时，完成后等待确认。':'准备训练目录和检查点。'}</div>
 <div class="fitSummary grid2"><div><span class="sm">本次已用时间</span><h3 id="fitElapsed">0 秒</h3></div>
 <div><span class="sm">${probe?'测速项目':'预计剩余'}</span><h3 id="fitRemaining">${probe?'0 / 6':duration(x.remaining)}</h3></div></div>
 ${probe?note('正在测量潮流、标签生成、网络与策略回放性能。测速结束后不会自动训练。','note','Gauge'):
  `<div class="fitChecklist">${FIT_KEYS.map(k=>`<div data-fraction="${k}"><span>${STAGE_NAMES[k]}</span><i>等待</i></div>`).join('')}</div>
  ${note('请保持电脑唤醒。训练配置与已完成的实验会自动保存。中止后可在相同输入和设备下重新测速并续训。','note','History')}`}
 <div id="fitStopPrompt" hidden>${note('确定停止训练？本阶段尚未写入检查点的计算会丢失。','alert')}
 <div class="actions" style="margin-top:10px">${btn('继续等待','','keepFit')+btn('确定停止','X','stopFitNow','soft')}</div></div>`,
 btn(probe?'取消测速':'停止训练','X','stopConverting'),590);
 clearInterval(fitClock);
 fitClock=setInterval(displayProgress,1000);
}
function stepProgress(body){
 const x=pendingFit;
 if(!x||!by('fitStage')||x.stopping)return;
 let msg;try{msg=JSON.parse(body)}catch{return}
 const pct=Math.max(0,Math.min(100,Number(msg.percent)||0));
 by('fitStage').textContent=STAGE_NAMES[msg.stage]||({environment:'准备内置环境',init:'启动环境',complete:'独立复核',probe:'测速完成'})[msg.stage]||msg.stage;
 by('fitDetail').textContent=msg.detail||'正在处理…';
 by('fitMeter').style.width=pct+'%';
 by('fitPercent').textContent=f(pct,pct<1?1:0)+'%';
 if(x.probe)by('fitRemaining').textContent=(msg.step||0)+' / 6';
 else{
  if(numeric(msg.remaining)){x.remaining=msg.remaining;x.last=performance.now()}
  for(const node of dlg.querySelectorAll('[data-fraction]')){
   const key=node.dataset.fraction,val=msg.fractions?.[key]||0;
   node.className=val>=1?'done':key===msg.stage?'working':'';
   node.querySelector('i').textContent=val>=1?'已完成':val>0?f(val*100,1)+'%':key===msg.stage?'处理中':key==='validation'&&!fitDraft.n_valid?'已跳过':'等待';
  }
 }
 displayProgress();
}
function stopConverting(){
 const x=pendingFit;
 if(!x||x.stopping||x.finalizing)return;
 if(x.probe)return act.stopFitNow();
 by('fitStopPrompt').hidden=false;
 by('fitStopPrompt').scrollIntoView({block:'nearest'});
}
act.stopConverting=stopConverting;
act.keepFit=()=>{by('fitStopPrompt').hidden=true};
act.stopFitNow=()=>{
 if(!pendingFit||pendingFit.stopping||pendingFit.finalizing)return;
 pendingFit.stopping=true;
 by('fitStopPrompt').hidden=true;
 by('fitDetail').textContent='正在关闭本次计算进程…';
 post({op:'stop'});
};
dlg.addEventListener('cancel',e=>{if(converting){e.preventDefault();stopConverting()}});
function finishedFit(){
 clearInterval(fitClock);fitClock=null;pendingFit=null;converting=false;
}
function failFit(e,probe){
 finishedFit();fitQuote=null;
 modal(probe?'未能完成本机测速':'本轮训练未完成',note(esc(errText(e)),'alert error','CircleAlert')+
 '<p>已保留当前实验。请检查训练环境、设备与剩余空间，再重新测速。</p>',
 btn('关闭','','close')+btn('返回设置','Settings2','returnSetup','primary'));
}
act.startProbe=async()=>{
 if(jobActive||running||converting)return;
 const p=validateSpec(fitDraft),raw=JSON.stringify(p);
 fitQuote=null;
 converting=true;
 pendingFit={probe:true,start:performance.now()};
 drawProgress(true);
 try{
  const id=await digestText(raw);
  if(pendingFit.stopping){finishedFit();showSetup();return}
  const response=await askNative('probe',{text:raw,id,name:p.device},(n,body)=>stepProgress(body));
  const cancel=pendingFit.stopping||!response;
  finishedFit();
  if(cancel){showSetup();return}
  const q=acceptQuote(JSON.parse(response),p,id);
  fitQuote={raw,id,q,env:trainingEnv};
  showEstimate();
 }catch(e){failFit(e,true)}
};
act.confirmTraining=async mode=>{
 if(jobActive||running||converting)return;
 const bound=fitQuote;
 ensure(bound&&bound.raw===JSON.stringify(fitDraft)&&bound.env===trainingEnv,'数据或环境变化，请重新测速。');
 ensure(mode==='train'||mode==='resume'&&bound.q.resume,'未找到对应的训练检查点。');
 ensure(bound.q.free_gib>=bound.q.disk_gib,'可用磁盘不足，请清理空间后重新测速。');
 ensure(Date.now()/1000-bound.q.measured_at<=3600,'测速已超过 1 小时，请重新测速。');
 fitQuote=null;
 converting=true;
 const now=performance.now();
 pendingFit={probe:false,start:now,last:now,remaining:mode==='resume'?bound.q.resume.remaining:bound.q.seconds};
 drawProgress(false);
 try{
  const response=await askNative(mode,{text:bound.raw,id:bound.id,value:true,name:fitDraft.device},(n,body)=>stepProgress(body));
  if(!response){
   finishedFit();
   modal('已停止训练',note('原实验保持不变。可从“本机训练记录”找到已写入的待续配置。重新测速后，可从最近的检查点继续。'),
    btn('关闭','','close')+btn('保存本次配置','Save','saveFitPlan')+btn('返回设置','Settings2','returnSetup','primary'));
   return;
  }
  pendingFit.finalizing=true;
  by('fitDetail').textContent='正在用统一潮流模型复核动作和费用…';
  const data=await fittedScene(bound.raw,response);
  finishedFit();dlg.close();applyDataset(data);
  showTraining(true);
 }catch(e){failFit(e,false)}
};
function showTraining(done=false){
 const d=custom.training,p=d.plan,q=d.probe;
 modal(done?'训练完成 · 已保存到本机':'离线训练记录',`<div class="between wrap"><h3>${esc(FIT_LABELS[p.split])}</h3>${tag('B + R · 已完成','ok','CircleCheck')}</div>
 <div class="fitSummary"><p>${roleText(JSON.parse(custom.scene.request))}</p><h3>累计用时 ${duration(d.seconds,true)}　·　初始估算 ${duration(q.seconds)}</h3></div>
 ${pair('本机环境',esc(q.device.name))}${pair('训练种子',p.seeds.join(' / '))}
 ${pair('入选模型','种子 '+d.seed+' · B 第 960 轮 · R 第 '+d.round+' 轮')}
 ${pair('选模口径',p.counts[1]?'验证日平均费用最低':'无验证集 · 固定终点')}
 ${p.exposed?note('本实验存在样本重合，结果只作诊断。','alert'):note('测试日未进入训练或验证选模。')}
 <div class="monobar">模型 SHA-256<br>${esc(custom.model_id)}</div>
 <p>训练场景包含原始输入、模型、动作和训练日志。只向算法作者提供接入包时，将另行导出测试输入和公开典型日。</p>`,
 btn('关闭','','close')+btn('训练日志','FileDown','fitLog')+btn('保存训练场景','Save','saveDataset')+
 btn('接入算法','ArrowRight','go','primary','access'),700);
}
act.fitHistory=()=>showTraining(false);
act.fitLog=()=>saveJson('GB33-'+sid.slice(0,8)+'-training.json',custom.training);
act.reconfigure=()=>editFit(JSON.parse(custom.scene.request));

