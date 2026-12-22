// Keep actual profiles outside the public reset(case) object.
// Only a fixed typical curve, known at the start of every experiment, goes to the policy.
function checkRows(days){
 ensure(Array.isArray(days)&&days.length>0&&days.length<=100,'请选择 1 至 100 天的场景。');
 let prior=0;
 for(const d of days){
  ensure(Number.isSafeInteger(d.day)&&d.day>prior&&d.day<=99999999,'日期编号应为不同的正整数，按升序排列，最多 8 位。');
  prior=d.day;
  ensure(Array.isArray(d.series)&&d.series.length===288,'第 '+d.day+' 天需要 288 个时段。');
  for(let t=0;t<288;t++){
   const row=d.series[t],prefix='日期 '+d.day+' · '+time(t)+'　';
   ensure(Array.isArray(row)&&row.length===3&&row.every(numeric),prefix+'缺失或无效的输入值。');
   ensure(row[0]>=0&&row[0]<=100,prefix+'请检查负荷倍率和单位，范围为 0 至 100。');
   ensure(row[1]>=0&&row[1]<=.8,prefix+'光伏有功必须在 0 至 0.8 MW 内。');
   ensure(row[2]>=0&&row[2]<=1e7,prefix+'请检查电价，范围为 0 至 10,000,000 元/MWh。');
  }
 }
 return days;
}
function readProfiles(raw){
 const lines=raw.replace(/^\uFEFF/,'').replace(/\r/g,'').trim().split('\n');
 ensure(lines.length>=2&&lines.length<=28801,'CSV 需要表头及最多 100 天的量测。');
 const split=s=>s.split(',').map(v=>v.trim().replace(/^"(.*)"$/,'$1').trim());
 const keys=split(lines[0]).map(s=>s.toLowerCase());
 ensure(new Set(keys).size===keys.length,'表头存在重复列。');
 const find=allowed=>{
  const ids=allowed.map(x=>keys.indexOf(x)).filter(x=>x>=0);
  ensure(ids.length===1,'请提供以下字段中的一列：'+allowed.join(' 或 '));
  return ids[0];
 };
 const day=keys.indexOf('day'),clock=find(['t']),load=find(['load_factor','load_mw']),pv=find(['pv_mw','pv_kw']),price=find(['price_cny_mwh','price_cny_kwh']);
 const records=new Map();
 for(let i=1;i<lines.length;i++){
  const cols=split(lines[i]),pos='CSV 第 '+(i+1)+' 行';
  ensure(cols.length===keys.length,pos+' 的列数与表头不符。');
  function val(j){
   const v=cols[j];
   ensure(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(v)&&numeric(Number(v)),pos+' 的 '+keys[j]+' 需要有限数字。');
   return Number(v);
  }
  const id=day<0?1:val(day),t=val(clock);
  ensure(Number.isSafeInteger(id)&&id>0&&id<=99999999,pos+' 的日期编号必须为 1 到 8 位正整数。');
  ensure(Number.isInteger(t)&&t>=0&&t<288,pos+' 需要 t = 0 至 287。');
  if(!records.has(id))records.set(id,Array(288).fill(null));
  const series=records.get(id);
  ensure(series[t]===null,pos+' 的日期和时段重复 · '+id+' / '+time(t));
  series[t]=[val(load)/(keys[load]==='load_mw'?3.715:1),val(pv)/(keys[pv]==='pv_kw'?1000:1),val(price)*(keys[price]==='price_cny_kwh'?1000:1)];
 }
 const days=Array.from(records,([day,series])=>({day,series})).sort((a,b)=>a.day-b.day);
 for(const d of days){
  const t=d.series.indexOf(null);
  if(t!==-1)throw new Error('日期 '+d.day+' 缺少 '+time(t)+'（t = '+t+'）。');
 }
 return checkRows(days);
}
let converting=false, sceneDraft=null;
function switchDataset(data){
 custom=data;
 const payload=custom?custom.payload:ARCHIVE;
 C=payload.public;DAYS=payload.days;ALL=DAYS.map(d=>d.day);
 activeRaw=custom?custom.raw:DATA.suiteRaw;
 sid=custom?custom.id:DATA.suite_id;
}
function applyDataset(data){
 switchDataset(data);sceneDraft=null;loadingIndex++;
 st.sel=(custom?LIVE_IDS:baselineIds).slice();st.ref='br';st.base='br';st.scope=ALL.length;
 st.caseDay=ALL[0];st.tab='py';st.last=null;st.unit='MW';st.sign=1;st.view='scenes';
 setCandidate(sample());window.scrollTo({top:0});
 toast(custom?'本次训练场景及策略已载入':'已恢复标准 100 日算例。');
}
function customSample(tab){
 const value=tab==='value',csv=tab==='csv',mat=tab==='mat',src=value?DATA.value_run:DATA.sample;
 let days;
 if(value)days=new Map(custom.records.linear);
 else if(csv)days=new Map([[ALL[0],{day:ALL[0],actions:Array.from({length:288},()=>[0,0,0])}]]);
 else{
  days=new Map();
  for(const d of DAYS){
   const rec={day:d.day,actions:[]};let q=[250,250,250];
   for(let t=0;t<288;t++){
    const row=d.series[t],p=row[2];
    const buy=t>=24&&t<96&&p<460&&row[0]<.73,sell=t>=120&&(p>=870||t>=234);
    const a=q.map(n=>buy&&n<400?.12/.95:sell&&n>250?-.12*.95:0);
    rec.actions.push(a);
    if(mat){q=q.map((n,i)=>n+(a[i]>0?5:a[i]<0?-5:0));continue}
    try{q=executeStep(t,row,q,a).next}catch(e){rec.failure={t,detail:errText(e)};break}
   }
   days.set(d.day,rec);
   if(rec.failure)break;
  }
 }
 return {name:csv?'储能静置 · CSV 示例':mat?'分时阈值 · MATLAB':src.name,days,example:true,first:ALL[0],scope:csv?1:ALL.length,
         source:'当前场景的示例',type:csv||mat?'plan':'step',interface:value?'value':csv||mat?undefined:'policy',
         sha:csv||mat?'':src.policy_sha256,helper:value?DATA.helper_id:''};
}
const profileCols=['day','t','load_factor','pv_mw','price_cny_mwh'];
function profileData(days){return [profileCols,...days.flatMap(d=>d.series.map((r,i)=>[d.day,i,...r]))]}
act.template=()=>saveCsv('GB33-profile-template.csv',profileData([{day:1,series:ARCHIVE.public.typical}]));
act.exportSceneCsv=()=>saveCsv('GB33-'+sid.slice(0,8)+'-profiles.csv',profileData(DAYS));
act.saveDataset=()=>custom?saveJson('GB33-'+sid.slice(0,8)+'-scene.json',custom.scene):saveViaHost('GB33-'+sid.slice(0,8)+'-suite.json',activeRaw);
act.exportScene=()=>modal('保存当前场景',`<p>${ALL.length} 个完整日期 · ${C.schema} · ${sid.slice(0,12)}</p>
 ${exportButton('FileJson2','场景文件 · JSON','保存输入、训练参数、已训练模型、基线动作与标识。下次可直接打开复算。','saveDataset')}
 ${exportButton('Table2','实际量测 · CSV','用于分析或编辑。重新导入时会建立新的场景版本。','exportSceneCsv')}
 ${exportButton('FileArchive','算法接入包 · ZIP','同时保存当前 suite.json、运行器与策略模板，便于在外部环境生成动作。','sdk')}`,btn('关闭','','close'),610);
