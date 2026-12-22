const $=selector=>document.querySelector(selector), by=id=>document.getElementById(id);
const page=by('page'), dlg=by('modal'), act={}, changes={}, inputs={};
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const f=(x,k=2)=>x===null||!Number.isFinite(x)?'—':x.toLocaleString('zh-CN',{minimumFractionDigits:k,maximumFractionDigits:k});
const plus=(x,k=2)=>(x>0?'+':'')+f(x,k);
const icon=(name,n=16,other='')=>{
 if(!DATA.icons[name]){console.warn('missing icon',name);return ''}
 return `<svg class="ico ${other}" width="${n}" height="${n}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${DATA.icons[name]}</svg>`
};
const btn=(label,name,action,cls='',val='',extras='')=>`<button class="btn ${cls}" data-act="${action}" data-val="${esc(val)}" ${extras}>${name?icon(name):''}${label}</button>`;
const jump=(label,target,cls='primary')=>`<button class="btn ${cls}" data-act="go" data-val="${target}">${label}${icon('ArrowRight')}</button>`;
const sq=(name,label,action,val='',cls='sq',ext='')=>`<button class="${cls}" data-act="${action}" data-val="${esc(val)}" title="${esc(label)}" aria-label="${esc(label)}" ${ext}>${icon(name,16)}</button>`;
const tag=(label,cls='',i='')=>`<span class="tag ${cls}">${i?icon(i,13):''}${label}</span>`;
const labelIcon=(name,extra='')=>`<span class="iconBox ${extra}">${icon(name,18)}</span>`;
const pair=(a,b)=>`<div class="kv"><span>${a}</span><span>${b}</span></div>`;
const head=(title,sub,actions='')=>`<div class="pageTitle"><div class="shrink"><h1>${title}</h1><p>${sub}</p></div><div class="actions">${actions}</div></div>`;
const note=(text,type='note',ic='Info')=>`<div class="${type}">${icon(ic,16)}<div class="shrink">${text}</div></div>`;
const bullet=(id,t='')=>`<span class="tight"><span class="mark" style="--c:${seriesColor[id]}"></span>${t||esc(alg(id))}</span>`;
const opts=(pairs,value)=>pairs.map(([key,t])=>`<option value="${esc(key)}" ${String(key)===String(value)?'selected':''}>${esc(t)}</option>`).join('');
const select=(id,pairs,value,label,cls='')=>`<select class="${cls}" data-change="${id}" aria-label="${esc(label)}">${opts(pairs,value)}</select>`;
const seg=(key,pairs,value,label)=>`<div class="seg" role="group" aria-label="${label}">${pairs.map(([k,n])=>`<button class="${k===value?'on':''}" aria-pressed="${k===value}" data-act="${key}" data-val="${k}">${n}</button>`).join('')}</div>`;
const errText=e=>e?.message||String(e);
const methodInfo={
 linear:['典型电价估值','同一示例接口，按典型日估算储能价值，每步至多 9 个候选。','估值模板'],
 idle:['静置','电池保持 50% SOC，光伏和负荷照常接入。','基础参照'],
 myopic:['当步优化','从当前可行集合中选费用最低的动作，保留日末恢复约束。','传统方法'],
 table:['锚点插值','在固定典型日上递推，再对邻近电量锚点做插值。','表格法'],
 b:['固定日估值','根据下一时刻与三台 SOC 估计后续费用。','单网'],
 br:['固定日估值与随机校正','在 B 的基础上，根据当前量测偏差修正估值。','双网'],
 ops:['预知全天实际量测','使用全天实际数据求得的离线参照，只展示差距。','离线参照']
};
const sample=()=>custom?customSample('py'):({...parseBundle(DATA.sample),source:'分时规则 · 公开算例',example:true});
const st={view:'access',tab:'py',cand:sample(),day:73001,t:48,sel:['idle','myopic','table','b','br','ops'],ref:'br',scope:100,
  unit:'MW',sign:1,run:null,metric:'soc',asset:0,compareDay:73001,traceT:48,traceDay:73001,wave:'savings',node:18,slack:1.04,
  caseDay:73001,sceneT:168,sceneView:'load',base:'br',reportError:null,runNumber:0,screened:false};
