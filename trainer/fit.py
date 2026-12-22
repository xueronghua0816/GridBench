"""Pan33 initialization, Pan100 residual updates, validation-only selection and AC replay."""
import base64
import gc
import math
import re
import time
import numpy as np
import torch
from adp33.core import T
from adp33.neural import ValueNet
from adp33.learning import spec, rebuild, frozen, ORIG_REFRESH
from adp33.policy import Neural
from dispatch import episode, Adjusted
from experiment import measurements, VERSION
from journal import Store, SeedBook, dump_torch, load_torch, sha, json_bytes
from physics import CFG, ACWork, acname, compress, restore
import stochastic as st
import teacher_gpu
from planning import Progress, select

def release(dev):
    gc.collect()
    if dev.type=='cuda':torch.cuda.empty_cache()

def host_network(weights):
    model=ValueNet(CFG,512,2)
    model.load_state_dict(weights)
    return model.eval().requires_grad_(False)

def prepare_ac(ex,store,dev,progress):
    work=ACWork(store,dev,print)
    queue={}
    for group,days in [('典型日',[ex.base]),('训练日',ex.train.values()),
                       ('验证日',ex.valid.values()),('测试日',ex.test.values())]:
        for day in days:
            queue.setdefault(acname(day),(group,day))
    count=len(queue)
    progress('ac',0,f'准备 {count} 份全动作交流潮流表',True)
    for i,(key,(group,d)) in enumerate(queue.items()):
        def tick(t):
            progress('ac',(i+t/T)/count,f'{group} {d.label} · 潮流表 {i+1}/{count} · 时段 {t}/288')
        if not store.path(key).exists():
            try:
                b=work.build(d,tick)
                if i==0 and b.summary()['fallback_gaps']:
                    raise ValueError('典型日不能覆盖原训练所需的日末恢复动作，无法生成完整 ADP 标签。请核对输入量级。')
                store.put(key,compress(b))
                del b
            except Exception as e:
                raise RuntimeError(f'{group} {d.label} 的潮流准备失败。{e}') from e
        progress('ac',(i+1)/count,f'已完成 {i+1}/{count} 份潮流表',True)
    release(dev)

def train_base(seed,step,ex,pool,b,dev,store,progress):
    count=len(ex.seeds)
    key='base'+str(seed)
    if store.path(key).exists():
        return load_torch(store.get(key))
    h=spec(5,512,seed,2,'fvi',1024)
    book=SeedBook(store,seed)
    # The normal protocol always uses the six original refresh epochs.
    n=len([ep for ep in h['refresh'] if ep<=ex.epochs])
    def report(part,txt,force=False):
        progress('base',(step+part)/count,f'B · 种子 {seed} · {txt}',force)
    def refresh(ep,heads):
        i=h['refresh'].index(ep)
        report(.05*(ep-1)/ex.epochs+.95*(i+heads/287)/max(1,n),
               f'贝尔曼刷新 {i+1}/{n} · 时段 {heads}/287',True)
    def status(ep,loss):
        idx=sum(ep>=v for v in h['refresh'])
        frac=.05*ep/ex.epochs+.95*idx/max(1,n) if n else ep/ex.epochs
        report(frac,f'迭代 {ep}/{ex.epochs} · 损失 {loss:.6g}')
    report(0,'联合价值网络初始化',True)
    net,history,updates=rebuild(h,book,pool,device=str(dev),epochs=ex.epochs,
        resume=book.get('last') is not None,threads=torch.get_num_threads(),
        save_epochs=[ex.epochs],log=lambda *args:None,eval_fn=status,
        refresh_engine=teacher_gpu.Refresh(b,refresh))
    out=dict(weights=frozen(net),updates=updates,final=history[-1],history=history)
    store.put(key,dump_torch(out))
    report(1,f'完成 {ex.epochs} 个 epoch，刷新 {len(updates)} 次',True)
    return out

@torch.no_grad()
def make_labels(engine,model,callback):
    predictions=model.eval()(engine.b.x)
    y=torch.empty_like(predictions)
    ok=torch.empty_like(predictions,dtype=torch.bool)
    for s in range(1,T):
        v,m=st.safe_one(engine,s,predictions)
        y[s-1].copy_(v)
        ok[s-1].copy_(m)
        if s%36==0:callback(s)
    if not torch.isfinite(y).all().item() or not ok.any((1,2,3)).all().item():
        raise ArithmeticError('有时段缺少可用贝尔曼标签，请检查训练日的负荷和光伏。')
    return y,ok

