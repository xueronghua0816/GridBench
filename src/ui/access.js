const drafts={
 py:{title:'接入 Python 策略',file:'policy.py',label:'Python 3.10+',button:'导入运行记录',kind:'.gb.json',command:'python gb_run.py policy.py',desc:'修改示例包中的 decide(obs)，按设备编号返回三台电池的交流侧功率。',hint:'在示例包目录执行命令，导入生成的 my_run.gb.json。'},
 value:{title:'接入自研价值函数',file:'value_policy.py',label:'Python 3.10+',button:'导入估值策略记录',kind:'.gb.json',command:'python gb_run.py value_policy.py --out value.gb.json',desc:'为每个可行候选估计后续费用。控制器加上本步费用，执行总费用最低的动作。',hint:'示例以典型电价估值。替换 future_cost，运行后导入 value.gb.json。'},
 mat:{title:'接入 MATLAB 计划',file:'gb_decide.m',label:'MATLAB',button:'导入 MATLAB 计划',kind:'.csv',command:"gb_plan(100, 'matlab_plan.csv')",desc:'修改 gb_decide.m，按 B18、B25、B33 的顺序输出功率。',hint:'在 MATLAB 中运行上述命令，导入导出的计划表。'},
 csv:{title:'导入动作序列',file:'actions_example.csv',label:'UTF-8 · CSV',button:'选择 CSV 文件',kind:'.csv',desc:'每行记录一个时段。day 为测试日编号，t 从 0 到 287，设备列按表头匹配。',hint:'可选 73001 至 73100 中任意完整一天，或全部 100 天。'}
};
function highlight(text,offset=0){
 return text.split('\n').map((row,j)=>{
  const tokens=row.match(/"[^"]*"|\b[a-zA-Z_]\w*\b|\d+\.?\d*|./g)||[];
  const html=tokens.map(token=>{
   let type=token.startsWith('"')?'str':/^(def|if|elif|else|and|or|return|for|in|function|end|elseif|global)$/.test(token)?'kw':/^\d/.test(token)?'n':/^(decide|gb_decide|reset|future_cost|estimate)$/.test(token)?'fn':'';
   return type?`<span class="${type}">${esc(token)}</span>`:esc(token)
  }).join('');
  return `<span class="ln" aria-hidden="true">${j+1+offset}</span>${html}`;
 }).join('\n');
}
function editor(file,code,compact=true){
 return `<div class="editor"><div class="between edbar"><span class="tight mono">${icon(file.endsWith('csv')?'Table2':'FileCode',15)}${esc(file)}</span>${compact?`<button class="sm" data-act="source">完整示例 ${icon('ArrowUpRight',14)}</button>`:tag('示例源码')}</div><pre class="edbody">${highlight(code)}</pre></div>`;
}
function accessPage(){
 const d={...drafts[st.tab]},isValue=st.tab==='value',isPy=isValue||st.tab==='py',mode=isValue?'估值模型与候选控制器':isPy?'本机逐步调用':'给定计划回放';
 if(!isPy){d.command=st.tab==='mat'?"gb_plan("+ALL.length+", 'matlab_plan.csv')":null;d.hint=st.tab==='mat'?'使用当前接入包中的数据运行 MATLAB，再导入动作表。':'选择当前场景中的一个完整日期或全部日期。'}
 const actual=isValue?DATA.value_model.slice(DATA.value_model.indexOf('def future_cost'),DATA.value_model.indexOf('def decide')).trim():isPy?DATA.python.slice(DATA.python.indexOf('def decide(obs):')).trim():st.tab==='mat'?DATA.matlab.split('\n').filter(l=>!l.startsWith('%')).join('\n').trim():'day,t,B18,B25,B33\n73001,0,0,0,0\n73001,1,0,0,0\n73001,2,0,0,0\n73001,3,0,0,0';
 const fileForm=`<button type="button" class="drop" id="dropzone" data-act="upload">
  <span class="ficon">${icon('FileUp',21)}</span><span class="grow"><b>${d.button}</b><small>拖放 ${d.kind} 或从本机选择</small></span><span class="btn small">选择文件</span></button>`;
 const header= head('算法接入','在同一组量测和电网约束下比较自研策略与内置基线。',
  btn('导出接入包','Download','sdk')+`<button class="btn primary" data-act="go" data-val="setup" ${st.blocked?'disabled':''}>设置对比 ${icon('ArrowRight')}</button>`);
 return header+`<div class="tabs" role="group" aria-label="接入方式">${[['py','SquareCode','Python 逐步策略'],['value','Layers3','Python 价值函数'],['mat','ChartNoAxesCombined','MATLAB 计划'],['csv','Table2','CSV 指令']].map(([id,i,s])=>`<button data-act="accessMode" data-val="${id}" class="${id===st.tab?'on':''}" aria-pressed="${st.tab===id}">${icon(i,17)}${s}</button>`).join('')}</div>
 <div class="cols accessCols">
  <section class="card accessLeft">
    <div class="heading"><h2>${labelIcon(isPy?'Braces':'FileSpreadsheet')}${d.title}</h2>${tag(d.label)}</div>
    <div class="padX stack" style="padding-bottom:16px">
     <div class="vstack">
       <div class="stepText">${d.desc}</div>
       ${editor(d.file,isPy?actual:actual.replaceAll('73001,',ALL[0]+','))}
     </div>
     ${isPy?runEntry(isValue):d.command?`<div class="vstack"><div class="between"><h3>${isPy?'本机运行':'导出计划'}</h3><button class="link" data-act="help">接入说明 ${icon('ChevronRight',14)}</button></div><div class="command">${icon('Terminal',15)}<code id="cmd">${esc(d.command)}</code>${sq('Copy','复制命令','copy','cmd','sq small')}</div><p class="stepText">${d.hint}</p></div>`:`<div class="between wrap"><span class="stepText">${d.hint}</span>${btn('下载模板','Download','csvTemplate','small')}</div>`}
     ${isPy?'':`<div class="grid2"><label class="fieldLabel">文件功率单位${select('unit',[['MW','MW'],['kW','kW']],st.unit,'文件功率单位')}</label><label class="fieldLabel">正数含义${select('sign',[[1,'充电'],[-1,'放电']],st.sign,'正数含义')}</label></div>`}
     ${isValue?note('每步最多检查 '+(custom?27:9)+' 个候选。比较估值模型时请保留原控制器和特征处理。','note gray','Info'):''}
     ${fileForm}
     ${st.blocked?note(esc(st.blocked),'alert error','CircleAlert'):''}
    </div>
    <div class="paneFoot between wrap"><span class="tight">${icon('ShieldCheck',15)}${mode}</span><button class="link" data-act="saveRecord" ${st.blocked?'disabled':''}>${icon('FileDown',14)}导出当前记录</button>${st.tab==='csv'&&!custom?'<button class="link" data-act="badPlan">试用欠压样例</button>':''}<button class="link" data-act="sample">${icon('RotateCcw',14)}恢复示例</button></div>
  </section>
  <section class="card inspect" id="inspector">${inspectPanel()}</section>
 </div>
 ${!isPy?`<div style="margin-top:14px">${note('计划回放可以复核费用、储能电量与交流潮流。无法从动作表核实策略当时可见的信息，结果单独展示。','alert','Info')}</div>`:footer('在本机运行策略，或导入已有记录。外部脚本具有当前用户权限，请只运行可信代码。')}`;
}
function previewDay(){
 const id=st.day;
 if(!st.cand.preview||st.cand.preview.day!==id)st.cand.preview=simulate('mine',id,st.cand,true);
 return st.cand.preview;
}
function timeStrip(day,t,key,seriesIndex=2){
 const a=DAYS[byId(day)].series.map(u=>u[seriesIndex]),lo=Math.min(...a),span=Math.max(...a)-lo||1;
 const pos=t*400/287,y=i=>43-(a[i]-lo)/span*36;
 const d=a.map((_,i)=>(i?'L':'M')+(i*400/287).toFixed(2)+','+y(i).toFixed(2)).join(' ');
 return `<div class="timeStrip"><svg viewBox="0 0 400 50" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="priceFade" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stop-color="#50bcae" stop-opacity=".3"/><stop offset="100%" stop-color="#50bcae" stop-opacity=".035"/></linearGradient></defs><path d="${d} L400,50 L0,50 Z" fill="url(#priceFade)"/><path d="${d}" stroke="#289987" stroke-linejoin="round" stroke-width="1.4" fill="none"/><path d="M${pos} 1V50" stroke="#164e51" stroke-dasharray="3,3"/><circle cx="${pos}" cy="${y(t)}" r="4.1" fill="#067e73" stroke="#fff" stroke-width="1.6"/></svg>
 <input type="range" aria-label="选择时段" min="0" max="287" step="1" value="${t}" data-input="${key}"></div><div class="timeTicks"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>24:00</span></div>`;
}
function observationBlock(row){
 return `<div class="numeric3">
 ${[['Activity','负荷倍率',f(row[0],4),'×'],['Sun','光伏出力',f(row[1],3),'MW'],['Zap','电价',f(row[2]),'元/MWh']].map(([i,t,n,u])=>`<div><span class="smallCap">${icon(i,14)} ${t}</span><div class="nvalue">${n} <small>${u}</small></div></div>`).join('')}</div>`;
}
function powerTable(r){
 return `<table class="quick"><thead><tr><th>设备</th><th class="number">当前 SOC</th><th class="number">功率 (MW)</th><th class="number">步后 SOC</th></tr></thead><tbody>${ORDER.map((name,i)=>`<tr><td><span class="bat"><i style="width:${r.soc[i]}%"></i></span> ${name}</td><td class="number">${f(r.soc[i],1)}%</td><td class="number ${r.applied[i]>0?'good':r.applied[i]<0?'amber':''}">${plus(r.applied[i],5)}</td><td class="number">${f(r.end[i],1)}%</td></tr>`).join('')}</tbody></table>`;
}
function inspectPanel(){
 if(st.blocked)return `<div class="heading"><h2>接入检查</h2>${tag('未通过','err')}</div><div class="padX stack">${note('请修复文件后重新导入，或恢复示例。出错文件不会沿用之前的结果。','alert error','CircleAlert')}${btn('恢复示例','RotateCcw','sample','soft')}</div>`;
 const run=previewDay(),t=st.t,r=run.trace[t],obs=DAYS[byId(st.day)].series[t],issue=run.failure;
 return `<div class="heading"><h2>${labelIcon('Activity','blu')}单步检查</h2>${run.ok?tag('当日 288 步通过','ok','CircleCheck'):tag('当日未通过','err','CircleAlert')}</div>
 <div class="padX">
 ${st.cand.fault?'<div style="margin-bottom:12px">'+note('将测试日 73064 的 04:50 在 B18 的充电指令从 12 格调到 13 格。<button class="link" data-act="faultFile">下载该计划</button>','alert')+'</div>':''}
 <div class="badgeLine between"><span class="tight shrink">${icon(st.cand.type==='plan'?'FileSpreadsheet':'FileCode2',15)}<strong class="ell" title="${esc(st.cand.name)}">${esc(st.cand.name)}</strong></span>${tag(st.cand.example?'示例':st.cand.type==='step'?'逐步记录':'计划回放',st.cand.example?'blue':'ok')}</div>
 <div style="padding:15px 0 13px">
 <div class="between wrap">${dayPicker('checkDay',st.day,candDays())}
 <div class="tight">${sq('ChevronLeft','前一时段','inspectMove','-1','sq small',t===0?'disabled':'')}<span class="inspectTime" id="checkTime">${time(t)}</span>${sq('ChevronRight','后一时段','inspectMove','1','sq small',t===287?'disabled':'')}</div></div>
 ${timeStrip(st.day,t,'inspectTime')}</div>
 <div id="inspectBody">${inspectionValues(obs,r,issue,t)}</div>
 </div><div class="paneFoot between wrap"><span class="tight">${icon('Clock3',14)}t = <b id="inspectIndex">${t}</b> / 287</span><button class="link" data-act="inspectData">查看输入与输出 ${icon('ArrowUpRight',14)}</button></div>`;
}
function inspectionValues(obs,r,issue,t){
 return `<div class="compactBlock">${observationBlock(obs)}</div>
 <div class="compactBlock"><div class="between" style="margin-bottom:8px"><b>储能指令</b><span class="sm">正充负放</span></div>
 ${r?powerTable(r):note(`${time(issue.t)} 停止 · ${esc(issue.detail)}`,'alert error','CircleAlert')}</div>
 ${r?`<div class="compactBlock"><div class="statusLine"><span>${icon('CircleCheck',15)}交流潮流通过</span><span>最低 ${f(r.vmin,5)} p.u.</span><span>本步 <b>¥${f(r.bill+r.wear)}</b></span></div></div>`:''}
 ${issue&&issue.t!==t?`<button class="link bad" style="margin-bottom:10px" data-act="firstFail">查看 ${time(issue.t)} 的失败指令 ${icon('ArrowRight',15)}</button>`:''}`;
}
function updateInspection(){by('inspector').innerHTML=inspectPanel()}
act.inspectMove=n=>{st.t=Math.max(0,Math.min(287,st.t+Number(n)));updateInspection()};
act.firstFail=()=>{st.t=previewDay().failure.t;updateInspection()};
inputs.inspectTime=(v,el)=>{
 st.t=Number(v);const day=previewDay(),svg=el.previousElementSibling;
 const tmp=document.createElement('div');tmp.innerHTML=timeStrip(st.day,st.t,'inspectTime');
 svg.innerHTML=tmp.querySelector('svg').innerHTML;
 by('checkTime').textContent=time(st.t);by('inspectIndex').textContent=st.t;
 by('inspectBody').innerHTML=inspectionValues(DAYS[byId(st.day)].series[st.t],day.trace[st.t],day.failure,st.t);
 const arrows=by('inspector').querySelectorAll('[data-act="inspectMove"]');
 arrows[0].disabled=st.t===0;arrows[1].disabled=st.t===287;
};
changes.checkDay=v=>{st.day=Number(v);if(st.scope===1)invalidate();updateInspection()};
act.inspectData=()=>{
 const rec=previewDay(),t=st.t,r=rec.trace[t],a=st.cand.days.get(st.day)?.actions[t],ob=DAYS[byId(st.day)].series[t];
 if(!r&&t>rec.failure.t){st.t=rec.failure.t;updateInspection();return act.inspectData()}
 const soc=r?.soc||rec.failure.q;
 const obs={t,time:time(t),load_factor:ob[0],pv_mw:ob[1],price_cny_mwh:ob[2],soc_pct:Object.fromEntries(ORDER.map((e,i)=>[e,soc[i]])),next_soc_bounds_pct:gridMinMax(t).map(k=>k/5)};
 modal('单步明细 · '+st.day+' / '+time(t),
 `<div class="grid2"><div class="vstack"><h3>${st.cand.type==='step'?'传给策略的观测':'回放时重建的状态'}</h3><pre class="monobar">${esc(JSON.stringify(obs,null,2))}</pre></div><div class="vstack"><h3>原始动作 · MW</h3><pre class="monobar">${a?esc(JSON.stringify(Object.fromEntries(ORDER.map((e,i)=>[e,a[i]])),null,2)):'无输出'}</pre>${r?`<h3>平台复算</h3>${pair('购电费',f(r.bill,4)+' 元')}${pair('折损费',f(r.wear,4)+' 元')}${pair('网损',f(r.loss,6)+' MW')}${pair('最低电压',f(r.vmin,7)+' p.u.')}${pair('最高负载率',f(r.line,3)+'%')}`:note(esc(rec.failure.detail),'alert error')}</div></div>${note('策略只返回功率。平台校验设备、功率、离散步长、日末可达性和潮流后，独立结算并更新电量。')}`,btn('关闭','','close'),790)
};
act.source=()=>{
 const d=drafts[st.tab];
 const content=st.tab==='value'?DATA.value_model:st.tab==='py'?DATA.python:st.tab==='mat'?DATA.matlab:'day,t,B18,B25,B33\n73001,0,0,0,0\n73001,1,0,0,0\n73001,2,0,0,0';
 modal('示例 · '+d.file,editor(d.file,st.tab==='csv'?content.replaceAll('73001,',ALL[0]+','):content,false)+note(st.tab==='csv'?'下载模板获得首个测试日 288 行静置动作。':'这里只展示示例源代码。若导入自己的记录，右侧和结果页使用导入的指令。'),btn(st.tab==='csv'?'下载完整模板':'导出接入包','Download',st.tab==='csv'?'csvTemplate':'sdk','primary'),760)
};
function setCandidate(c){
 st.sel=st.sel.filter(id=>id!=='linear');
 if(custom && c.interface!=='value')st.sel.splice(Math.min(2,st.sel.length),0,'linear');
 if(c.interface==='value'&&(!c.example||c.live)){st.sel.unshift('linear');st.ref='linear'}
 else if(st.ref==='linear'&&!st.sel.includes('linear'))st.ref=st.sel.includes('br')?'br':st.sel.find(k=>k!=='ops')||'';
 st.cand=c;st.disclosure=defaultDisclosure(c);st.blocked=null;
 st.day=c.first;st.t=48;st.scope=c.scope;st.compareDay=st.traceDay=st.day;
 invalidate();st.dirty=!c.example;const test=previewDay();
 if(test.failure)st.t=test.failure.t;
 render();
}
function restoreCandidate(tab){
 st.tab=tab;st.unit='MW';st.sign=1;st.last=null;
 let cand;
 if(custom)cand=customSample(tab);
 else if(tab==='py')cand=sample();
 else if(tab==='value')cand={...parseBundle(DATA.value_run),source:'线性估值与候选控制器',example:true};
 else if(tab==='mat')cand={...sample(),name:'分时阈值 · MATLAB',type:'plan',source:'MATLAB 计划示例',example:true};
 else cand={...parsePlan('day,t,B18,B25,B33\n'+Array.from({length:288},(_,i)=>'73001,'+i+',0,0,0').join('\n'),'储能静置 · CSV 示例.csv'),example:true};
 setCandidate(cand);
}
act.accessMode=tab=>{
 if(tab===st.tab)return;launchState.useScript=false;
 if((!st.cand.example||st.run)&&!st.blocked)modal('切换接入方式',note('切换会清除当前载入的记录和本轮结果。原始文件不受影响，之后可以重新导入。','alert'),btn('取消','','close')+btn('继续切换','ArrowRight','switchTab','primary',tab));else restoreCandidate(tab)
};
act.switchTab=tab=>{dlg.close();restoreCandidate(tab)};
act.sample=()=>{restoreCandidate(st.tab);toast('已恢复随附示例')};
const fileEl=by('userfile');
act.upload=()=>{
 fileEl.value='';fileEl.accept=['py','value'].includes(st.tab)?'.json,.gb.json':'.csv';fileEl.click();
};
let loadingIndex=0;
async function importRecord(file){
 if(!file)return;
 const token=++loadingIndex,tab=st.tab;
 try{
  ensure(file.size>0&&file.size<=12*1024*1024,'文件为空或超过 12 MiB');
  const raw=(await file.text()).replace(/^\uFEFF/,'');
  if(token!==loadingIndex||st.tab!==tab||st.view!=='access')return;
  let c;
  if(['py','value'].includes(st.tab)){
   ensure(file.name.toLowerCase().endsWith('.json'),'此处只导入 .gb.json 记录。要运行 .py 文件，请选择“运行 Python”。');
   c=parseBundle(JSON.parse(raw));
   st.tab=c.interface==='value'?'value':'py';
   if(c.interface==='value')c.source='自研估值与候选控制器';
  }else{
   ensure(file.name.toLowerCase().endsWith('.csv'),'请选择 CSV 动作文件');
   c=parsePlan(raw,file.name,st.unit==='MW'?1:.001,st.sign);
  }
  st.last=['py','value'].includes(tab)?null:file;
  setCandidate(c);toast('已读入 '+c.days.size+' 天记录，请检查右侧单步结果。')
 }catch(err){
  st.blocked=err instanceof SyntaxError?'JSON 解析失败，请检查文件是否完整。':errText(err);st.last=null;invalidate();render();
 }
}
fileEl.addEventListener('change',()=>importRecord(fileEl.files[0]));
page.addEventListener('dragover',e=>{e.preventDefault();e.target.closest('#dropzone')?.classList.add('drag')});
page.addEventListener('dragleave',e=>e.target.closest('#dropzone')?.classList.remove('drag'));
document.addEventListener('dragover',e=>e.preventDefault());
document.addEventListener('drop',e=>{e.preventDefault();if(st.view==='access'&&!dlg.open&&!jobActive&&!converting){by('dropzone')?.classList.remove('drag');importRecord(e.dataTransfer.files[0])}});
changes.unit=v=>{st.unit=v;if(st.last)importRecord(st.last)};
changes.sign=v=>{st.sign=Number(v);if(st.last)importRecord(st.last)};

