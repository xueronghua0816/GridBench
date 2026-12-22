const stat=(title,value,suffix,detail,ico='',cl='')=>`<div><div class="statTitle">${ico&&icon(ico,15)}${title}</div><div class="statValue ${cl}">${value}<span> ${suffix}</span></div><div class="statHint">${detail}</div></div>`;
const diffClass=n=>n>1e-6?'good':n< -1e-6?'amber':'';
const moneyGap=(n,prefix='')=>Math.abs(n)<=CASH_EPS?prefix+'持平':`${prefix}${n>0?'少支出':'多支出'} ${f(Math.abs(n))} 元`;
const refPick=()=>select('ref',comparators().map(id=>[id,names[id]]),st.ref,'主对照');
function pairPanel(){
 const c=st.cand,r=st.run;
 return `<div class="qrow"><div class="refs"><b class="tight"><i class="mark" style="--c:${seriesColor.mine}"></i><span class="ell" title="${esc(c.name)}">${esc(c.name)}</span></b>${tag(c.type==='step'?(c.example?'示例策略':'本机逐步'):'计划回放',c.type==='plan'?'warn':'ok')}
 <span class="pairFlag">对比</span>${refPick()}</div>
 <div class="inline sub"><button class="link" data-act="disclosureNote">${eligibility().label} ${icon('Info',14)}</button><span class="vr"></span><span class="tight">${icon('CalendarDays',15)}${r.days.length>1?rangeLabel(r.days):r.days[0]+' · 仅作调试'}</span><span class="vr"></span><span>${f(288*r.days.length,0)} 个计划时段</span></div></div>`;
}
function scoreTable(){
 const r=st.run,plan=!eligibility().ok;
 const row=(id)=>{
  const a=r.totals[id],mine=id==='mine',full=id==='ops',ref=id===st.ref;
  const gap=a.ok&&r.totals.mine.ok?a.cost-r.totals.mine.cost:null;
  const cell=(key,k)=>a.ok?f(a[key],k):'—';
  const mode=full?tag('离线参照','warn'):mine?tag(plan?(st.cand.type==='plan'?'给定计划':'单列检查'):st.cand.example?'示例':'本机逐步',plan?'warn':'ok'):ref?tag('主对照','blue'):tag('内置基线');
  return `<tr class="${a.ok?(mine?'emph':ref?'pick':''):'danger'}">
  <td><span class="inline"><span class="mark" style="--c:${seriesColor[id]}"></span><span style="max-width:190px" class="ell" title="${esc(alg(id))}">${esc(alg(id))}</span>${mode}</span></td>
  <td class="number"><b>${cell('cost',2)}</b></td><td class="number">${cell('bill',2)}</td><td class="number">${cell('wear',2)}</td>
  <td class="number">${cell('loss',3)}</td><td class="number">${cell('vmin',6)}</td><td class="number">${cell('line',2)}</td>
  <td class="number">${a.n} / ${r.days.length}</td><td class="number">${mine||full||!numeric(gap)?'—':`<button class="link" data-act="setRef" data-val="${id}">${ref?'已选择':'设为对照'}</button>`}</td></tr>`;
 };
 return `<section class="card">
  <div class="heading"><h2>方案明细</h2><button class="link" data-act="methodNotes">计费与比较口径 ${icon('CircleHelp',14)}</button></div>
  <div class="tabular"><table class="comparison"><thead><tr><th>策略与来源</th><th class="number">日均总费用 / 元</th><th class="number">购电费 / 元</th><th class="number">折损费 / 元</th><th class="number">网损 / MWh</th><th class="number">最低电压 / p.u.</th><th class="number">最高负载率 / %</th><th class="number">合格天数</th><th></th></tr></thead>
  <tbody>${plan?'':row('mine')}${comparators().map(row).join('')}</tbody>
  ${plan?`<tbody><tr><th colspan="9">${st.cand.type==='plan'?'单列计划回放':'单列诊断结果'} · ${eligibility().label}</th></tr>${row('mine')}</tbody>`:''}
  ${r.ids.includes('ops')?`<tbody><tr><th colspan="9">全信息离线参照 · 已知整天真实轨迹，不参与在线比较</th></tr>${row('ops')}</tbody>`:''}
  </table></div><div class="compactNotes">费用和网损按日取均值，电压与负载率取整个评测范围的极值。差额按未舍入金额计算。</div>
 </section>`;
}
function failurePanel(){
 const r=st.run,a=r.totals.mine,first=r.errors[0],failure=first.failure;
 const active=r.errors.filter(y=>st.cand.days.has(y.day)),unrun=r.errors.length-active.length;
 return `<section class="card padded stack">
 <div class="between wrap"><h2>${tag('未通过','err','CircleAlert')} 评测存在失败日</h2>${btn('回到接入页','ArrowLeft','go','','access')}</div>
 <div class="statBar"><div>${stat('已通过',a.n,'天','整日完成并通过约束')}</div><div>${stat('有失败记录',active.length,'天','保留失败前缀与错误')}</div><div>${stat('无记录',unrun,'天','未计算费用')}</div><div>${stat('日均费用','—','','暂不比较')}</div></div>
 ${note(`<b>首次失败 · ${first.day} / ${time(failure.t)}</b><br>${esc(failure.detail)}<br>${failure.raw?'原始指令 ['+failure.raw.map(u=>f(u,7)).join(', ')+'] MW':'该时段没有可执行指令'}`,'alert error','CircleAlert')}
 ${note('任何失败日或缺少记录都会使整组费用对比暂停。未自动修复动作，未用部分成功日推算收益。')}
 <div class="tabular"><table><thead><tr><th>测试日</th><th>停止时间</th><th>完成步数</th><th>原因</th><th></th></tr></thead><tbody>${r.errors.slice(0,5).map(row=>`<tr><td>${row.day}</td><td>${time(row.failure.t)}</td><td>${row.n} / 288</td><td class="dangerText" style="white-space:normal">${esc(row.failure.detail)}</td><td>${btn('定位','LocateFixed','locate','small',row.day)}</td></tr>`).join('')}</tbody></table></div>
 ${r.errors.length>5?'<div class="sm">已展示前 5 天，所有失败原因可从导出记录中查看。</div>':''}
 </section>`;
}
function resultsPage(){
 const r=st.run,c=st.cand,plan=c.type==='plan',days=r.days,ref=st.ref;
 const header=head('评测结果',plan?'给定计划与所选基线在同一物理模型下复算，单列展示费用差。':'每种方法独立更新 SOC，按相同测试日逐日配对结算。',
 btn('对比设置','SlidersHorizontal','go','','setup')+btn('导出结果','Download','exportDialog','primary'));
 const otherIssues=comparators().filter(id=>!r.totals[id].ok);
 const warning=otherIssues.length?methodFailureNote(otherIssues):'';
 if(r.errors.length||!r.totals[ref].ok)return header+pairPanel()+'<div class="stack">'+(r.errors.length?failurePanel():'')+warning+scoreTable()+'</div>';
 const a=r.totals.mine,b=r.totals[ref],p=paired(r.pool.mine,r.pool[ref]);
 const win='更省天数';
 const costNote=days.length===1?'单日调试，不推断泛化性':`日均购电 ${f(a.bill)} 元`;
 const gapText=Math.abs(p.mu)<=CASH_EPS?'费用持平':p.mu>0?'平均每天节省':'平均每天多支出';
 return header+pairPanel()+`<div class="stack">
 ${warning}
 ${!eligibility().ok?note(eligibility().detail,'alert'):''}
 ${r.initialRef!==st.ref?note('当前为探索性对照。评测开始时的主对照是“'+names[r.initialRef]+'”，导出时将同时保留两个选择。','note gray','GitCompareArrows'):''}
 <section class="card statBar">
 ${stat(days.length===1?'我的当日费用':'我的日均费用',f(a.cost),'元',costNote,'Calculator')}
 ${stat(days.length>1?gapText:gapText.replace('平均每天','当日'),f(Math.abs(p.mu)),'元',`对照费用 ${f(b.cost)} 元`,p.mu>=0?'TrendingDown':'TrendingUp',diffClass(p.mu))}
 ${!eligibility().ok?stat('比较资格','单列','','不统计在线胜负','Info'):stat(win,p.win,'/ '+days.length+' 天',`持平 ${p.tie} 天 · 更贵 ${p.loss} 天`,'CalendarDays')}
 ${stat('约束检查',a.n,'/ '+days.length+' 天','无越限 · 日末电量全部达标','ShieldCheck','good')}</section>
 <div class="reportGrid">
 <section class="card">
 <div class="heading"><h2>${st.wave==='savings'?'逐日费用差额':metrics[st.wave].title+'对比'} <small>${st.wave==='savings'?'元 / 日':metrics[st.wave].unit}</small></h2>
 ${seg('reportWave',[...(days.length>1?[['savings','费用差']]:[]),['soc','SOC'],['power','功率'],['voltage','电压']],st.wave,'对比指标')}</div>
 <div class="padX vstack" style="padding-bottom:15px">
 ${st.wave==='savings'?`<div class="between wrap"><span class="sm">主对照费用 − 我的费用</span><div class="legend"><span class="tight"><i class="mark" style="--c:#199b88"></i>节省</span><span class="tight"><i class="mark" style="--c:#d78c50"></i>多支出</span></div></div>`:
 `<div class="between wrap">${legend(['mine',ref])}${['soc','power'].includes(st.wave)?assets():''}</div>`}
 ${st.wave==='savings'?plot('gap',{bars:true,lines:[{values:p.gap,name:'费用差',color:seriesColor.mine}],dates:days,fmt:2,left:53,unit:'元',h:194,marker:days.indexOf(st.compareDay),pick:k=>{st.compareDay=days[k];render()},label:'逐日费用差额，正数表示节省'}):dualChart('dual',st.wave,st.compareDay,{h:194,pick:k=>{st.traceDay=st.compareDay;st.metric=st.wave;st.traceT=Math.min(k,287);go('trace')}})}
 <div class="between wrap sm">${st.wave==='savings'?`<span>${eligibility().ok?'日均差的 95% 区间 ['+f(p.lo)+', '+f(p.hi)+'] 元':'仅复核费用差异，不给出推断区间'}</span><button class="link" data-act="methodNotes">配对方法 ${icon('CircleHelp',14)}</button>`:`<span>测试日 ${st.compareDay} · 点击曲线查看该步动作</span>${btn('展开回放','ArrowUpRight','openTrace','small')}`}</div>
 </div></section>
 <section class="card padded vstack breakdown" id="dayBreakdown">${dayCosts()}</section>
 </div>
 ${scoreTable()}
 </div>${footer('本机复算无法证明测试集隔离。可查看本轮声明及实验协议。')}`;
}
function dayCosts(){
 const d=st.compareDay,r=st.run,j=r.days.indexOf(d),a=r.pool.mine[j],b=r.pool[st.ref][j],gap=b.cost-a.cost;
 return `<div class="between wrap"><h2>当日拆解</h2>${dayPicker('compareDay',d,r.days)}</div>
 <div style="margin:3px 0"><div class="sm">相对${esc(names[st.ref])}</div><div class="currency ${diffClass(gap)}">${moneyGap(gap)}</div></div>
 <div class="moneyLine"><span class="tight shrink"><i class="mark" style="--c:${seriesColor.mine}"></i><span class="ell">我的策略</span></span><b>¥${f(a.cost)}</b></div>
 <div class="moneyLine">${bullet(st.ref)}<b>¥${f(b.cost)}</b></div>
 <div class="divider"></div>
 <div class="sm">以下差额为对照减去我的策略</div>
 ${pair('购电费差',plus(b.bill-a.bill)+' 元')}${pair('折损费差',plus(b.wear-a.wear)+' 元')}${pair('网损差',plus(b.loss-a.loss,4)+' MWh')}
 <div class="grow"></div>
 ${btn('查看 288 步回放','CirclePlay','openTrace','soft')}`;
}
act.setRef=id=>{st.ref=id;st.run.saved=false;render();window.scrollTo({top:0,behavior:'smooth'})};
act.reportWave=k=>{st.wave=k;render()};
changes.compareDay=v=>{st.compareDay=Number(v);render()};
act.openTrace=()=>{st.traceDay=st.compareDay;st.traceT=st.t;st.metric=['soc','power','voltage'].includes(st.wave)?st.wave:'soc';go('trace')};
act.locate=v=>{st.traceDay=Number(v);st.traceT=st.run.pool.mine[st.run.days.indexOf(st.traceDay)].failure.t;go('trace')};
function tracePanel(id){
 const t=st.traceT,day=traceOf(id,st.traceDay),r=day.trace[t],other=id===st.ref;
 const title=`<div class="between wrap"><h2 class="shrink">${bullet(id)}</h2>${tag(other?'主对照':st.cand.type==='plan'?'给定计划':'当前策略',other?'blue':'ok')}</div>`;
 if(!r)return `<section class="card padded stack">${title}${note(`在 ${time(day.failure.t)} 停止。${esc(day.failure.detail)}`,'alert error','CircleAlert')}
 <pre class="monobar">${esc(JSON.stringify(day.failure.raw??'无输出'))}</pre>${btn('回到失败时刻','LocateFixed','failStep','soft',id)}</section>`;
 return `<section class="card padded stack">
 ${title}${powerTable(r)}
 <div class="grid2" style="gap:8px 20px">
 ${pair('本步总费用','<b>'+f(r.bill+r.wear,4)+' 元</b>')}${pair('当日累计',f(r.cum)+' 元')}
 ${pair('购电费',f(r.bill,4)+' 元')}${pair('折损费',f(r.wear,4)+' 元')}
 ${pair('主网购电',f(r.mw,5)+' MW')}${pair('线路损耗',f(r.loss*1000,3)+' kW')}
 </div>
 <div class="between wrap vStrip"><div><span class="sm">最低电压 · 节点 ${r.minBus}</span><div><b>${f(r.vmin,7)}</b> p.u.</div></div><div><span class="sm">最高负载率 · 线路 ${r.peakLine}</span><div><b>${f(r.line,3)}</b> %</div></div>
 <button class="link" data-act="allNodes" data-val="${id}">各节点 ${icon('ArrowUpRight',14)}</button></div></section>`;
}
function tracePage(){
 const carry=st.run.days,day=st.traceDay,t=st.traceT,m=st.metric;
 return head('逐步回放','两种策略面对相同的实际量测，沿各自的 SOC 轨迹运行。',
 btn('返回结果','ArrowLeft','go','','results')+btn('导出当日明细','FileDown','traceFile','primary'))+
 `<div class="stack"><section class="card">
 <div class="heading"><div class="inline wrap">${dayPicker('traceDay',day,carry,'')}${refPick()}</div>
 <div class="inline wrap">${seg('metric',[['soc','SOC'],['power','功率'],['voltage','电压'],['grid','购电'],['loss','网损'],['cost','费用']],m,'回放指标')}${['soc','power'].includes(m)?assets():''}</div></div>
 <div class="padX vstack">
 <div class="between wrap"><span class="sub">${metrics[m].title}（${metrics[m].unit}）</span>${legend(['mine',st.ref])}</div>
 ${dualChart('live',m,day,{marker:t,h:205,pick:k=>moveTrace(Math.min(287,k))})}
 </div>
 <div class="traceTop wrap"><div class="inline">${sq('ChevronLeft','前一时段','traceStep','-1')}<b class="traceTime" id="traceTime">${time(t)}</b>${sq('ChevronRight','后一时段','traceStep','1')}</div>
 <div class="rangeWrap"><input type="range" aria-label="回放步" min="0" max="287" step="1" data-input="traceT" id="traceSlider" value="${t}"></div>
 <div class="sm" id="tIndex">t = ${t}</div>${btn('最大费用差','LocateFixed','maxGap','small')}</div>
 </section>
 <div id="traceValues" class="stack">${traceNumbers()}</div></div>${footer('同一步费用差不等于全天收益。请同时查看各自累计费用和日末电量。')}`;
}
function traceNumbers(){
 const t=st.traceT,d=st.traceDay,u=DAYS[byId(d)].series[t],a=traceOf('mine',d).trace[t],b=traceOf(st.ref,d).trace[t];
 return `<div class="card traceTop between wrap"><b>共同量测</b>
 <span class="tight sub">${icon('Activity',16)}负荷倍率 <b>${f(u[0],5)}</b></span><span class="tight sub">${icon('Sun',16)}光伏 <b>${f(u[1],5)} MW</b></span>
 <span class="tight sub">${icon('Zap',16)}电价 <b>${f(u[2],2)} 元/MWh</b></span>${a?tag('本步'+moneyGap(b.bill+b.wear-a.bill-a.wear),b.bill+b.wear>=a.bill+a.wear?'ok':'warn'):tag('本步无有效指令','err')}</div>
 <div class="grid2">${tracePanel('mine')}${tracePanel(st.ref)}</div>`;
}
function moveTrace(t){
 st.traceT=Math.max(0,Math.min(287,t));by('traceTime').textContent=time(st.traceT);by('tIndex').textContent='t = '+st.traceT;by('traceSlider').value=st.traceT;
 by('traceValues').innerHTML=traceNumbers();const p=page.querySelector('[data-plot="live"]');p.updateMarker(st.traceT);chartBook.get('live').marker=st.traceT;
}
act.traceStep=v=>moveTrace(st.traceT+Number(v));inputs.traceT=v=>moveTrace(Number(v));
changes.traceDay=v=>{st.traceDay=Number(v);render()};
act.metric=v=>{st.metric=v;render()};
act.failStep=id=>moveTrace(traceOf(id||'mine',st.traceDay).failure.t);
act.maxGap=()=>{
 const x=traceOf('mine',st.traceDay).trace,y=traceOf(st.ref,st.traceDay).trace;
 if(!x.length||!y.length){toast('没有已完成的共同步',true);return}
 let best=0,amount=-1;x.slice(0,y.length).forEach((r,k)=>{const v=Math.abs(r.bill+r.wear-y[k].bill-y[k].wear);if(v>amount){best=k;amount=v}});
 moveTrace(best);toast('已定位至两种策略单步总费用差绝对值最大的时段')
};
act.allNodes=id=>{
 const r=traceOf(id,st.traceDay).trace[st.traceT],flow=AC(DAYS[byId(st.traceDay)].series[st.traceT],r.applied,1.04,true);
 modal('潮流明细 · '+alg(id)+' / '+time(st.traceT),`<p>节点 1 为平衡节点，其余节点列出上游支路的电流及负载率。</p>
 <div class="tabular"><table><thead><tr><th>节点</th><th class="number">电压 p.u.</th><th class="number">上游支路</th><th class="number">电流 A</th><th class="number">负载率</th></tr></thead><tbody>${flow.volts.map((v,i)=>{const l=NET.lines[i-1];return `<tr class="${i===r.minBus-1?'emph':''}"><td>${i+1}</td><td class="number">${f(v,8)}</td><td class="number">${l?l.fr+' → '+l.to:'—'}</td><td class="number">${l?f(flow.loads[i-1]*l.ampacity_a/100,4):'—'}</td><td class="number">${l?f(flow.loads[i-1],3)+'%':'—'}</td></tr>`}).join('')}</tbody></table></div>`,btn('关闭','','close'),680);
}