def rkey(seed,r):return 'weights_'+str(seed)+'_'+str(r)

def train_residual(seed,step,ex,base,dev,store,progress):
    key='residual'+str(seed)
    old=load_torch(store.get(key)) if store.path(key).exists() else None
    hist=old['history'] if old else []
    if len(hist)==ex.rounds:return hist
    first=len(hist)+1
    def track(part,text,force=False):
        progress('residual',(step+part/ex.rounds)/len(ex.seeds),f'R · 种子 {seed} · {text}',force)
    track(first-1,'准备训练日和三轴后继网格',True)
    bank=st.Bank(ex.train,store,dev,list(ex.train))
    bank.check(restore(bank.first,store.get(acname(bank.first))))
    torch.manual_seed(seed)
    model=st.Residual().to(dev)
    if old:model.load_state_dict(old['weights'])
    prev=old['target'].to(dev) if old else None
    if not old and ex.valid:store.put(rkey(seed,0),dump_torch(st.tensor_weights(model)))
    engine=st.Backup(bank,host_network(base['weights']),dev,lambda *args:None)
    check,npoints=st.check_backup(engine,store,model)
    possible=sum(int((st.section(s)[3]>0).sum()) for s in range(1,T))*len(ex.train)*3
    for r in range(first,ex.rounds+1):
        now=time.monotonic()
        y,ok=make_labels(engine,model,lambda t:track(r-1+.85*t/287,f'第 {r}/{ex.rounds} 轮 · 目标更新 {t}/287'))
        mix=y if prev is None else .65*y+.35*prev
        mix=mix.masked_fill(~ok,0.)
        before=st.calc_errors(model,bank.x,y,ok)
        st.fit(model,bank.x,mix,ok,seed,r,ex.epochs_r)
        err=st.calc_errors(model,bank.x,mix,ok)
        raw=st.calc_errors(model,bank.x,y,ok)
        if not np.isfinite([err,raw,before]).all():raise ArithmeticError('残差拟合误差非有限')
        weights=st.tensor_weights(model)
        n=int(ok.sum())
        hist.append(dict(round=r,fit_rmse=err,raw_before=before,raw_after=raw,seconds=time.monotonic()-now,
                         labels=n,unavailable=possible-n,weight_id=st.weight_digest(model),
                         backup_check_max=check,checked=npoints))
        if r in ex.checks or r==ex.rounds:store.put(rkey(seed,r),dump_torch(weights))
        store.put(key,dump_torch(dict(weights=weights,target=mix.detach().cpu(),history=hist)))
        prev=mix
        track(r,f'第 {r}/{ex.rounds} 轮完成 · 拟合 RMSE {err:.5f} 元/百分点',True)
    return hist

def slopes(weights,days,dev):
    model=st.Residual()
    model.load_state_dict(weights)
    out=model.double().to(dev).predict_days(list(days.values()))
    if not np.isfinite(out).all():raise ArithmeticError('残差网络存在非有限预测')
    return out

def make_policy(base,dev,n):
    network=Neural(host_network(base['weights']),st.F)
    if n>=4:network.cache(dev)
    return network

def validation(seed,step,ex,dev,store,progress):
    if not ex.valid:
        return []
    key='val'+str(seed)
    records=store.obj(key) or []
    if len(records)<len(ex.valid):
        progress('validation',step/len(ex.seeds),f'种子 {seed} · 准备 {len(ex.checks)} 个验证检查点',True)
        base=load_torch(store.get('base'+str(seed)))
        policy=make_policy(base,dev,len(ex.valid)*len(ex.checks))
        corrections={r:slopes(load_torch(store.get(rkey(seed,r))),ex.valid,dev) for r in ex.checks}
        for i,(num,day) in enumerate(ex.valid.items()):
            if i<len(records):continue
            b=restore(day,store.get(acname(day)))
            row=[]
            partial=store.obj(key+'_'+str(i)) or []
            for j,r in enumerate(ex.checks):
                if j<len(partial):
                    row.append(partial[j])
                    continue
                val,_=episode(b,Adjusted(policy,corrections[r][i]))
                row.append(val['total_cny'])
                if (j+1)%8==0:store.obj(key+'_'+str(i),row)
                frac=(step+(i+(j+1)/len(ex.checks))/len(ex.valid))/len(ex.seeds)
                progress('validation',frac,f'种子 {seed} · 验证日 {i+1}/{len(ex.valid)} · R 第 {r} 轮')
            records.append(row)
            store.obj(key,records)
    result=[]
    for j,r in enumerate(ex.checks):
        costs=[row[j] for row in records if row[j] is not None]
        result.append(dict(seed=seed,round=r,valid_days=len(costs),
            mean=float(np.mean(costs)) if len(costs)==len(ex.valid) else None))
    return result

