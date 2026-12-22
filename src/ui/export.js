function csvCell(x){
 if(x===null||x===undefined||typeof x==='number'&&!Number.isFinite(x))return '';
 if(typeof x==='number')return String(x);
 let text=String(x);
 if(/^\s*[=+\-@]/.test(text))text="'"+text;
 return /[",\n\r]/.test(text)?'"'+text.replaceAll('"','""')+'"':text;
}
function saveCsv(name,rows){
 const s='\uFEFF'+rows.map(row=>row.map(csvCell).join(',')).join('\r\n')+'\r\n';
 download(name,s,'text/csv;charset=utf-8');
}
act.dayFile=()=>{
 const d=DAYS[byId(st.caseDay)];
 saveCsv('GB33-input-'+d.day+'.csv',[['day','t','time','load_factor','pv_mw','price_cny_mwh','typical_load_factor','typical_pv_mw','typical_price_cny_mwh'],...d.series.map((row,t)=>[d.day,t,time(t),...row,...C.typical[t]])])
};
function kindFor(id){
 return id==='linear'?'线性估值模板':id==='ops'?'全信息离线':id==='mine'?(st.cand.type==='plan'?'外部计划回放':'本机逐步记录'):custom?'本次离线训练与回放':'历史基线复核';
}
const runKey=()=>`GB33-${st.run.days[0]}-${st.run.days.at(-1)}-${st.ref}`;
function statsFor(r){return r.ok?statsKeys.map(k=>r[k]):statsKeys.map(()=>null)}
function compareRows(){
 const r=st.run;
 const header=['suite_id','row_type','day','method_id','method_name','mode','reference','pair_status','steps_completed','days_completed','cost_cny','bill_cny','wear_cny','min_pu','max_pu','peak_line_pct','loss_mwh','peak_mw','reference_minus_mine_cny','failure_t','reason','candidate_interface','visibility','test_exposure','algorithm_version','training_budget','initial_reference','changed_reference','scenario','controller','model_id'];
 const rows=[header];
 const doc=st.disclosure;
 const context=[st.cand.interface||st.cand.type,visibilityChoices[doc.visibility],exposureChoices[doc.exposure],doc.version,doc.budget,r.initialRef,r.initialRef===st.ref?'no':'yes',C.schema,custom?'trained41':'archive',custom?custom.model_id:DATA.baseline_id];
 const status=(r.errors.length||!r.totals[st.ref].ok)?'有失败，不作整组费用比较':!eligibility().ok?eligibility().label+'，不作在线排名':r.days.length===1?'单日调试':'本机逐步，未独立盲测';
 for(const id of r.ids){
  const a=r.totals[id];
  const base=[id,alg(id),kindFor(id),st.ref,status];
  rows.push([sid,'aggregate',null,...base,r.pool[id].reduce((acc,item)=>acc+item.n,0),a.n,...statsFor(a),
   id==='mine'&&a.ok&&r.totals[st.ref].ok?r.totals[st.ref].cost-a.cost:null,a.failure?.t,a.failure?.detail,...context]);
  r.pool[id].forEach((x,j)=>rows.push([sid,'day',x.day,...base,x.n,x.ok?1:0,...statsFor(x),
    id==='mine'&&x.ok&&r.pool[st.ref][j].ok?r.pool[st.ref][j].cost-x.cost:null,x.failure?.t,x.failure?.detail,...context]));
 }
 return rows;
}
act.summaryFile=()=>saveCsv(runKey()+'-daily.csv',compareRows());
function stepRows(day){
 const rows=[['day','t','time','method_id','method_name','status','load_factor','pv_mw','price_cny_mwh',
 ...ORDER.map(b=>b+'_start_pct'),...ORDER.map(b=>b+'_raw_mw'),...ORDER.map(b=>b+'_executed_mw'),...ORDER.map(b=>b+'_end_pct'),
 'grid_mw','loss_mw','min_pu','min_bus','max_pu','max_bus','peak_line_pct','peak_line','bill_cny','wear_cny','cumulative_cny','reason']];
 for(const id of st.run.ids){
  const d=traceOf(id,day);
  d.trace.forEach((x,t)=>rows.push([day,t,time(t),id,alg(id),'ok',...DAYS[byId(day)].series[t],...x.soc,...x.raw,...x.applied,...x.end,x.mw,x.loss,x.vmin,x.minBus,x.vmax,x.maxBus,x.line,x.peakLine,x.bill,x.wear,x.cum,'']));
  if(!d.ok){
   const t=d.failure.t;
   const r=[day,t,time(t),id,alg(id),'failed',...DAYS[byId(day)].series[t],...d.failure.q,...(d.failure.raw||[])];
   while(r.length<rows[0].length-1)r.push(null);
   rows.push([...r,d.failure.detail]);
  }
 }
 return rows;
}
act.traceFile=()=>{const day=st.view==='trace'?st.traceDay:st.compareDay;saveCsv(runKey()+'-steps-'+day+'.csv',stepRows(day))};
function methodTicks(id,day){
 return methodActions(id,day).flatMap(a=>a.map(p=>Math.round(p*(p>=0?.95:1/.95)/.024)));
}
function snapshot(){
 const c=st.cand,r=st.run;
 const evidence={name:c.name,method:c.type,interface:c.interface,helper:c.helper,sha:c.sha,scope:c.scope,first:c.first,source:c.source,
  origin:c.example?'sample':'user',days:Array.from(c.days.values(),d=>({day:d.day,actions:d.actions,failure:d.failure?{t:d.failure.t,detail:d.failure.detail}:undefined}))};
 const comparison={methods:selected(),reference:st.ref,initial_reference:r.initialRef,dates:r.days,inspected:st.compareDay,
  declaration:st.disclosure,eligibility:eligibility().kind,paired:r.errors.length||!r.totals[st.ref].ok||!eligibility().ok?null:paired(r.pool.mine,r.pool[st.ref])};
 return {format:'GridBenchReview/2',version:DATA.version,suite_id:sid,baseline_id:custom?custom.model_id:DATA.baseline_id,contract:C.schema,public:C,
  disclosure:'本机记录。策略可见信息由使用者声明，复核时重新计算。',custom_suite:custom?custom.scene:null,
  action:{order:ORDER,unit:'MW',positive:'charge',soc_tick_tolerance:1e-5,automatic_repair:false},
  statistics:{bootstrap:'10000 paired days, LCG32(1664525,1013904223) seed 893067',tie_cny:CASH_EPS,failures:'strict'},
  controller:{seed:custom?custom.training.seed:202612,base_epoch:960,correction_round:custom?custom.training.round:100,source:custom?'local FVI':'Pan100',mode:custom?'trained41':'archive',linear_mode:custom?'grid27':'template9',offline_only:'ops'},
  evidence,comparison,totals:r.totals,daily:r.pool,
  inputs:r.days.map(day=>DAYS[byId(day)]),
  references:Object.fromEntries(selected().map(id=>[id,r.days.map(day=>({day,delta_ticks:methodTicks(id,day)}))]))};
}
act.reviewFile=()=>saveJson(runKey()+'-review.json',snapshot());
function unpackReview(o){
 const {evidence:e,comparison:z}=o;
 const options=custom?LIVE_IDS:(e?.method==='step'&&e.interface==='value'?['linear',...baselineIds]:baselineIds);
 ensure(e&&z&&Array.isArray(z.methods)&&new Set(z.methods).size===z.methods.length&&z.methods.every(k=>options.includes(k))&&z.methods.includes(z.reference)&&z.reference!=='ops'&&z.methods.includes(z.initial_reference)&&z.initial_reference!=='ops','复核包的方法清单不完整。');
 ensure(Array.isArray(z.dates)&&(z.dates.length===1&&validDay(z.dates[0])||JSON.stringify(z.dates)===JSON.stringify(ALL)),'复核日期异常。');
 ensure(JSON.stringify(o.public)===JSON.stringify(C)&&JSON.stringify(o.inputs)===JSON.stringify(z.dates.map(day=>DAYS[byId(day)])),'复核包的网络或实际量测与当前实验不一致。');
 ensure(o.controller?.mode===(custom?'trained41':'archive')&&o.action?.soc_tick_tolerance===1e-5&&o.action?.positive==='charge'&&o.action?.unit==='MW'&&o.action?.automatic_repair===false&&JSON.stringify(o.action.order)===JSON.stringify(ORDER),'控制器或动作口径不一致。');
 for(const id of z.methods){
  const refs=o.references?.[id];
  ensure(Array.isArray(refs)&&refs.length===z.dates.length&&refs.every((x,i)=>x.day===z.dates[i]&&JSON.stringify(x.delta_ticks)===JSON.stringify(methodTicks(id,x.day))),'基线动作不一致 · '+names[id]);
 }
 let c;
 if(e.method==='step')c=parseBundle({format:'GridBenchLocal/1',protocol:'step-local-v1',policy_sha256:e.sha,interface:e.interface,helper_sha256:e.helper,suite_id:sid,action_unit:'MW',positive:'charge',order:ORDER,name:e.name,days:e.days,scope:e.scope});
 else{
  ensure(e.method==='plan'&&[1,ALL.length].includes(e.scope)&&e.days.length===e.scope,'计划记录不完整。');
  const days=new Map();
  for(const rec of e.days){
   ensure(validDay(rec.day)&&!days.has(rec.day)&&Array.isArray(rec.actions)&&rec.actions.length===288&&rec.actions.every(a=>Array.isArray(a)&&a.length===3&&a.every(numeric)),'计划动作不完整。');
   days.set(rec.day,{day:rec.day,actions:rec.actions});
  }
  c={name:String(e.name||'复核计划').slice(0,44),type:'plan',scope:e.scope,first:Math.min(...days.keys()),days,sha:''};
 }
 ensure(c.scope===ALL.length||z.dates.length===1&&z.dates[0]===c.first,'计划日期范围冲突。');
 c.source='从复核包载入';c.example=false;
 const d=z.declaration||{},valid=(obj,k)=>typeof k==='string'&&Object.hasOwn(obj,k)?k:'unknown';
 const disclosure={visibility:valid(visibilityChoices,d.visibility),exposure:valid(exposureChoices,d.exposure),version:String(d.version||'').slice(0,90),budget:String(d.budget||'').slice(0,140)};
 return {c,z,disclosure};
}
async function importReview(o){
 ensure(o&&o.format==='GridBenchReview/2'&&(o.version===DATA.version||o.version==='1.1.0'||o.version==='1.0.0'&&o.contract==='GB33-S1'),'请选择本版本导出的 GridBench 复核包。');
 const fresh=o.contract==='GB33-T1';
 let data=null;
 if(fresh){
  data=await readTrained(o.custom_suite);
  ensure(data.id===o.suite_id&&data.model_id===o.baseline_id,'训练记录或场景标识不一致。');
 }else ensure(o.contract==='GB33-S1'&&o.baseline_id===DATA.baseline_id&&o.suite_id===DATA.suite_id,'标准算例标识不一致。');
 const before=custom;let prepared;
 try{switchDataset(data);prepared=unpackReview(o)}
 catch(e){switchDataset(before);throw e}
 const {c,z,disclosure}=prepared;
 st.cand=c;st.disclosure=disclosure;st.caseDay=ALL[0];st.base='br';
 st.ref=z.reference;st.sel=z.methods;st.day=z.dates.includes(z.inspected)?z.inspected:z.dates[0];st.t=48;
 st.scope=z.dates.length;st.tab=c.type==='step'?(c.interface==='value'?'value':'py'):'csv';st.last=null;st.blocked=null;st.sign=1;st.unit='MW';st.view='setup';invalidate();
 st.fromReviewRef=z.initial_reference;render();await startRun('results');
 if(st.run){st.run.saved=true;updateDirty()}
}
const reviewFile=document.createElement('input');
reviewFile.type='file';reviewFile.hidden=true;reviewFile.accept='.json';document.body.appendChild(reviewFile);
act.loadReview=()=>{reviewFile.value='';reviewFile.click()};
reviewFile.addEventListener('change',async ()=>{
 const file=reviewFile.files[0];if(!file)return;
 try{ensure(file.size<40*1024*1024,'文件过大。请选择本版本导出的复核包。');
 const obj=JSON.parse((await file.text()).replace(/^\uFEFF/,''));
 if(st.run||custom||!st.cand.example){
  modal('载入复核包',note('将替换内存中的当前结果。已有导出文件不受影响。导入后使用本地物理模型重新结算。','alert'),btn('取消','','close')+btn('载入并复算','RefreshCw','confirmReview','primary'));
  act.confirmReview=()=>{dlg.close();return importReview(obj)};
 }else await importReview(obj)
 }catch(e){explainError(e)}
});
function exportButton(iconName,title,desc,task){
 return `<button class="exportItem" data-act="${task}">${labelIcon(iconName)}<span class="grow"><b>${title}</b><span class="sm">${desc}</span></span>${icon('Download',16)}</button>`;
}
act.exportDialog=()=>modal('导出评测结果',`<p>${st.run.days.length} 个模拟日 · ${st.run.ids.length} 种方法 · 主对照 ${names[st.ref]}</p>
 ${exportButton('FileArchive','复核包 · JSON','包含实验条件及场景、接入记录、实际量测、基线动作与逐日结果。可从顶栏载入重算。','reviewFile')}
 ${exportButton('Table2','对比总表与逐日记录 · CSV','含方法来源、费用拆分、网损、电压、线路负载、日完成情况与失败原因。','summaryFile')}
 ${exportButton('ChartLine','测试日 '+st.compareDay+' 逐步明细 · CSV','每种方法按时间记录原始功率、执行功率、SOC、潮流和费用。','traceFile')}
 ${note('复核包可重算已有指令，不包含神经网络权重或自研代码。若外发，请先检查是否允许分享该策略的动作。','note gray','Info')}`,btn('关闭','','close'),600);