const alg=id=>id==='mine'?st.cand.name:names[id];
const candDays=()=>st.cand.scope===ALL.length?ALL:[st.cand.first];
const testDays=()=>st.scope===ALL.length?ALL:[st.day];
const availableMethods=()=>custom?LIVE_IDS:st.cand.interface==='value'?['linear',...baselineIds]:baselineIds;
const selected=()=>availableMethods().filter(id=>st.sel.includes(id));
const comparators=()=>selected().filter(k=>k!=='ops');
const dayPicker=(key,day,ids=ALL,cls='slim')=>select(key,ids.map(d=>[d,'测试日 '+d]),day,'选择测试日',cls);
const footer=(last='')=>`<div class="evidence">${icon('ShieldCheck',15)}<span>${C.schema}</span><span>·</span>${last||'IEEE 33 节点 · 三相平衡交流潮流 · 5 分钟 / 步 · 正充负放'}</div>`;
const views={network:['电网与设备','Network'],scenes:['场景与数据','ChartSpline'],base:['基线算法','Layers3'],
 access:['算法接入','SquareCode'],setup:['对比设置','SlidersHorizontal'],results:['评测结果','ChartColumnBig'],trace:['逐步回放','History']};
const badge=`<svg viewBox="0 0 42 42" aria-hidden="true"><path fill="none" stroke="#69e1c7" stroke-width="3" stroke-linejoin="round" d="M6 12 20.8 4 36 12 21 21 6 12V30L21 38V21M36 12V30L21 38"/><path fill="none" stroke="#e1fff8" stroke-width="2.7" d="M6 30 21 21 36 30"/><g fill="#befbeb"><circle cx="6" cy="12" r="3.6"/><circle cx="21" cy="21" r="4"/><circle cx="36" cy="30" r="3.6"/></g></svg>`;
function renderNav(){
 const row=id=>`<button class="navItem ${id===st.view?'on':''}" ${id===st.view?'aria-current="page"':''} data-act="go" data-val="${id}">${icon(views[id][1],18)}<span>${views[id][0]}</span>${id==='results'&&st.run?'<i class="dot"></i>':''}</button>`;
 by('nav').innerHTML=`<div class="brand">${badge}<div class="wordmark">GridBench<small>配电网调度实验室</small></div></div>
 <button class="project" data-act="protocol"><span class="picon">${icon('FlaskConical',18)}</span><span class="grow"><b>IEEE 33 光储调度</b><small>${custom?'自定义数据':'标准算例'} · ${ALL.length} 日</small></span>${icon('ChevronRight',14)}</button>
 <div class="navLabel">实验准备</div>${['network','scenes','base'].map(row).join('')}
 <div class="navLabel" style="margin-top:24px">算法对比</div>${['access','setup','results','trace'].map(row).join('')}
 <div class="navSpace"></div>
 <div class="sideArt"><svg width="100%" viewBox="0 0 208 75" fill="none"><g stroke="#29616a" stroke-width="1.2"><path d="M-2 52H37L62 28H107L126 48H167L190 25H210M-3 36H29L55 10H93L112 29H159L169 39H210M-3 66H46L66 46H90L111 67H189L211 45"/><path d="M-3 20H15L32 3M167 48L185 67M107 28L131 4H172"/></g><g fill="#60b3ad"><circle cx="37" cy="52" r="2.8"/><circle cx="107" cy="28" r="2.8"/><circle cx="167" cy="48" r="2.8"/><circle cx="185" cy="67" r="2.5"/><circle cx="55" cy="10" r="2"/></g></svg></div>
 <div class="sideFooter"><button class="navItem" data-act="help">${icon('BookOpenText',17)}<span>接入指南</span></button><div class="info"><i class="dot"></i>本机运行<span style="margin-left:auto">v${DATA.version}</span></div></div>`;
 by('topbar').innerHTML=`<div class="inline crumbs"><button class="mobileNav" aria-label="展开导航" data-act="navopen">${icon('Menu',20)}</button><span class="deskCrumb">实验工作区</span>${icon('ChevronRight',13,'deskCrumb')}<span>光储联合调度</span>${icon('ChevronRight',13)}<b>${views[st.view][0]}</b></div>
 <div class="inline">${sq('FolderOpen','载入复核包','loadReview','','ghost loadReview')}<span class="vr"></span><button class="pill" data-act="protocol">${icon('LockKeyhole',14)}<span class="hideSm">${custom?'自定义数据':'标准算例'}已锁定</span><span class="mono">${sid.slice(0,8)}</span></button><span class="vr"></span>${sq('CircleHelp','操作与版本说明','help','','ghost')}</div>`;
}
function modal(title,body,buttons='',width=660){
 dlg.style.width=width+'px';dlg.innerHTML=`<div class="between dialogBar"><h2 id="dialogTitle">${esc(title)}</h2>${sq('X','关闭对话框','close','','ghost')}</div><div class="modalBody stack">${body}</div>${buttons?'<div class="mfooter actions">'+buttons+'</div>':''}`;
 if(!dlg.open)dlg.showModal();
 dlg.scrollTop=0;
}
function clearToast(){
 const t=by('toast');clearTimeout(t.timer);t.className='';t.textContent='';
}
function toast(message,err=false){
 const t=by('toast');t.innerHTML=icon(err?'CircleAlert':'CircleCheck',17)+esc(message);
 t.className='live'+(err?' error':'');
 clearTimeout(t.timer);t.timer=setTimeout(()=>t.className='',3500);
}
function explainError(err){
 const msg=errText(err);
 if(dlg.open){const prior=by('dialogError');if(prior)prior.remove();dlg.querySelector('.modalBody')?.insertAdjacentHTML('afterbegin','<div id="dialogError">'+note(esc(msg),'alert error','CircleAlert')+'</div>');dlg.scrollTop=0}
 else toast(msg,true);
}
act.navopen=()=>{by('nav').classList.add('shown');by('navCover').hidden=false};
act.navclose=()=>{by('nav').classList.remove('shown');by('navCover').hidden=true};
act.close=()=>{dlg.close()};
function go(id,scroll=true){
 clearToast();
 if(dlg.open)dlg.close();
 act.navclose();
 if(!views[id])id='access';
 if(['results','trace'].includes(id)&&!st.run){
  if(!st.reportError&&!st.blocked&&!st.dirty&&st.cand.example){startRun(id);return}
  st.view='setup';render();toast('请先确认当前设置并完成评测');return;
 }
 st.view=id;render();if(scroll)window.scrollTo({top:0,behavior:'instant'});
}
act.go=go.bind(null);
function invalidate(){st.run=null;st.dirty=true;st.reportError=null}
function render(){
 renderNav();
 if(typeof updateDirty==='function')updateDirty();
 const view={access:accessPage,setup:setupPage,results:()=>resultsPage(),trace:()=>tracePage(),network:()=>networkPage(),scenes:()=>scenesPage(),base:()=>basePage()}[st.view];
 page.innerHTML=view();
 afterPaint();
}
function afterPaint(){
 page.querySelectorAll('[data-plot]').forEach(p=>drawPlot(p));
}
document.addEventListener('click',e=>{
 const el=e.target.closest('[data-act]');
 if(!el||el.disabled)return;
 const fn=act[el.dataset.act];if(!fn){console.warn('unhandled',el.dataset.act);return}
 try{Promise.resolve(fn(el.dataset.val,el,e)).catch(explainError)}catch(error){explainError(error)}
});
for(const [event,map,key] of [['change',changes,'change'],['input',inputs,'input']]){
 document.addEventListener(event,e=>{
  const el=e.target;const handler=map[el.dataset?.[key]];if(!handler)return;
  try{Promise.resolve(handler(el.value,el)).catch(explainError)}catch(err){explainError(err)}
 });
}
let resizeTimer=0;window.addEventListener('resize',()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(afterPaint,140)});
document.addEventListener('keydown',e=>{if(e.key==='Escape')act.navclose()});
const download=(name,content)=>saveViaHost(name,content);
const saveJson=(file,obj)=>download(file,JSON.stringify(obj));
act.sdk=()=>saveViaHost('GridBench-SDK.zip',activeRaw,true);
act.csvTemplate=()=>download('actions_example.csv','\uFEFFday,t,B18,B25,B33\r\n'+Array.from({length:288},(_,t)=>`${ALL[0]},${t},0,0,0`).join('\r\n'),'text/csv;charset=utf-8');
act.copy=async v=>{
 const text=by(v).innerText;
 try{await navigator.clipboard.writeText(text);if(!dlg.open)toast('已复制到剪贴板')}
 catch(e){const range=document.createRange();range.selectNodeContents(by(v));const s=window.getSelection();s.removeAllRanges();s.addRange(range);toast('内容已选中，可按 Ctrl+C 复制')}
};

