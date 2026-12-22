"use strict";
const ARCHIVE=JSON.parse(DATA.suiteRaw), NET=ARCHIVE.public.network, ORDER=ARCHIVE.public.action_order;
let activeRaw=DATA.suiteRaw, sid=DATA.suite_id, C=ARCHIVE.public, DAYS=ARCHIVE.days, custom=null;
const byId=day=>ALL.indexOf(day), time=t=>t===288?'24:00':String(Math.floor(t/12)).padStart(2,'0')+':'+String(t%12*5).padStart(2,'0');
let ALL=DAYS.map(d=>d.day);
const CASH_EPS=1e-6;
const rangeLabel=(days=ALL)=>days.length===1?String(days[0]):days[0]+' 至 '+days.at(-1);
const scopeText=()=>ALL.length===1?'单日实验':ALL.length+' 日评测';
const names={linear:'线性估值模板',idle:'储能静置',myopic:'短视优化',table:'表格 ADP',b:'单网 B',br:'双网 B+R',ops:'全信息 OPS'};
const baselineIds=['idle','myopic','table','b','br','ops'];
const seriesColor={linear:'#658e37',mine:'#0a8682',idle:'#8492aa',myopic:'#c97c35',table:'#3983a8',b:'#6659bf',br:'#465ed1',ops:'#9a728b'};
const statsKeys=['cost','bill','wear','vmin','vmax','line','loss','peak'];
const pack={};
for(const id of baselineIds) pack[id]=Uint8Array.from(atob(DATA.baseline[id].packed),s=>s.charCodeAt(0));
const tickMW=x=>x>=0?x*.024/.95:x*.024*.95;
if(DATA.value_run){
 pack.linear=Uint8Array.from(DATA.value_run.days.flatMap(d=>d.actions.flat()),p=>21+Math.round(p*(p>=0?.95:1/.95)/.024));
}
const gridMinMax=t=>[Math.max(50,250-Math.min(12,287-t)*10-Math.max(0,275-t)*5),Math.min(450,250+10*(287-t))];
function archived(id,day,t){
 const i=(byId(day)*288+t)*3, a=pack[id];
 return [tickMW(a[i]-21),tickMW(a[i+1]-21),tickMW(a[i+2]-21)];
}
function preciseCost(id,day){return DATA.baseline[id].daily[byId(day)][0]}
function ensure(ok,why){if(!ok)throw new Error(why)}
const numeric=x=>typeof x==='number'&&Number.isFinite(x);
const validDay=d=>Number.isInteger(d)&&ALL.includes(d);
const dot=x=>Math.round(x*1000000)/1000000;
const AC=(()=>{
 const vn=NET.base_kv/Math.sqrt(3), ar=Array.from({length:11},()=>new Float64Array(33));
 const [baseP,baseQ,p,q,ur,ui,ir,ii,r,x,amps]=ar, from=new Int8Array(33);
 NET.loads.forEach(b=>{baseP[b.bus-1]+=b.p_mw;baseQ[b.bus-1]+=b.q_mvar});
 NET.lines.forEach(b=>{const k=b.to-1;from[k]=b.fr-1;r[k]=b.r;x[k]=b.x;amps[k]=b.ampacity_a});
 function reverse(){
  for(let n=0;n<33;n++){
    const div=3*(ur[n]*ur[n]+ui[n]*ui[n]);
    ir[n]=(p[n]*ur[n]+q[n]*ui[n])/div;
    ii[n]=(p[n]*ui[n]-q[n]*ur[n])/div;
  }
  for(let n=32;n>0;n--){ir[from[n]]+=ir[n];ii[from[n]]+=ii[n]}
 }
 return function(row,a,slack=1.04,detail=false){
  for(let n=0;n<33;n++){p[n]=baseP[n]*row[0];q[n]=baseQ[n]*row[0];ur[n]=vn*slack;ui[n]=0}
  p[17]+=a[0]-row[1];p[24]+=a[1];p[32]+=a[2];
  let gap=1;
  for(let k=0;k<80;k++){
   reverse();gap=0;
   for(let n=1;n<33;n++){
    const re=ur[from[n]]-ir[n]*r[n]+ii[n]*x[n], im=ui[from[n]]-ii[n]*r[n]-ir[n]*x[n];
    const dis=(re-ur[n])**2+(im-ui[n])**2;
    gap=Math.max(dis,gap);ur[n]=re;ui[n]=im;
   }
   if(gap<vn*vn*1e-24)break;
  }
  ensure(gap<vn*vn*1e-24,'潮流未收敛');
  reverse();
  const mw=3*ur[0]*ir[0],mvar=-3*ur[0]*ii[0];
  let vmin=slack,vmax=slack,minBus=1,maxBus=1,peakLine=1,line=0,loss=0,xloss=0,ps=0,qs=0;
  const volts=detail?[slack]:null,loads=detail?[]:null;
  for(let n=1;n<33;n++){
   const v=Math.sqrt(ur[n]**2+ui[n]**2)/vn, i2=ir[n]**2+ii[n]**2;
   const rate=1e5*Math.sqrt(i2)/amps[n];
   if(v<vmin){vmin=v;minBus=n+1}
   if(v>vmax){vmax=v;maxBus=n+1}
   if(rate>line){line=rate;peakLine=n}
   ps+=p[n];qs+=q[n];loss+=3*i2*r[n];xloss+=3*i2*x[n];
   if(detail){volts.push(v);loads.push(rate)}
  }
  ensure(Math.hypot(mw-ps-loss,mvar-qs-xloss)<1e-8,'功率平衡残差超过容差');
  return {mw,vmin,vmax,minBus,maxBus,line,peakLine,loss,volts,loads};
 };
})();
function checkFlow(f){
 if(f.vmin<.95||f.vmax>1.05){
  const low=f.vmin<.95;
  throw new Error(`节点 ${low?f.minBus:f.maxBus} ${low?'欠压':'过压'} · ${(low?f.vmin:f.vmax).toFixed(7)} p.u.${low?' < 0.95':' > 1.05'}`)
 }
 ensure(f.line<=100,`支路 ${f.peakLine} 过载 · ${f.line.toFixed(3)}%`);
 ensure(f.mw>=0&&f.mw<=10,`上级购电 ${f.mw.toFixed(5)} MW 超出 0 至 10 MW`);
}
function executeStep(t,obs,q,action){
 const bounds=gridMinMax(t), next=[],applied=[],delta=[];
 ensure(Array.isArray(action)&&action.length===3,'每步需提供三台储能的功率');
 for(let j=0;j<3;j++){
  const p=action[j],device=ORDER[j];
  ensure(numeric(p),device+' 功率不是有限数值');
  ensure(Math.abs(p)<=.5+1e-10,`${device} 功率 ${dot(p)} MW 超出 ±0.5 MW，请核对单位`);
  const d=p*(p>=0?.95:1/.95)/.024,k=Math.round(d);
  ensure(Math.abs(d-k)<=1e-5,`${device} 的 ${dot(p)} MW 偏离 0.2 个百分点网格。邻近合法功率约为 ${tickMW(Math.max(-21,Math.min(k,19))).toFixed(8)} MW`);
  const nq=q[j]+k;
  ensure(nq>=bounds[0]&&nq<=bounds[1],`${device} 步后 SOC 为 ${nq/5}%，允许 ${bounds[0]/5}% 至 ${bounds[1]/5}%（含日末恢复约束）`);
  next.push(nq);delta.push(k);applied.push(tickMW(k));
 }
 const f=AC(obs,applied);checkFlow(f);
 const bill=f.mw*obs[2]/12,wear=.08*(Math.abs(delta[0])+Math.abs(delta[1])+Math.abs(delta[2]));
 return {f,next,applied,bill,wear};
}
function simulate(id,day,candidate,details=false){
 const series=DAYS[byId(day)].series;
 const entry=id==='mine'?candidate.days.get(day):custom?custom.records[id].get(day):null;
 const agg={id,day,ok:true,cost:0,bill:0,wear:0,vmin:Infinity,vmax:0,line:0,loss:0,peak:0,n:0,trace:[]};
 let q=[250,250,250],raw=null;
 for(let t=0;t<288;t++){
  raw=null;
  try{
   if(id==='mine'||custom){
    ensure(entry,'前序失败，未启动该日');
    raw=entry.actions[t];
    if(!raw)throw new Error(entry.failure?.detail||'缺少本步动作');
   }else raw=archived(id,day,t);
   const {f,next,applied,bill,wear}=executeStep(t,series[t],q,raw);
   agg.bill+=bill;agg.wear+=wear;agg.cost+=bill+wear;agg.loss+=f.loss/12;
   agg.vmin=Math.min(agg.vmin,f.vmin);agg.vmax=Math.max(agg.vmax,f.vmax);
   agg.line=Math.max(agg.line,f.line);agg.peak=Math.max(agg.peak,f.mw);agg.n++;
   if(details)agg.trace.push({t,...f,raw,applied,soc:q.map(x=>x/5),end:next.map(x=>x/5),bill,wear,cum:agg.cost,power:applied[0]+applied[1]+applied[2]});
   q=next;
  }catch(e){return {...agg,ok:false,cost:null,failure:{t,detail:e.message,raw,q:q.map(x=>x/5)}}}
 }
 if(entry?.failure)return {...agg,ok:false,cost:null,failure:{t:entry.failure.t,detail:entry.failure.detail,raw,q:q.map(x=>x/5)}};
 ensure(q.every(n=>n===250),'日末 SOC 未恢复');
 if(custom)return agg;
 if(id==='linear')ensure(Math.abs(agg.cost-DATA.value_run.days[byId(day)].cost_hint)<1e-6,'线性估值模板复核未通过');
 else if(id!=='mine')statsKeys.forEach((k,j)=>ensure(Math.abs(agg[k]-DATA.baseline[id].daily[byId(day)][j])<(j===0?1e-6:1e-7),`${names[id]} · ${day} 存档复核未通过（${k}）`));
 return agg;
}
function parseBundle(obj){
 ensure(obj&&obj.format==='GridBenchLocal/1'&&obj.protocol==='step-local-v1','请选择接入示例包生成的 .gb.json 文件');
 ensure(obj.suite_id===sid,'算例标识不一致。请用当前套件重新运行策略，旧记录不可混排。');
 ensure(obj.action_unit==='MW'&&obj.positive==='charge'&&JSON.stringify(obj.order)===JSON.stringify(ORDER),'功率单位、充电方向或设备顺序不一致');
 ensure([1,ALL.length].includes(obj.scope)&&Array.isArray(obj.days)&&obj.days.length>0&&obj.days.length<=obj.scope,'记录必须是当前场景的首日或完整日期集');
 ensure(/^[0-9a-f]{64}$/.test(obj.policy_sha256),'缺少策略文件标识');
 const days=new Map();
 for(const [i,r] of obj.days.entries()){
  ensure(r&&r.day===ALL[i]&&Array.isArray(r.actions)&&r.actions.length<=288,'测试日缺失、重复或顺序错误');
  ensure(r.actions.every(a=>Array.isArray(a)&&a.length===3&&a.every(numeric)),`${r.day} 包含非法动作`);
  if(r.failure)ensure(typeof r.failure.detail==='string'&&Number.isInteger(r.failure.t)&&r.failure.t>=0&&r.failure.t<288&&r.failure.t>=r.actions.length-1&&r.failure.t<=r.actions.length, '失败时刻与动作记录不一致');
  else ensure(r.actions.length===288,`${r.day} 需要 288 步记录`);
  days.set(r.day,r);
 }
 ensure(obj.days.length===obj.scope||obj.days.at(-1).failure,'没有提供完整日期，且未记录失败原因');
 return {name:String(obj.name||'我的算法').trim().slice(0,44)||'我的算法',type:'step',interface:obj.interface==='value'?'value':'policy',helper:/^[0-9a-f]{64}$/.test(obj.helper_sha256||'')?obj.helper_sha256:'',days,scope:obj.scope,first:ALL[0],sha:obj.policy_sha256,source:'导入的本地记录'};
}
function parsePlan(txt,file,scale=1,sign=1){
 const lines=txt.replace(/^\uFEFF/,'').replace(/\r/g,'').trim().split('\n');
 ensure(lines.length>=2&&lines.length<=28801,'需要表头和单日或全场景的指令');
 const split=s=>s.split(',').map(v=>v.trim().replace(/^"(.*)"$/,'$1').trim());
 const keys=split(lines[0]).map(v=>v.toLowerCase()),wanted=['day','t','b18','b25','b33'];
 ensure(keys.length===5&&wanted.every(k=>keys.includes(k)),'表头需包含 day,t,B18,B25,B33 五列，无重复列');
 const order=wanted.map(k=>keys.indexOf(k)), days=new Map();
 for(let i=1;i<lines.length;i++){
  const columns=split(lines[i]);
  ensure(columns.length===5&&columns.every(v=>/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(v)&&numeric(Number(v))),`第 ${i+1} 行存在空值或非法数值`);
  const [day,t,...a]=order.map(k=>Number(columns[k]));
  ensure(validDay(day)&&Number.isInteger(t)&&t>=0&&t<288,`第 ${i+1} 行的 day 或 t 越界，请使用当前场景内的日期，t 从 0 到 287`);
  if(!days.has(day))days.set(day,{day,actions:Array(288).fill(null)});
  const record=days.get(day);
  ensure(record.actions[t]===null,`第 ${i+1} 行重复 · ${day} / ${time(t)}`);
  record.actions[t]=a.map(p=>p*scale*sign);
 }
 for(const d of days.values()){
  const missing=d.actions.indexOf(null);
  ensure(missing===-1,`${d.day} 缺少 ${time(missing)}（t=${missing}）的指令`);
 }
 ensure(days.size===1||days.size===ALL.length,'请提供任意完整的单日或当前全部日期');
 return {name:file.replace(/\.csv$/i,'').slice(0,44)||'外部计划',type:'plan',days,scope:days.size,first:Math.min(...days.keys()),sha:'',unit:scale===1?'MW':'kW',sign,source:`${scale===1?'MW':'kW'} · 正值${sign===1?'充':'放'}电`};
}
function mean(xs){return xs.reduce((p,n)=>p+n,0)/xs.length}
function aggregate(records){
 const rows=records.filter(a=>a.ok),bad=records.find(a=>!a.ok);
 if(bad)return {ok:false,failure:bad.failure,day:bad.day,n:rows.length};
 const result={ok:true,n:rows.length};
 for(const k of statsKeys){
  const vals=rows.map(row=>row[k]);
  result[k]=k==='vmin'?Math.min(...vals):['vmax','line','peak'].includes(k)?Math.max(...vals):mean(vals);
 }
 return result;
}
function paired(user,other){
 const gap=user.map((r,i)=>other[i].cost-r.cost),mu=mean(gap),n=gap.length;
 let lo=null,hi=null;
 if(n>=2){
  let seed=893067;
  const samples=new Float64Array(10000);
  for(let k=0;k<samples.length;k++){
   let total=0;
   for(let i=0;i<n;i++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    total+=gap[Math.floor(n*seed/4294967296)];
   }
   samples[k]=total/n;
  }
  samples.sort(); lo=samples[249];hi=samples[9749];
 }
 return {gap,mu,lo,hi,win:gap.filter(n=>n>CASH_EPS).length,loss:gap.filter(n=>n< -CASH_EPS).length,tie:gap.filter(n=>Math.abs(n)<=CASH_EPS).length};
}

