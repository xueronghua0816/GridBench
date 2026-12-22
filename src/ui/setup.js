function conditions(){
 return [
 ['Network','电网与限值','33 节点 · 首端 1.04 p.u. · 电压 0.95 至 1.05 p.u.'],
 ['BatteryCharging','相同初始状态与日末要求','3 台 0.5 MW / 1 MWh · 各自从 50% 回到 50%'],
 ['CalendarDays','同一天的实际量测',st.scope===1?`测试日 ${st.day} · 288 步 · 只作调试`:rangeLabel()+' · '+ALL.length+' 天 · 每天 288 步'],
 ['Eye','在线可用信息','当前负荷、光伏、电价、各自 SOC 与公开典型曲线。不提供未来实测。'],
 ['SlidersHorizontal','同一动作与约束','SOC 步长 0.2 个百分点 · 正充负放 · 违规即停，不自动修正。'],
 ['Calculator','统一计费','主网购电费（含网损）与储能折损费。内部吞吐每 MWh 计 40 元。']
 ];
}
function conditionList(){return `<div class="conditionList">${conditions().map(([i,h,t])=>`<div class="condition">${icon(i,17)}<div class="grow"><h3>${h}</h3><p>${t}</p></div>${icon('Check',15)}</div>`).join('')}</div>`}
function setupPage(){
 const c=st.cand, plan=c.type==='plan',invalid=!!st.blocked||!comparators().length;
 if(st.blocked)return head('对比设置','当前文件校验未通过。',jump('返回算法接入','access'))+note(esc(st.blocked),'alert error');
 return head('对比设置','锁定相同实验条件，选择需要比较的基线。',btn('返回接入','ArrowLeft','go','','access')+btn('开始评测','Play','run','primary','',invalid?'disabled':''))+
 `<div class="cols"><div class="stack">
 <section class="card"><div class="heading"><h2>${labelIcon('CalendarDays')}评测范围</h2>${tag(st.scope>1?'完整样本':'仅作调试',st.scope>1?'ok':'warn')}</div>
 <div class="padX vstack" style="padding-bottom:16px">
 <div class="grid2" style="gap:10px">${[[1,'单日调试','逐步检查 288 条指令'],...(ALL.length>1?[[ALL.length,scopeText(),'对比 '+f(ALL.length*288,0)+' 个时段']]:[])].map(([key,title,sub])=>`<label class="scopeBox ${st.scope===key?'chosen':''}" style="${key>c.scope?'opacity:.55;cursor:default':''}"><input type="radio" name="scope" value="${key}" data-change="scope" ${st.scope===key?'checked':''} ${key>c.scope?'disabled':''}><span><b>${title}</b><small>${sub}</small></span></label>`).join('')}</div>
 ${st.scope===1?`<div class="between wrap">${dayPicker('setupDay',st.day,candDays())}<span class="sm">${c.scope===1?'当前文件只有一天':'选用当前策略及各基线的同日记录'}</span></div>`:''}</div></section>
 <section class="card"><div class="heading"><h2>${labelIcon('GitCompareArrows')}参评方法</h2><span class="sub">已选 ${selected().length} 个对照</span></div>
 <div class="option fr" style="cursor:default">${icon('User',17)}<div class="shrink"><div class="optionTitle"><span class="ell">${esc(c.name)}</span>${tag(c.example?'示例':'我的算法','ok')}</div><p>${esc(c.source)} · ${plan?'给定计划，不参加在线排名':'逐步调用记录 · 本机自证'}</p></div>${icon('LockKeyhole',15)}</div>
 ${availableMethods().map(id=>`<label class="option"><input type="checkbox" value="${id}" data-change="methods" ${st.sel.includes(id)?'checked':''}>
 <div class="shrink"><div class="optionTitle">${names[id]} ${id==='linear'?tag('示例控制器','blue'):id==='ops'?tag('仅供离线参照','warn'):id==='br'?tag('项目双网','blue'):''}</div><p>${methodDesc(id)}</p></div>
 ${st.ref===id?tag('主对照','ok'):''}</label>`).join('')}
 </section></div>
 <div class="stack">
 ${custom?note('自定义场景的 B 和 R 均为本次训练结果。短视和神经网络控制器使用 41³ 动作空间，线性模板最多 27 个候选。','note gray','Cpu'):''}
 ${c.interface==='value'?note(c.helper===DATA.helper_id?'估值控制器文件标识与模板一致。请确认使用了原控制器，仅替换估值逻辑。与 B、B+R 的差异反映整套策略。':'估值控制器标识缺失或不同。本轮仅比较整套策略，不能把差异归因于估值函数。',c.helper===DATA.helper_id?'note':'alert'):''}
 ${declarePanel()}
 <section class="card"><div class="heading"><h2>${labelIcon('LockKeyhole','blu')}统一实验条件</h2><button class="link" data-act="protocol">查看协议 ${icon('ChevronRight',14)}</button></div><div class="padX">${conditionList()}</div></section>
 <div class="card padded stack">
 <div class="between wrap"><h3>差额计算的主对照</h3>${comparators().length?select('ref',comparators().map(k=>[k,names[k]]),st.ref,'主对照方法'):tag('需要选择基线','err')}</div>
 ${invalid?note('至少勾选一种在线对照。OPS 使用未来实际量测，不能作为在线主对照。','alert error'):note('各策略从相同电量出发，执行自己的动作并更新自己的 SOC。每个方法都使用相同的潮流和费用规则。','note','ShieldCheck')}
 </div>
 </div></div>${footer('对比执行表现。各方法训练数据和计算预算可能不同，架构消融须另行控制。')}`;
}
changes.scope=v=>{st.scope=Number(v);invalidate();render()};
changes.setupDay=v=>{st.day=Number(v);invalidate();render()};
changes.methods=(v,el)=>{
 st.sel=el.checked?[...new Set([...st.sel,v])]:st.sel.filter(k=>k!==v);
 if(!comparators().includes(st.ref))st.ref=comparators()[0]||'';invalidate();render()
};
changes.ref=v=>{st.ref=v;if(st.run)st.run.saved=false;render()};
const delay=ms=>new Promise(r=>setTimeout(r,ms));
let ticket=0,running=false;
act.run=()=>startRun('results');
act.cancel=()=>{st.fromReviewRef=null;ticket++;running=false;dlg.close();toast('评测已取消，没有发布部分结果')};
dlg.addEventListener('cancel',e=>{if(running){e.preventDefault();act.cancel()}});
dlg.addEventListener('close',()=>{if(running&&!dlg.open)act.cancel()});
async function startRun(target){
 if(running)return;
 clearToast();
 ensure(comparators().includes(st.ref)&&!st.blocked,'请先通过接入检查并选择在线基线');
 const stamp=++ticket,candidate=st.cand,days=testDays(),ids=['mine',...selected()],pool={},totals={};
 const progressTitle='正在逐步复算 '+days.length+' 个测试日';
 modal(progressTitle,`<div class="between"><b id="jobName">加载输入</b><b id="percent">0%</b></div><div class="progress"><span id="bar" style="width:0"></span></div>
 <div class="sm" id="jobDetail" aria-live="polite">核对电网、设备、计量口径和日期</div><div class="progressLog" id="completed"></div>
 ${note('逐条检查动作，独立更新 SOC、求交流潮流并复核费用。','note gray','Calculator')}`,btn('取消评测','X','cancel'),550);
 running=true;
 try{
  await delay(36);
  let position=0;
  for(const id of ids){
   if(stamp!==ticket)return;
   const rows=[];by('jobName').textContent=alg(id);
   for(const day of days){
    if(stamp!==ticket)return;
    const record=simulate(id,day,candidate);rows.push(record);
    position++;const pct=Math.round(position/(ids.length*days.length)*100);
    by('bar').style.width=pct+'%';by('percent').textContent=pct+'%';
    if(rows.length%12===0||rows.length===days.length){
     by('jobDetail').textContent='测试日 '+day+' · 已处理 '+position+' / '+ids.length*days.length+' 份日记录';
     await delay(0)
    }
   }
   if(stamp!==ticket)return;
   pool[id]=rows;totals[id]=aggregate(rows);
   by('completed').insertAdjacentHTML('beforeend',`<div class="between runLine"><span class="ell">${esc(alg(id))}</span>${totals[id].ok?tag('通过 '+rows.length+' 天','ok','Check'):tag('有未完成日','err','CircleAlert')}</div>`);
  }
  await delay(140);if(stamp!==ticket)return;
  const errors=pool.mine.filter(x=>!x.ok);
  st.run={ids,days,pool,totals,errors,initialRef:st.fromReviewRef||st.ref,number:++st.runNumber};st.dirty=false;st.fromReviewRef=null;
  st.compareDay=st.traceDay=errors.length?errors[0].day:(days.includes(st.day)?st.day:days[0]);
  st.traceT=errors.length?errors[0].failure.t:st.t;st.wave=days.length===1?'soc':'savings';
  running=false;dlg.close();go(target);
 }catch(e){if(stamp!==ticket)return;st.fromReviewRef=null;running=false;dlg.close();st.reportError=errText(e);modal('评测停止',note(esc(st.reportError),'alert error','CircleAlert'),btn('返回设置','','go','','setup'))}
}

