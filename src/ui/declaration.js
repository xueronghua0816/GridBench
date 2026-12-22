const visibilityChoices={current:'当前量测与公开典型日',forecast:'使用了额外预测或外部数据',future:'使用了未来实际量测',unknown:'尚未声明'};
const exposureChoices={demo:'公开演示样本',unseen:'声明未用这批测试日训练或调参',tuned:'曾用测试日调参或参与训练',unknown:'训练与调参情况未声明'};
function defaultDisclosure(c){
 return {visibility:c.type==='plan'?'unknown':c.example?'current':'unknown',exposure:c.example?'demo':'unknown',budget:c.example?(c.type==='step'?(c.interface==='value'?'典型电价线性估值，无训练':'分时规则，无训练'):'给定动作序列'):'',version:c.example?'内置示例 '+DATA.version:''};
}
st.disclosure=defaultDisclosure(st.cand);
function eligibility(){
 if(st.cand.type==='plan')return {kind:'plan',label:'计划回放',ok:false,detail:'按原始计划计算费用。动作文件不能证明生成时使用的信息，只展示计划差值。'};
 if(custom?.training.plan.exposed)return {kind:'overlap',label:'同样本诊断',ok:false,detail:'训练、验证或测试样本存在重合。只复核可行性和费用差，关闭胜负与推断区间。'};
 const d=st.disclosure;
 if(d.visibility!=='current')return {kind:'information',label:'信息条件待区分',ok:false,detail:d.visibility==='unknown'?'请补充算法信息声明。未声明时允许检查费用，不把差额作为同信息条件下的在线成绩。':'外部策略使用的信息与基线不同，仅展示诊断性费用差，不统计同条件胜负。'};
 if(['unknown','tuned'].includes(d.exposure))return {kind:'explore',label:'探索性复测',ok:false,detail:'未确认训练与测试相互独立，或测试集参与过选模。保留成本与可行性复核，关闭胜负统计与推断区间。'};
 return {kind:'local',label:d.exposure==='demo'?(custom?'内置示例':'公开样本演示'):'本机声明匹配',ok:true,detail:'平台逐日复核指令与账单。在线信息范围由研究者声明，本机运行无法证明外部信息隔离。'};
}
function declarePanel(){
 const v=st.disclosure,g=eligibility();
 if(st.cand.type==='plan')return note(g.detail,'alert');
 return `<section class="card padded vstack">
 <div class="between wrap"><h2>信息与训练声明</h2>${tag(g.label,g.ok?'ok':'warn',g.ok?'CircleCheck':'Info')}</div>
 <label class="fieldLabel">策略做决策时还用了什么数据？${select('visibility',Object.entries(visibilityChoices),v.visibility,'决策可见信息')}</label>
 <label class="fieldLabel">测试数据的使用情况${select('exposure',Object.entries(exposureChoices).filter(([k])=>k!=='demo'||st.cand.example||v.exposure==='demo'),v.exposure,'测试数据使用情况')}</label>
 <details class="specDetails" ${v.version&&!st.cand.example?'open':''}><summary>算法版本和训练预算（选填）</summary>
 <div class="vstack" style="padding-top:10px"><label class="fieldLabel">算法版本<input type="text" value="${esc(v.version)}" maxlength="90" data-input="ver" placeholder="版本号或提交编号"></label>
 <label class="fieldLabel">训练及调参预算<input type="text" value="${esc(v.budget)}" maxlength="140" data-input="budget" placeholder="样本数、训练轮次、硬件与耗时"></label></div></details>
 ${note(g.detail,g.ok?'note':'alert','Info')}</section>`;
}
changes.visibility=v=>{st.disclosure.visibility=v;invalidate();render()};
changes.exposure=v=>{st.disclosure.exposure=v;invalidate();render()};
inputs.budget=v=>{st.disclosure.budget=v;invalidate()};
inputs.ver=v=>{st.disclosure.version=v;invalidate()};
act.badPlan=()=>{
 const day=73064,actions=Array.from({length:288},(_,t)=>archived('br',day,t));
 actions[58][0]=tickMW(13);
 st.tab='csv';st.sign=1;st.unit='MW';st.last=null;
 setCandidate({name:'欠压演示 · 18 号节点',type:'plan',scope:1,first:day,sha:'',fault:true,example:true,source:'双网计划中修改一格',days:new Map([[day,{day,actions}]])});
};
act.faultFile=()=>saveCsv('GB33-voltage-check.csv',[['day','t',...ORDER],...st.cand.days.get(73064).actions.map((a,t)=>[73064,t,...a])]);
act.disclosureNote=()=>modal('本轮比较资格',`<div class="vstack">
 ${pair('接入记录',esc(st.cand.source))}${pair('决策可见信息',esc(visibilityChoices[st.disclosure.visibility]))}${pair('测试集使用',esc(exposureChoices[st.disclosure.exposure]))}
 ${pair('版本',esc(st.disclosure.version||'未记录'))}${pair('训练预算',esc(st.disclosure.budget||'未记录'))}
 </div>${note(eligibility().detail,eligibility().ok?'note':'alert')}
 <p>本轮检查运行约束及观测范围。基线训练模板和自研算法不一定具有相同训练预算，不能单凭费用差归因于网络结构。</p>`,
 btn('返回设置','SlidersHorizontal','go','','setup')+btn('关闭','','close','primary'));