def numeric_weights(base,res):
    binary=b''.join(t.contiguous().numpy().astype('<f4',copy=False).tobytes()
                    for state in (base,res) for t in state.values())
    if len(binary)!=3114020 or not np.isfinite(np.frombuffer(binary,dtype='<f4')).all():
        raise ArithmeticError('B 与 R 的参数检查未通过。')
    return binary

def evaluate(ex,chosen,dev,store,progress):
    seed,round_id=chosen
    base=load_torch(store.get('base'+str(seed)))
    r=load_torch(store.get(rkey(seed,round_id)))
    binary=numeric_weights(base['weights'],r)
    out=store.obj('testing') or []
    if len(out)<len(ex.test):
        progress('test',0,'仅使用已锁定的模型执行测试日',True)
        controller=make_policy(base,dev,len(ex.test)*2)
        extra=slopes(r,ex.test,dev)
        for i,(day,d) in enumerate(ex.test.items()):
            if i<len(out):continue
            b=restore(d,store.get(acname(d)))
            result={}
            for name,policy in [('myopic',None),('b',controller),('br',Adjusted(controller,extra[i]))]:
                metrics,ids=episode(b,policy)
                n=metrics['steps']
                item=dict(day=day,ticks=b.f.delta[ids[:n]].ravel().tolist(),cost=metrics['total_cny'])
                if n<T:item['failure']=dict(t=n,detail='全动作搜索未找到满足电网和日末约束的动作')
                result[name]=item
            out.append(result)
            store.obj('testing',out)
            progress('test',(i+1)/len(ex.test),f'已复核测试日 {i+1}/{len(ex.test)} · 三台电池逐步执行',True)
    return {name:[x[name] for x in out] for name in ('myopic','b','br')},binary

def run(ex,job_id,quoted,dev,store,emit):
    progress=Progress(quoted,store,emit)
    st.configure(ex.base,ex.scale)
    prepare_ac(ex,store,dev,progress)
    progress('adp',0,'生成当前典型日的表格 ADP 监督标签',True)
    b=restore(ex.base,store.get(acname(ex.base)))
    pool=teacher_gpu.pool(b,dev,lambda n:progress('adp',n/288,f'反向生成状态标签 · {n}/288'),store)
    progress('adp',1,'典型日监督标签就绪',True)
    release(dev)
    histories=[]
    for step,seed in enumerate(ex.seeds):
        base=train_base(seed,step,ex,pool,b,dev,store,progress)
        release(dev)
        histories.append(dict(seed=seed,base_rmse=base['final']['validation_rmse_cny'],
            base_history=[{k:v[k] for k in ('epoch','validation_rmse_cny','loss')} for v in base['history']],
            refreshes=base['updates']))
    del b
    for step,seed in enumerate(ex.seeds):
        base=load_torch(store.get('base'+str(seed)))
        histories[step]['residual']=train_residual(seed,step,ex,base,dev,store,progress)
        release(dev)
    validation_rows=[]
    for step,seed in enumerate(ex.seeds):
        validation_rows.extend(validation(seed,step,ex,dev,store,progress))
        release(dev)
    chosen=select(ex,validation_rows)
    store.obj('selection',dict(seed=chosen[0],round=chosen[1],valid=validation_rows))
    output,binary=evaluate(ex,chosen,dev,store,progress)
    report=dict(format='GridBenchFitResult/1',version=VERSION,job_id=job_id,
           typical=measurements(ex.base).tolist(),days=[dict(day=k,series=measurements(d).tolist()) for k,d in ex.test.items()],
           references=output,weights=base64.b64encode(binary).decode('ascii'),model_id=sha(binary),
           training=dict(plan=ex.describe(),seed=chosen[0],round=chosen[1],validation=validation_rows,
                         histories=histories,label_id=pool[-1],probe=quoted,
                         seconds=progress.before+time.monotonic()-progress.start,stage_times=progress.stage_time))
    return report

