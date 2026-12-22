// Custom baselines come only from a completed, matching offline training result.
const LIVE_IDS=['idle','myopic','linear','b','br'];
const FIT_KEYS=['ac','adp','base','residual','validation','test'];
const STAGE_NAMES={ac:'交流潮流',adp:'表格 ADP 标签',base:'单网 B',residual:'残差网 R',validation:'验证选模',test:'测试回放'};
const FIT_SEEDS=[202612,202613,202614];
const digestBytes=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
const digestText=value=>digestBytes(new TextEncoder().encode(value));
function axisDeltas(q,bounds){
 const lower=Math.max(-10,bounds[0]-q),upper=Math.min(10,bounds[1]-q);
 return lower<=upper?[...new Set([Math.min(upper,Math.max(lower,0)),lower,upper])]:[];
}
function newRules(day,typical){
 const idle={day:day.day,actions:Array.from({length:288},()=>[0,0,0])};
 const linear={day:day.day,actions:[]};
 const peak=new Float64Array(288);
 for(let t=286;t>=0;t--)peak[t]=Math.max(typical[t+1][2],peak[t+1]);
 let q=[250,250,250];
 for(let t=0;t<288;t++){
  const row=day.series[t],ax=q.map(n=>axisDeltas(n,gridMinMax(t)));
  let best=Infinity,pick=null,next=null,reason='';
  for(const a of ax[0])for(const b of ax[1])for(const c of ax[2]){
   const power=[tickMW(a),tickMW(b),tickMW(c)],nq=[q[0]+a,q[1]+b,q[2]+c];
   let ac;
   try{ac=AC(row,power);checkFlow(ac)}catch(e){if(!reason)reason=e.message;continue}
   const now=ac.mw*row[2]/12+.08*(Math.abs(a)+Math.abs(b)+Math.abs(c));
   const rate=Math.max(0,peak[t]*.95-40);
   const score=now-rate*((nq[0]/5-50)/100+(nq[1]/5-50)/100+(nq[2]/5-50)/100);
   if(score<best){best=score;pick=power;next=nq}
  }
  if(!pick){linear.failure={t,detail:'线性模板没有可行动作。'+reason};break}
  linear.actions.push(pick);q=next;
 }
 return {idle,linear};
}
function validateSpec(p){
 ensure(p?.format==='GridBenchFit/1'&&['typical','csv'].includes(p.source),'训练输入版本不匹配');
 checkRows(p.profiles);
 const n=p.profiles.length;
 const count=(v,lo)=>Number.isInteger(v)&&v>=lo&&v<=100;
 ensure(count(p.n_train,1)&&count(p.n_valid,0)&&count(p.n_test,1),'请检查训练、验证和测试天数。');
 ensure([1,3].includes(p.runs)&&(p.n_valid>0||p.runs===1),'没有验证集时使用一个固定种子。');
 ensure(typeof p.noise==='boolean'&&Number.isInteger(p.seed)&&p.seed>=0&&p.seed<=4294967295,'随机种子必须为 0 到 4294967295 的整数。');
 ensure(Array.isArray(p.sd)&&p.sd.length===3&&p.sd.every(x=>numeric(x)&&x>=0&&x<=100),'相对标准差范围为 0% 至 100%。');
 ensure(Array.isArray(p.tau)&&p.tau.length===3&&p.tau.every(x=>numeric(x)&&x>=1&&x<=1440),'相关时间范围为 1 至 1440 分钟。');
 ensure(['auto','cpu','cuda'].includes(p.device),'训练设备无效。');
 if(p.split==='holdout')ensure(p.n_train+p.n_valid+p.n_test===n,'按日期划分时，训练、验证、测试天数之和必须等于输入天数。');
 else if(p.split==='generated')ensure(p.noise&&p.sd.some(v=>v>0)&&p.n_valid>0&&(n===1||p.n_test===n),'生成模拟日需要至少一个非零扰动和独立验证日。');
 else ensure(p.split==='replay'&&!p.noise&&!p.n_valid&&n===p.n_train&&n===p.n_test,'同样本复算的分组无效。');
 return p;
}
function verifyPlan(p,plan){
 ensure(JSON.stringify(plan?.counts)===JSON.stringify([p.n_train,p.n_valid,p.n_test])&&
  JSON.stringify(plan.seeds)===JSON.stringify(FIT_SEEDS.slice(0,p.runs))&&plan.split===p.split&&
  plan.epochs===960&&plan.rounds===100&&plan.epochs_r===18&&plan.checks===(p.n_valid?94:0)&&
  typeof plan.exposed==='boolean'&&(p.split!=='replay'||plan.exposed),'训练协议或日期划分不匹配。');
}
function decodeActions(x,day){
 ensure(x?.day===day&&Array.isArray(x.ticks)&&x.ticks.length<=864&&x.ticks.length%3===0&&
  x.ticks.every(q=>Number.isInteger(q)&&q>=-21&&q<=19),'训练器动作序列或日期无效。');
 const n=x.ticks.length/3;
 ensure(n===288?!x.failure&&numeric(x.cost):x.failure?.t===n&&typeof x.failure.detail==='string','训练器未附带完整动作或失败原因。');
 return {day,actions:Array.from({length:n},(_,t)=>x.ticks.slice(3*t,3*t+3).map(tickMW)),
         failure:x.failure?{t:n,detail:x.failure.detail.slice(0,300)}:undefined,reference_cost:x.cost};
}
async function fittedScene(raw,output,checksum=null){
 const sealed=await digestText(raw+'\n'+output);
 ensure(!checksum||sealed===checksum,'训练场景的内容校验未通过。');
 const p=validateSpec(JSON.parse(raw)),result=JSON.parse(output),job=await digestText(raw);
 ensure(result?.format==='GridBenchFitResult/1'&&[DATA.version,'1.1.0'].includes(result.version)&&job===result.job_id,'训练成果与输入不匹配。');
 const m=result.training,plan=m?.plan;
 verifyPlan(p,plan);
 ensure(plan.seeds.includes(m.seed)&&Number.isInteger(m.round)&&m.round>=(p.n_valid?12:100)&&m.round<=100&&
  m.probe?.job_id===job&&numeric(m.seconds)&&m.seconds>=0,'选模记录不完整。');
 ensure(Array.isArray(m.histories)&&m.histories.length===p.runs&&m.histories.every((h,i)=>
  h.seed===plan.seeds[i]&&h.residual?.length===100&&h.residual.every((r,j)=>r.round===j+1&&numeric(r.fit_rmse))&&
  h.base_history?.at(-1)?.epoch===960&&h.refreshes?.length===6),'训练历史未完成。');
 ensure(Array.isArray(m.validation)&&m.validation.length===plan.checks*p.runs,'验证记录数量不匹配。');
 if(p.n_valid){
  const eligible=m.validation.filter(r=>r.round>=12&&r.valid_days===p.n_valid&&numeric(r.mean));
  eligible.sort((a,b)=>a.mean-b.mean||a.round-b.round||a.seed-b.seed);
  ensure(eligible[0]?.seed===m.seed&&eligible[0].round===m.round,'验证选模结果与记录不符。');
 }
 const binary=Uint8Array.from(atob(result.weights),v=>v.charCodeAt(0));
 ensure(binary.length===3114020&&await digestBytes(binary)===result.model_id&&new Float32Array(binary.buffer).every(Number.isFinite),'训练模型参数的数量或校验值不正确。');
 const days=checkRows(result.days),typical=result.typical;
 checkRows([{day:1,series:typical}]);
 ensure(days.length===p.n_test,'测试日数量不匹配。');
 const src=p.split==='holdout'?p.profiles.slice(0,p.n_train):p.profiles;
 for(let t=0;t<288;t++)for(let k=0;k<3;k++){
  const avg=src.reduce((s,d)=>s+d.series[t][k],0)/src.length;
  ensure(Math.abs(avg-typical[t][k])<=1e-9*Math.max(1,avg),'公开典型日与训练输入不匹配。');
 }
 if(!p.noise)ensure(days.every((d,i)=>{
  const expected=p.profiles.at(i-p.n_test);
  return d.day===expected.day&&JSON.stringify(d.series)===JSON.stringify(expected.series);
 }),'测试量测与原始日期不一致。');
 const provenance={source:p.source,noise:p.noise,seed:p.seed,sd:p.sd,tau:p.tau,split:p.split,job_id:job,
    model_id:result.model_id,seed_model:m.seed,round:m.round,counts:plan.counts,exposed:plan.exposed};
 const config={...ARCHIVE.public,schema:'GB33-T1',controller:'grid27',source:'GridBench / IEEE33 / local FVI',
   typical,scenario:{model:p.noise?'relative AR(1) + clipping':'provided profiles',sigma:p.noise?p.sd.map(x=>x/100):[0,0,0],correlation_minutes:p.tau}};
 const payload={public:config,days,provenance};
 const suite=JSON.stringify(payload),id=await digestText(suite);
 const records=Object.fromEntries(LIVE_IDS.map(k=>[k,new Map()]));
 for(const k of ['b','br','myopic'])ensure(result.references[k]?.length===days.length,'基线记录缺失。');
 for(const [i,d] of days.entries()){
  for(const k of ['b','br','myopic'])records[k].set(d.day,decodeActions(result.references[k][i],d.day));
  const rules=newRules(d,typical);
  for(const k of ['idle','linear'])records[k].set(d.day,rules[k]);
  if(i%4===3)await delay(0);
 }
 const scene={format:'GridBenchTrained/1',request:raw,result:output,checksum:sealed};
 const data={id,raw:suite,scene,payload,records,stats:{},training:m,model_id:result.model_id};
 // Recheck the retained schedules in the common solver before replacing the session.
 const old=custom;
 try{
  switchDataset(data);
  for(const key of ['b','br','myopic'])for(const d of days){
   const r=simulate(key,d.day,null),ref=records[key].get(d.day);
   ensure(ref.failure?!r.ok&&r.n===ref.failure.t:r.ok&&Math.abs(r.cost-ref.reference_cost)<1e-5,'训练轨迹独立复算失败 · '+key+' · '+d.day);
  }
 }finally{switchDataset(old)}
 return data;
}
async function readTrained(o){
 ensure(o?.format==='GridBenchTrained/1'&&typeof o.request==='string'&&typeof o.result==='string'&&/^[a-f0-9]{64}$/.test(o.checksum),'请选择已训练场景 JSON。');
 return fittedScene(o.request,o.result,o.checksum);
}