async function restoreDataset(text){
 const obj=JSON.parse(text);
 if(await digestText(text)===DATA.suite_id)return act.standard();
 if(obj?.public?.schema==='GB33-T1')throw new Error('接入包内的 suite.json 只供外部算法使用。请用“本机训练记录”或打开相应的已训练场景 JSON。');
 if(obj?.public?.schema==='GB33-L1')throw new Error('旧场景未针对当前数据训练。请从旧版本导出量测 CSV 后新建实验。');
 if(obj?.format==='GridBenchFit/1'){const p=validateSpec(obj);return editFit(p)}
 ensure(obj?.format==='GridBenchTrained/1'&&typeof obj.result==='string','请选择训练场景或实验配置 JSON。复核包从顶部文件夹载入。');
 modal('打开已训练场景',note('载入成功后替换当前会话，重新校验模型、日期和每步费用。不会启动训练。','alert')+
  '<p>复用结果仅适用于原始配置。要更改数据，请建立新实验。</p>',
  btn('取消','','close')+btn('核对并载入','FolderOpen','applySaved','primary'));
 act.applySaved=async()=>{
  const o=await readTrained(obj);
  if(!dlg.open)return;
  dlg.close();applyDataset(o);
 };
}
act.trainedFiles=async()=>{const txt=await askNative('trainedFiles');if(txt)await restoreDataset(txt)};
const scenePicker=document.createElement('input');
scenePicker.type='file';scenePicker.accept='.csv,.json';scenePicker.hidden=true;scenePicker.id='profileFile';document.body.appendChild(scenePicker);
act.pickProfile=()=>{scenePicker.value='';scenePicker.click()};
scenePicker.addEventListener('change',async()=>{
 const file=scenePicker.files[0];if(!file)return;
 try{
  ensure(file.size>0&&file.size<=30*1024*1024,'请选择 30 MiB 内的 CSV 或场景 JSON。');
  const text=await file.text();
  if(file.name.toLowerCase().endsWith('.json'))return await restoreDataset(text.replace(/^\uFEFF/,''));
  const rows=readProfiles(text);
  sceneDraft={rows,source:'csv',title:file.name};
  profileDialog();
 }catch(e){explainError(e instanceof SyntaxError?new Error('无法解析该场景文件，请检查 JSON 格式。'):e)}
});
act.typical=()=>{sceneDraft={rows:[{day:1,series:ARCHIVE.public.typical}],source:'typical',title:'内置典型日'};profileDialog(true)};
act.standard=()=>modal('恢复标准 100 日算例',note('将清除当前会话内的自定义场景与评测结果。已导出文件不会受到影响。','alert'),btn('取消','','close')+btn('恢复标准算例','RotateCcw','restoreStandard','primary'));
act.restoreStandard=()=>{dlg.close();applyDataset(null)};
act.sceneHelp=()=>modal('量测 CSV 格式',`<p>UTF-8 数字表。可通过“导入场景”打开已训练场景或训练配置 JSON。CSV 表头按名称匹配。每个日期 288 行，5 分钟一步，可导入 1 至 100 天。</p>
 <pre class="monobar">day,t,load_factor,pv_mw,price_cny_mwh
1,0,0.60,0,405
1,1,0.61,0,406</pre>
 <div class="vstack">${pair('day','1 至 8 位正整数，单日可省略')}${pair('t','0 至 287，不得缺失或重复')}${pair('load_factor 或 load_mw','全网负荷倍率或总有功 MW')}${pair('pv_mw 或 pv_kw','0 至 0.8 MW 光伏出力')}${pair('price_cny_mwh 或 price_cny_kwh','非负电价，单位对应表头')}</div>
 <p>总有功按 3.715 MW 基准折算倍率，P、Q 按固定负荷分布同步缩放。可附加说明列，多列同义字段将被拒绝。日期仅用于配对，不能用来查找未来实测。</p>
 ${note('新输入需先测速，再确认离线训练。训练完成后导出接入包，在相同测试日接入你的算法。')}`,btn('关闭','','close')+btn('保存模板','Download','template','primary'));
