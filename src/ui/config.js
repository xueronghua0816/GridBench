function feederMap(flow){
 const loc={};
 for(let i=1;i<=18;i++)loc[i]=[40+(i-1)*46,153];
 for(let i=19;i<=22;i++)loc[i]=[86+(i-19)*60,54];
 for(let i=23;i<=25;i++)loc[i]=[132+(i-23)*46,252];
 for(let i=26;i<=33;i++)loc[i]=[270+(i-26)*74,252];
 const line=NET.lines.map((l,j)=>{
  const a=loc[l.fr],b=loc[l.to];
  return `<path d="M${a[0]} ${a[1]} L${b[0]} ${b[1]}" stroke="${flow.loads[j]>100?'#c34c28':'#91acbf'}" stroke-width="2.3"/>`
 }).join('');
 const nodes=Object.keys(loc).map(k=>{
  const n=Number(k),[x,y]=loc[n],v=flow.volts[n-1],bat=[18,25,33].includes(n),bad=v<.95||v>1.05;
  const color=bad?'#c04626':n===1?'#485dc6':bat?'#0b8178':'#678197';
  return `<g data-act="node" data-val="${n}"><title>节点 ${n} · ${f(v,6)} p.u.</title>${st.node===n?`<circle cx="${x}" cy="${y}" r="21" fill="${color}" opacity=".16"/>`:''}
  <circle cx="${x}" cy="${y}" r="14.8" stroke="${color}" stroke-width="1.5" fill="${bat||bad||n===1||st.node===n?color:'#fff'}"/>
  <text x="${x}" y="${y+4.5}" text-anchor="middle" fill="${bat||bad||n===1||st.node===n?'#fff':'#314e64'}" font-size="13" font-weight="600">${n}</text>
  ${bat||n===1?`<text x="${x}" y="${y===252?y+36:y-27}" text-anchor="middle" fill="${color}" font-size="12.5">${n===18?'光伏 + 储能':n===1?'平衡节点':'储能'}</text>`:''}</g>`
 }).join('');
 return `<div class="mapScroll"><svg viewBox="0 0 868 314" class="svgFeeder" width="100%" aria-label="33 节点辐射网，可选择节点查看电压。">${line}${nodes}</svg></div>`
}
function networkPage(){
 const n=st.node,b=NET.loads.find(b=>b.bus===n),l=NET.lines.find(l=>l.to===n),day=DAYS[byId(st.caseDay)],row=day.series[st.sceneT];
 const flow=AC(row,[0,0,0],st.slack,true),v=flow.volts[n-1],bad=v<.95||v>1.05;
 const bg=st.slack!==1.04;
 return head('电网与设备','固定 IEEE 33 节点。查看不同日期和时段下的静置工况。',
 btn('基准换算','Calculator','bases')+jump('查看场景','scenes'))+
 `<div class="cols" style="grid-template-columns:minmax(0,1.85fr) minmax(310px,1fr)">
 <div class="stack"><section class="card">
 <div class="heading"><h2>${labelIcon('Network')}IEEE 33 节点配电网</h2>${tag('32 条投运支路','blue')}</div>
 <div class="padX stack" style="padding-bottom:16px">
 ${feederMap(flow)}
 <div class="between wrap"><div class="legend">${[['#485dc6','平衡节点'],['#0b8178','储能'],['#678197','负荷节点'],['#c04626','电压越限']].map(([c,n])=>`<span class="tight"><i class="mark" style="--c:${c}"></i>${n}</span>`).join('')}</div><button class="link" data-act="gridTable">支路参数 ${icon('ArrowUpRight',14)}</button></div>
 </div>
 <div class="lineTop padded vstack"><div class="between wrap"><h3>储能静置试算</h3>${bg?tag('仅供试算','warn'):tag('原始电压','ok')}</div>
 <div class="wrap">${dayPicker('caseDay',st.caseDay)}${select('sceneT',Array.from({length:288},(_,t)=>[t,time(t)]),st.sceneT,'时刻','slim')}
 <span class="sm">平衡节点</span>${tag('固定 1.040 p.u.','blue','LockKeyhole')}</div>
 <div id="slackPreview">${slackNote(flow)}</div>
 </div></section>
 <div class="card padded vstack"><h2>标幺基准</h2><div class="numeric3"><div><small>线电压</small><div class="nvalue">12.66 <small>kV</small></div></div><div><small>三相总容量</small><div class="nvalue">10 <small>MVA</small></div></div><div><small>线电流</small><div class="nvalue">456.04 <small>A</small></div></div></div></div>
 </div>
 <div class="stack"><section class="card padded stack">
 <div class="between wrap"><h2>节点详情</h2>${select('node',Array.from({length:33},(_,i)=>[i+1,'节点 '+(i+1)]),n,'节点','slim')}</div>
 <div class="sideV"><div class="between"><span class="sm">${time(st.sceneT)} · 电压幅值</span>${tag(bad?'越限':'合格',bad?'err':'ok')}</div><span class="currency">${f(v,6)} p.u.</span></div>
 <div class="vstack">${pair('基础有功',f((b?.p_mw||0)*1000,1)+' kW')}${pair('基础无功',f((b?.q_mvar||0)*1000,1)+' kvar')}${pair('当前负荷倍率',f(row[0],4))}
 ${l?pair('上游支路',l.fr+' → '+l.to)+pair('线路阻抗',l.r+' + j'+l.x+' Ω')+pair('模拟电流限值',l.ampacity_a+' A')+pair('当前负载率',f(flow.loads[n-2],2)+'%'):pair('主网输入',f(flow.mw,5)+' MW')}</div>
 </section>
 <div class="card padded"><h2>已接入设备</h2>
 ${[18,25,33].map(bus=>`<div class="assetTile">${labelIcon('BatteryCharging')}<span class="grow"><b>B${bus}</b><small class="block">0.5 MW / 1 MWh</small></span><button class="link" data-act="node" data-val="${bus}">节点 ${bus}</button></div>`).join('')}
 <div class="assetTile">${labelIcon('Sun','blu')}<span class="grow"><b>PV18</b><small class="block">0.8 MW · 实发 ${f(row[1],3)} MW</small></span><button class="link" data-act="node" data-val="18">节点 18</button></div>
 <div class="sm">储能效率各 95%，SOC 范围 10% 至 90%。光伏固定出力，所有设备无无功调节。</div></div></div></div>`;
}
function slackNote(flow){
 let line=`最低 ${f(flow.vmin,6)} p.u.（节点 ${flow.minBus}） · 最高 ${f(flow.vmax,6)} p.u. · 主网 ${f(flow.mw,4)} MW`;
 try{checkFlow(flow);return note('静置可行 · '+line,'note','CircleCheck')}
 catch(e){return note(esc(e.message)+'。仅反映本时段静置工况。','alert error','CircleAlert')}
}
act.node=v=>{st.node=Number(v);render()};changes.node=act.node;
changes.caseDay=v=>{st.caseDay=Number(v);render()};
changes.sceneT=v=>{st.sceneT=Number(v);render()};
act.gridTable=()=>modal('支路参数',`<p>R、X 按 Ω 计。电流限值沿用原算例的实验设置，由基准电流乘 1.25 再按 50 A 向上取整。</p>
 <div class="tabular"><table><thead><tr><th>线路</th><th>起点 → 终点</th><th>R</th><th>X</th><th>限值 / A</th></tr></thead>
 <tbody>${NET.lines.map((l,i)=>`<tr><td>${i+1}</td><td>${l.fr} → ${l.to}</td><td>${l.r}</td><td>${l.x}</td><td>${l.ampacity_a}</td></tr>`).join('')}</tbody></table></div>`,btn('关闭','','close'));
act.bases=()=>{
 modal('平衡三相基准换算',`<p>给定线电压和线电流，换算三相总容量与阻抗基准。此计算不改动实验。</p>
 <div class="grid2"><label class="fieldLabel">基准线电压 / kV<input type="number" value="12.66" min="0.001" step="any" id="kv" data-input="convert"></label>
 <label class="fieldLabel">基准线电流 / A<input type="number" min="0.001" step="any" value="456.04286666" id="amp" data-input="convert"></label></div>
 <div class="sideV vstack" id="converted" aria-live="polite"></div>${note('线路额定电流是支路约束。基准电流只用于标幺换算。')}`,btn('关闭','','close'));
 inputs.convert();
};
inputs.convert=()=>{const u=by('kv').valueAsNumber,i=by('amp').valueAsNumber,mva=Math.sqrt(3)*u*i/1000;
 by('converted').innerHTML=(u>0&&i>0&&numeric(mva)&&mva>0)?pair('三相容量',f(mva,6)+' MVA')+pair('阻抗基准',f(u*u/mva,6)+' Ω')+pair('1.04 p.u. 对应线电压',f(1.04*u,5)+' kV'):'请填写正的电压和电流。'};


