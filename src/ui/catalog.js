const sceneInfo={load:[0,'负荷倍率','×',4],pv:[1,'光伏出力','MW',4],price:[2,'电价','元/MWh',2]};
function scenesPage(){
 const [k,title,unit,fmt]=sceneInfo[st.sceneView],day=DAYS[byId(st.caseDay)];
 const lines=[{name:'实际输入',color:seriesColor.mine,values:day.series.map(r=>r[k]),fill:true},{name:'公开典型日',color:seriesColor.br,values:C.typical.map(r=>r[k]),dash:true}];
 const meta=custom?custom.payload.provenance:{noise:true,sd:[5,8,5],tau:[60,30,30]};
 return head('场景与数据','自定义量测后先测速，确认训练后再生成本次实验的单网与双网基线。',
  btn('数据格式','BookOpen','sceneHelp')+btn('导出场景','FileDown','exportScene')+btn('导入场景','FileUp','pickProfile','primary'))+
 `<div class="stack">
 <div class="fitStrip"><div><b class="tight">${icon('Gauge',17)} ${custom?'当前使用本机训练模型':'自定义场景 · 本机测速与离线训练'}</b><p>${custom?roleText(JSON.parse(custom.scene.request)):'选择或导入曲线后，先看所需时间。确认之前不会开始训练。'}</p></div>
 <div class="actions fitActions">${btn('本机训练记录','History','trainedFiles','small')}${custom?btn('训练详情','ChartLine','fitHistory','small')+btn('调整配置','Settings2','reconfigure','soft small'):btn('用典型日测速','Gauge','typical','soft small')}</div></div>
 <section class="card padded between wrap">
  <div class="inline">${labelIcon('Database','blu')}<div><h2>${custom?(meta.source==='csv'?'自定义量测':'典型日实验'):'IEEE 33 标准算例'}　${tag(ALL.length+' 天 · '+f(ALL.length*288,0)+' 步','ok')}</h2>
  <p class="detailsText">${custom?'本机已训练 · B 与 B+R · 全动作搜索':'原项目 100 个模拟日 · 6 种历史方法 · 独立复核'}</p></div></div>
  <div class="actions">${btn('CSV 模板','FileDown','template','small')}${custom?btn('新建模拟实验','ChartSpline','typical','soft small'):''}${custom?btn('恢复标准数据','RotateCcw','standard','small'):''}</div>
 </section>
 <section class="card">
 <div class="heading"><h2>${labelIcon('ChartSpline')}典型日与量测</h2><div class="inline wrap">${dayPicker('caseDay',st.caseDay,ALL,'')}${seg('sceneView',[['load','负荷'],['pv','光伏'],['price','电价']],st.sceneView,'数据曲线')}</div></div>
 <div class="padX vstack"><div class="between wrap"><div class="sm">${title}（${unit}）</div>${legend(lines)}</div>
 ${plot('scene',{lines,unit,fmt,yDecimals:k===2?0:2,h:246,marker:st.sceneT,label:title+'曲线',pick:t=>{st.sceneT=t;render()}})}
 <div class="traceTop wrap">${select('sceneT',Array.from({length:288},(_,t)=>[t,time(t)]),st.sceneT,'选择时段')}<span class="grow sub">典型日 <b>${f(C.typical[st.sceneT][k],fmt)}</b></span><span class="grow sub">当时量测 <b>${f(day.series[st.sceneT][k],fmt)}</b></span><span class="grow sub">偏差 <b>${plus(day.series[st.sceneT][k]-C.typical[st.sceneT][k],fmt)} ${unit}</b></span>${btn('导出当日','Download','dayFile','small')}</div></div></section>
 <div class="grid2"><div class="card padded stack">
 <div class="between wrap"><h2>波动设置</h2>${tag(meta.noise?'AR(1) 已启用':'未叠加扰动',meta.noise?'ok':'')}</div>
 <div class="vstack">${pair('当前变量',title)}${meta.noise?pair('标准差（截断前）',meta.sd[k]+'%')+pair('相关时间',meta.tau[k]+' 分钟')+pair('随机种子',custom?meta.seed:'73001 至 73100'):pair('实际值','直接使用原始输入')}${pair('采样步长','5 分钟')}</div>
 </div><div class="card padded stack"><h2>对照条件</h2>
 ${note(custom?'每个策略接收相同的公开典型日与当步量测。训练与测试的划分请见训练详情。':'标准样本已用于原项目复测。需要检验泛化能力时，请导入独立留出的场景。')}
 <div class="between wrap">${btn('查看协议','LockKeyhole','protocol','small')}${jump('查看基线','base')}</div></div></div></div>`;
}
act.sceneView=v=>{st.sceneView=v;render()};
const referenceIds=()=>custom?LIVE_IDS:baselineIds;
function methodDesc(id){
 if(!custom)return methodInfo[id][1];
 const fresh={
  myopic:'在当前可行候选中仅按本步费用选择，保留日末恢复边界。',
  linear:'按公开典型日剩余高电价估算存储能量的价值。',
  b:'用本次典型日从头训练的单网对动作后 SOC 和下一时段估值，控制器加上本步费用并选择最低项。',
  br:'在本次训练的单网 B 上，用新训练的残差网 R 根据当前量测与公开典型日的偏差修正估值。'
 };
 return fresh[id]||methodInfo[id][1];
}
function methodStats(id){
 if(!custom){
  const raw=DATA.baseline[id].daily;
  return {evidence:raw.map(row=>row[0]),ok:true,n:raw.length,cost:mean(raw.map(row=>row[0])),vmin:Math.min(...raw.map(row=>row[3]))};
 }
 if(!custom.stats[id]){
  const rows=ALL.map(d=>simulate(id,d,null));
  custom.stats[id]={...aggregate(rows),evidence:rows.map(r=>r.cost),problem:rows.find(r=>!r.ok)};
 }
 return custom.stats[id];
}
function basePage(){
 const id=st.base,info=methodInfo[id],isNet=['b','br'].includes(id),stats=methodStats(id),dates=ALL;
 return head('基线算法',custom?'本次模型已用当前配置离线训练，按锁定的测试日逐步回放。所有方法使用同一套电网与计费规则。':'查看标准测试日的历史动作与费用。选用新场景后，程序会重新计算对应基线。',
   btn('算法说明','BookOpen','baseHelp')+jump('接入算法','access'))+
 `<div class="cols" style="grid-template-columns:minmax(260px,.7fr) minmax(0,1.65fr)">
 <section class="card baseList"><div class="heading"><h2>方法库</h2>${tag(referenceIds().length+' 种方法')}</div>
 ${referenceIds().map(k=>`<button data-act="baseId" data-val="${k}" class="${k===id?'on':''}" aria-pressed="${k===id}">
 <span class="mark" style="--c:${seriesColor[k]}"></span><span class="grow"><b>${names[k]}</b><small>${methodInfo[k][0]}</small></span>${icon('ChevronRight',15)}</button>`).join('')}</section>
 <div class="stack"><section class="card"><div class="heading"><h2>${labelIcon('Cpu')}${names[id]}</h2>${id==='ops'?tag('全信息 · 仅参照','warn'):tag(custom?'新场景推理':'标准日历史记录','ok','LockKeyhole')}</div>
 <div class="padX stack" style="padding-bottom:19px"><p class="detailsText">${methodDesc(id)}</p>
 <div class="numeric3"><div><small>日均总费用 / 元</small><div class="nvalue">${f(stats.cost)}</div></div><div><small>合格天数</small><div class="nvalue">${stats.n} / ${ALL.length}</div></div><div><small>最低电压 / p.u.</small><div class="nvalue">${f(stats.vmin,7)}</div></div></div>
 ${!stats.ok?note('第 '+stats.problem.day+' 天 '+time(stats.failure.t)+' 首次失败。'+esc(stats.failure.detail)+'。不公布整组均值。','alert error'):dates.length>1?`<div class="sm">${dates.length} 个测试日的费用（元）</div>
 ${plot('baseCost',{lines:[{name:names[id],color:seriesColor[id],values:stats.evidence,fill:true}],unit:'元',yDecimals:0,fmt:2,left:51,dates,h:165,label:'逐日基线费用',pick:i=>{st.caseDay=ALL[i];go('scenes')}})}`:note('当前只有一个日期，日费用仅作运行检查。')}
 <div class="between wrap"><span class="sm">${isNet?'种子 '+(custom?custom.training.seed:202612)+' · 单网第 960 轮'+(id==='br'?' · 校正网第 '+(custom?custom.training.round:100)+' 轮':''):'测试范围 · '+rangeLabel()}</span>
 ${btn('导出基线动作','FileDown','baseActions','small',id,stats.ok?'':'disabled')}</div>
 </div></section>
 <section class="card padded stack"><h2>${custom?'候选动作与适用范围':'结果的适用范围'}</h2>
 ${note(custom?'短视、单网与双网按原项目的每台 41 档动作求解，每步最多检查 68,921 个联合动作。线性估值模板沿用接入包的 27 候选控制器。':'标准算例的历史记录只对原测量序列有效。更换场景后保留单网、双网和规则方法，停用缺少求解器的表格 ADP 和全信息 OPS。')}
 <p class="detailsText">${custom?'想单独比较估值函数时，请保持控制器和候选动作一致。检查训练条件与验证记录可进入“场景与数据 → 训练详情”。':'标准算例按原项目每台 41 档的离散定义复核。全信息方案可预知当天量测，单独报告。'}</p>
 <div class="between wrap">${btn('查看实验协议','FileText','protocol','small')}${jump('切换场景','scenes')}</div></section>
 </div></div>`;
}
act.baseId=id=>{st.base=id;render()};
act.baseHelp=()=>modal('对照方法',`<div class="conditionList">${referenceIds().map(id=>`<div class="condition">${bullet(id,' ')}<div><h3>${names[id]}</h3><p>${methodDesc(id)}</p></div></div>`).join('')}</div>${note('比较估值模块时还需固定候选生成器与训练预算。整套控制策略表现不能单独归因于网络结构。')}`,btn('关闭','','close'));
function methodActions(id,day){
 if(custom)return custom.records[id].get(day).actions;
 return Array.from({length:288},(_,t)=>archived(id,day,t));
}
act.baseActions=id=>{
 ensure(methodStats(id).ok,'存在未完成的日期，无法导出整套动作。');
 const rows=[['day','t',...ORDER],...ALL.flatMap(d=>methodActions(id,d).map((a,t)=>[d,t,...a]))];
 saveCsv('GB33-'+sid.slice(0,8)+'-'+id+'-actions.csv',rows);
};
function methodFailureNote(ids){
 return `<section class="card padded vstack"><h2>有未通过的基线</h2>${ids.map(id=>{
  const fail=st.run.totals[id];
  return `<div class="between wrap"><span class="grow">${names[id]} · ${fail.day} / ${time(fail.failure.t)}　${esc(fail.failure.detail)}</span>${btn('定位','LocateFixed','baseFailure','small',id)}</div>`;
 }).join('')}<p class="detailsText">未通过方法不公布整组费用。可以查看失败原因或切换到其他合格对照。</p></section>`;
}
act.baseFailure=id=>{
 const summary=st.run.totals[id];
 st.ref=id;st.traceDay=summary.day;st.traceT=summary.failure.t;go('trace');
};
