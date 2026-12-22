const chartBook=new Map();
const plot=(key,options)=>{chartBook.set(key,options);return `<div class="plot" data-plot="${key}" aria-label="${esc(options.label)}"></div>`};
function traceOf(id,day){
 const r=st.run;
 if(!r)return simulate(id,day,st.cand,true);
 if(!r.traces)r.traces=new Map();
 const key=id+'-'+day;
 if(!r.traces.has(key)){
  if(r.traces.size>=16)r.traces.delete(r.traces.keys().next().value);
  r.traces.set(key,simulate(id,day,st.cand,true));
 }
 return r.traces.get(key);
}
function drawPlot(host){
 const spec=chartBook.get(host.dataset.plot);if(!spec)return;
 const w=host.clientWidth;if(!w)return;
 const {lines,unit,fmt=1,bars=false,reference,domain,marker,dates,customX}=spec;
 const h=spec.h||210, pad={l:spec.left||(fmt>=3?55:43),b:28,t:12,r:18},W=w-pad.l-pad.r,H=h-pad.t-pad.b;
 if(W<50)return;
 const extent=lines.flatMap(s=>s.values).filter(numeric), n=lines[0].values.length;
 if(!extent.length){host.innerHTML='<p class="sm">没有有效时段</p>';return}
 const all=extent.concat(reference?.map(x=>x.v)||[],bars?[0]:[]);
 const mn=Math.min(...all),mx=Math.max(...all);
 const step0=(mx-mn||Math.max(1,Math.abs(mx)*.1))/4,pow=10**Math.floor(Math.log10(step0));
 const step=[1,1.25,1.5,2,2.5,3,4,5,6,7.5,8,10].find(v=>v*pow>=step0)*pow||step0;
 let min=domain?domain[0]:Math.floor(mn/step)*step,max=domain?domain[1]:Math.ceil(mx/step)*step;
 if(max<=min){min-=step;max+=step}
 const mapX=k=>pad.l+W*(bars?(k+.5)/n:k/Math.max(n-1,1)),mapY=v=>pad.t+(max-v)*H/(max-min);
 const ticks=domain?domain[2]:Math.round((max-min)/step);
 const color=lines[0].color;
 const geom=[];
 for(let i=0;i<=ticks;i++){
  const v=min+(max-min)*i/ticks,Y=mapY(v);
  const dec=spec.yDecimals??(Number.isInteger(step)&&Math.abs(mx-mn)>5?0:fmt);
  geom.push(`<path d="M${pad.l} ${Y}H${w-pad.r}" stroke="${Math.abs(v)<1e-9?'#ccd6e0':'#e6ebf0'}" stroke-dasharray="${Math.abs(v)<1e-9?'0':'3 3'}"/><text x="${pad.l-9}" y="${Y+4}" text-anchor="end">${f(Math.abs(v)<1e-9?0:v,dec)}</text>`);
 }
 const marks=dates?Math.max(1,Math.min(n-1,Math.floor(W/90),6)):w<450?4:6;
 for(let i=0;i<=marks;i++){
  const k=Math.round(i*(n-1)/marks),X=dates?(bars?mapX(k):mapX(k)):pad.l+W*i/marks;
  const txt=dates?dates[k]:customX?customX(k):time(Math.round(288*i/marks));
  geom.push(`<text x="${X}" y="${h-5}" text-anchor="${bars&&W/n>90?'middle':i===marks?'end':i===0?'start':'middle'}">${txt}</text>`);
 }
 if(reference)for(const a of reference){
  const Y=mapY(a.v);geom.push(`<path d="M${pad.l} ${Y}h${W}" stroke="#d18b49" stroke-dasharray="5 5"/><text x="${w-pad.r-2}" y="${Y-5}" style="fill:#a46628" text-anchor="end">${esc(a.text)}</text>`)
 }
 if(bars){
  const step=W/n, bw=step*.69;
  lines[0].values.forEach((v,i)=>{
    const a=mapY(v),b=mapY(0),color=v>1e-6?'#199b88':v< -1e-6?'#d78c50':'#8192a8';
    geom.push(`<rect x="${mapX(i)-bw/2}" y="${Math.min(a,b)}" width="${bw}" height="${Math.max(.6,Math.abs(a-b))}" rx="${Math.min(1.6,bw*.26)}" fill="${color}" opacity="${i===marker?1:.77}"/>`);
  });
 }else{
  for(const item of [...lines].reverse()){
   const data=item.values;
   const d=data.map((v,i)=>numeric(v)?(i&&numeric(data[i-1])?'L':'M')+mapX(i).toFixed(2)+' '+mapY(v).toFixed(2):'').join(' ');
   if(item.fill&&data.every(numeric))geom.push(`<path d="${d} L${mapX(n-1)} ${mapY(min)} L${mapX(0)} ${mapY(min)}Z" fill="url(#fill-${host.dataset.plot})"/>`);
   geom.push(`<path d="${d}" stroke="${item.color}" stroke-width="${item.dash?1.7:2.05}" stroke-linecap="round" stroke-linejoin="round" fill="none" ${item.dash?'stroke-dasharray="5 4"':''}/>`);
  }
 }
 const pointer=(k,kind)=>{
  if(k===undefined||k<0||k>=n)return '';
  const x=mapX(k);
  return `<path d="M${x} ${pad.t}V${pad.t+H}" stroke="${kind==='fixed'?'#577684':'#657d88'}" stroke-dasharray="3 3" opacity=".8"/>`+
   lines.filter(s=>numeric(s.values[k])).map(s=>`<circle cx="${x}" cy="${mapY(s.values[k])}" r="3.8" stroke="#fff" stroke-width="1.5" fill="${bars?(s.values[k]<0?'#ba6a29':'#118e7e'):s.color}"/>`).join('')
 };
 host.innerHTML=`<svg role="img" aria-label="${esc(spec.label)}" width="${w}" height="${h}"><defs><linearGradient id="fill-${host.dataset.plot}" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stop-color="${color}" stop-opacity=".15"/><stop offset="100%" stop-color="${color}" stop-opacity=".01"/></linearGradient></defs>${geom.join('')}<g class="markfixed">${pointer(marker,'fixed')}</g><g class="hoverline"></g></svg><div class="plotTip" hidden></div>`;
 const tooltip=host.querySelector('.plotTip'),hover=host.querySelector('.hoverline'),fixed=host.querySelector('.markfixed');
 host.updateMarker=k=>{fixed.innerHTML=pointer(k,'fixed')};
 const position=e=>{
   const x=e.clientX-host.getBoundingClientRect().left-pad.l,k=bars?Math.floor(x*n/W):Math.round(x*(n-1)/W);
   return Math.max(0,Math.min(n-1,k));
 };
 host.onpointermove=e=>{
  const k=position(e);
  fixed.style.opacity='.2';hover.innerHTML=pointer(k,'hover');
  tooltip.hidden=false;
  tooltip.innerHTML=`<b>${dates?'测试日 '+dates[k]:customX?customX(k):time(k)}</b>`+lines.map(s=>`<div class="between"><span class="tight"><i class="mark" style="--c:${s.color}"></i>${esc(s.name)}</span><strong>${f(s.values[k],fmt)} ${esc(unit)}</strong></div>`).join('');
  const x=mapX(k),wid=tooltip.offsetWidth;
  tooltip.style.left=Math.max(0,Math.min(w-wid-1,x+wid+13<w?x+12:x-wid-12))+'px';
 };
 host.onpointerleave=()=>{tooltip.hidden=true;hover.innerHTML='';fixed.style.opacity='1'};
 host.onclick=e=>spec.pick?.(position(e));
}
const metrics={
 soc:{title:'荷电状态',unit:'%',fmt:1,domain:[0,100,5],yDecimals:0},
 power:{title:'储能功率',unit:'MW',fmt:4,domain:[-.6,.6,4],yDecimals:1},
 voltage:{title:'最低电压',unit:'p.u.',fmt:5,domain:[.94,1.06,6],yDecimals:2,reference:[{v:.95,text:'下限 0.95'}]},
 cost:{title:'累计费用',unit:'元',fmt:2,left:61,yDecimals:0},
 grid:{title:'主网购电',unit:'MW',fmt:3,yDecimals:1},
 loss:{title:'线路损耗',unit:'kW',fmt:2,yDecimals:0}
};
function metricValues(rows,m,asset=0){
 const values=Array.from({length:288},(_,t)=>{
  const r=rows[t];if(!r)return null;
  if(m==='soc')return r.soc[asset];
  if(m==='power')return r.applied[asset];
  if(m==='voltage')return r.vmin;
  if(m==='cost')return r.cum;
  if(m==='loss')return r.loss*1000;
  return r.mw;
 });
 if(m==='soc')values.push(rows.length===288?rows[287].end[asset]:null);
 return values;
}
function dualChart(key,m,day,options={}){
 const spec=metrics[m];
 const lines=['mine',st.ref].map((id,i)=>({name:alg(id),color:seriesColor[id],values:metricValues(traceOf(id,day).trace,m,st.asset),fill:!i&&m!=='power',dash:i===1&&m==='power'}));
 return plot(key,{...spec,label:spec.title+'对比',lines,...options});
}
function legend(names){return `<div class="legend">${names.map(id=>typeof id==='string'?bullet(id):`<span class="tight"><i class="mark" style="--c:${id.color}"></i>${esc(id.name)}</span>`).join('')}</div>`}
const assets=()=>select('asset',ORDER.map((id,j)=>[j,id+' 储能']),st.asset,'查看设备','slim');
changes.asset=v=>{st.asset=Number(v);render()};

