act.help=()=>modal('接入指南',`<div class="between wrap"><h3>GridBench　配电网调度实验室</h3>${tag('v'+DATA.version+' · Windows x64','ok')}</div>
 ${note('打开“对比设置”，选择单日或全部日期，再点“开始评测”。内置示例无需额外安装环境。')}
 <div class="vstack"><h3>1　选择场景</h3><p>标准样本含 100 天量测、六种方法的历史指令。进入“场景与数据”可导入自己的 CSV 或生成扰动。使用内置环境测速。看到估算后确认，程序才会从头训练 B 和 R。已完成的实验可从本机训练记录载入。</p></div>
 <div class="vstack"><h3>2　接入算法</h3>
 <p><b>完整控制器</b>　导出接入包，改写 policy.py 的 decide(obs)，每步返回三台电池的交流功率。正数充电，负数放电。</p>
 <p><b>价值函数</b>　改写 value_policy.py 的 future_cost(obs, candidates)。每个候选需要一个有限的后续费用估计，单位元。控制器另外加上本步费用。保留相同控制器可测试估值模块差异。</p>
 <p>点“运行 Python”，选择脚本和运行范围。程序自带 NumPy 与 PyTorch，依赖其他库时可选择自己的 python.exe。也可以在接入包目录运行命令并导入生成的 .gb.json。</p>
 <div class="command">${icon('Terminal')}<code id="helpCmd">python gb_run.py policy.py --days 1 --out trial.gb.json</code>${sq('Copy','复制单日命令','copy','helpCmd','sq small')}</div>
 <p><b>MATLAB 或其他语言</b>　改写 gb_decide.m 并运行 gb_plan(${ALL.length})，或导入 day,t,B18,B25,B33 五列 CSV。计划只复算费用，不推断生成时可见的信息。</p></div>
 <div class="vstack"><h3>3　复核与分享</h3><p>在评测结果中导出复核包。下次使用顶栏文件夹重算。文件包含所用数据和动作，自定义场景包含本次训练模型，用户脚本和自研权重需单独保存。退出前请先保存。</p></div>
 ${note('策略进程具有本机用户权限。使用自己信任的脚本，检查点与依赖也应来自可信来源。','alert','ShieldCheck')}
 <div class="wrap"><button class="link" data-act="license">版本与许可</button><button class="link" data-act="protocol">完整实验条件</button></div>`,
 btn('关闭','','close')+btn('导出接入包','Download','sdk','primary'));
act.protocol=()=>modal('实验协议 · '+C.schema,`<div class="between wrap"><h3>${custom?'自定义量测 · 本机离线训练':'标准算例 · 原项目历史轨迹'}</h3>${tag('已锁定','ok','LockKeyhole')}</div>
 ${conditionList()}
 <div class="vstack"><h3>控制器与输入</h3><p>${custom?'当前输入共 '+ALL.length+' 天。B 和 R 按本次场景重新训练，短视与神经网络策略按每台 41 个动作档位求解。线性估值模板仅使用最多 27 个候选。':'Pan100 标准样本采用历史动作。单网为固定典型日训练，双网另用 100 个随机训练日、20 个验证日。原数据曾用于复测。给定动作只在相应测试日有效。'}</p>
 <p>${custom?'种子 '+custom.training.seed+' · B 960 个 epoch · R 入选第 '+custom.training.round+' 轮。'+roleText(JSON.parse(custom.scene.request)):'固定 B 采用种子 202612 和第 960 轮参数，R 为第 100 轮。'} 各策略的训练预算需另行记录。</p>
 <p>Python 策略每日独立初始化。运行器不发送未来量测，但本机用户持有输入文件，运行记录无法证明独立盲测。</p></div>
 <div class="vstack"><h3>标识与版本</h3><div class="monobar">算例 SHA-256<br>${sid}<br><br>${custom?'模型':'历史档案'} SHA-256<br>${custom?custom.model_id:DATA.baseline_id}${st.cand.sha?'<br><br>策略主文件 SHA-256<br>'+esc(st.cand.sha):''}${st.cand.helper?'<br><br>候选控制器 SHA-256<br>'+esc(st.cand.helper):''}</div></div>`,
 btn('比较口径','FileText','methodNotes')+btn('关闭','','close','primary'));
act.methodNotes=()=>modal('计费与比较口径',`<div class="vstack"><h3>独立的电量轨迹</h3>
 <p>外部输入与电池初末电量相同。不同策略执行各自动作，后续 SOC 可以不同。每台电池 1 MWh，充放电效率均为 95%。</p>
 <p>每格为 0.2 个 SOC 百分点。充电为格数 × 0.024 ÷ 0.95 MW，放电为带负号的格数 × 0.024 × 0.95 MW。允许 0.00001 格以内的传输舍入误差，保留原始与执行动作。</p>
 <p>购电费等于购电功率乘以当时电价再除以 12，已包含网损。内部能量每变化一格计 0.08 元折损。按未舍入金额累加。</p></div>
 <div class="vstack"><h3>差额与可信范围</h3>
 <p>差额为主对照费用减去当前策略费用，正数表示节省。绝对差不超过 0.000001 元记为持平。按共同日期有放回配对抽样 10,000 次，取日均差的 2.5% 与 97.5% 分位，种子 893067。</p>
 <p>区间只反映固定模型在本批样本中的变化。独立日期不足或连续量测间有相关性时，仅作描述。单日不显示区间。失败或未完成时不给该方法完整均值与胜负推断。</p></div>
 ${note('全信息 OPS 预先知道全天量测，只供离线参照。给定计划、额外预测和测试日调参结果单列。','alert')}`,btn('关闭','','close','primary'));
act.license=()=>modal('版本与许可',`<h3>GridBench ${DATA.version} · x64</h3><p>本地计算使用固定 IEEE 33 节点算例与 Pan100 的历史记录或本机重新训练的模型。桌面组件为 WebView2 SDK ${DATA.webview} 与嵌入式 CPython ${DATA.runtime}，另含 NumPy ${DATA.portable.numpy}、PyTorch ${DATA.portable.torch} 及其依赖。软件使用本机 WebView2 运行时。计算库的许可文本见完整压缩包内的 THIRD-PARTY-NOTICES.txt 和显卡包的 NVIDIA-NOTICES.txt。</p>
 ${Object.entries(DATA.licenses).map(([key,value])=>`<details class="specDetails"><summary>${esc(key)}</summary><pre class="lic">${esc(value)}</pre></details>`).join('')}`,btn('关闭','','close'));

