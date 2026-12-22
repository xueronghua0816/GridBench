"""Training with disjoint same-day SOC holdout, paired checkpoints and recoverable optimizer state."""
from __future__ import annotations

import os,sys,time,platform,math
from pathlib import Path
import numpy as np
import io
from journal import dump_torch, load_torch
import torch
from .core import ROOT,T,digest,load_json,file_sha,Fleet
from .physical import settings
from .teacher import masks
from .neural import ValueNet,loss_terms,choose_device

ORIG_REFRESH=[81,121,161,191,216,231]

def config_study():
    return load_json(Path(__file__).resolve().parents[1]/'config/study.json')


def spec(k,width,seed,depth=2,profile="fit",batch=1024):
    s=config_study()
    if profile not in ("fit","fvi"):raise ValueError("Profile must be fit or fvi")
    if k not in (1,5) or not 8<=width<=4096 or not 1<=depth<=8 or not 1<=batch<=8192:
        raise ValueError("Check grid, width, depth or batch size")
    return dict(k=k,width=width,seed=seed,depth=depth,profile=profile,batch=batch,
         lr0=s['learning_rate'],lr_decay=s['lr_decay'],decay_epochs=s['decay_epochs'],
         clip=s['gradient_clip'],weight_decay=s['weight_decay'],slope_weight=s['slope_weight'],
         refresh=ORIG_REFRESH if profile=="fvi" else [],blend=.5)

def label(h):
    return f"{h['profile']}_k{h['k']}_w{h['width']}_d{h['depth']}_s{h['seed']}_b{h['batch']}"

def frozen(net):
    return {k:x.detach().cpu().clone() for k,x in net.state_dict().items()}


def rebuild(h,book,pool,device="cuda",epochs=960,resume=False,threads=1,save_epochs=None,
          evaluate_every=5,checkpoint=20,log=print,refresh_engine=None,eval_fn=None):
    if min(epochs,checkpoint,threads,evaluate_every)<1 or not 0<=h['seed']<2**63:
        raise ValueError("Invalid training parameters")
    schedule=set(save_epochs if save_epochs is not None else config_study()['save_epochs'])
    schedule.add(epochs)
    k=h["k"]
    cfg=settings(k)
    os.environ.setdefault("CUBLAS_WORKSPACE_CONFIG",":4096:8")
    torch.set_num_threads(threads)
    torch.manual_seed(h["seed"])
    torch.use_deterministic_algorithms(True)
    torch.set_float32_matmul_precision("highest")
    dev=choose_device(device)
    gpu=dev.type=="cuda"
    if gpu:
        torch.cuda.reset_peak_memory_stats(dev)
    pairs,y0,mask,n,fp,sha=pool
    run_id=digest(dict(schema=2,spec=h,pool=sha,table=fp))
    net=ValueNet(cfg,h['width'],h['depth']).to(dev)
    opt=torch.optim.AdamW(net.parameters(),lr=h['lr0'],weight_decay=h['weight_decay'])
    # Store SOC in physical percentage units at the neural network boundary.
    x=torch.as_tensor(pairs.astype(np.float32)/k,device=dev)
    m=torch.as_tensor(mask,dtype=torch.float32,device=dev)
    y=torch.as_tensor(y0/net.scale,dtype=torch.float32,device=dev)
    start=0
    history=[]
    events=[]
    snaps=[]
    timers=dict(training_s=0.,cpu_process_s=0.,refresh_s=0.,validation_s=0.,fixed_evaluation_s=0.)
    best=None
    if resume:
        state=load_torch(book.get("last"))
        if state['run_id']!=run_id:raise ValueError("Data or training parameters differ from the checkpoint")
        start=state['epoch']
        if start>epochs:raise ValueError("Target epoch smaller than restored epoch")
        net.load_state_dict(state['model'])
        opt.load_state_dict(state['optimizer'])
        if state['targets'] is not None:
            y[:n]=state['targets'].to(dev)
        history,events,snaps=state['history'],state['events'],state['snapshots']
        timers=state['timers']
        best=state["best"]

        del state
    def sync():
        if gpu:torch.cuda.synchronize(dev)
    log(f"{label(h)}  {dev}  {sum(p.numel() for p in net.parameters())} parameters  {start}->{epochs} epochs")

    def keep(name,obj):book.put(name,dump_torch(obj))
    def item(ep):
        return dict(epoch=ep,spec=h,table=fp,run_id=run_id,model=frozen(net))

    def store(ep):
        keep('last',dict(**item(ep),optimizer=opt.state_dict(),history=history,events=events,timers=timers,
               snapshots=snaps,targets=y[:n].detach().cpu().clone() if events else None,best=best))


    def predict(ix):
        return net(x[ix].reshape(-1,3)).view(-1,2,T)

    @torch.no_grad()
    def assess(ep,lr,loss):
        nonlocal best
        sync(); begin=time.perf_counter()
        net.eval()
        e,d=loss_terms(predict(slice(n,None)),y[n:],m[n:])
        sync();timers["validation_s"]+=time.perf_counter()-begin
        stats=dict(epoch=ep,lr=lr,loss=loss,validation_rmse_cny=net.scale*float(e.sqrt()),
          marginal_rmse_cny_per_pct=k*net.scale*float(d.sqrt()),refreshes=len(events),
          fixed_cny=None,terminal_error_pct=None,grid_violations=None,changed_steps=None)
        stats.update(**timers,peak_cuda_mib=torch.cuda.max_memory_allocated(dev)/2**20 if gpu else None,
                     peak_reserved_mib=torch.cuda.max_memory_reserved(dev)/2**20 if gpu else None)
        history.append(stats)
        if ep in schedule or ep==0:
            keep(f"e{ep}",item(ep))
            if ep not in snaps:snaps.append(ep)

        if ep in schedule or ep%40==0:
            cost="" if stats['fixed_cny'] is None else f" cost={stats['fixed_cny']:.4f}"
            log(f"{label(h)} ep={ep} train={timers['training_s']:.2f}s process={timers['cpu_process_s']:.2f}s "
              f"rmse={stats['validation_rmse_cny']:.5g} slope={stats['marginal_rmse_cny_per_pct']:.5g}{cost}")

    if not resume:
        assess(0,0.,None)
        store(0)
    for ep in range(start+1,epochs+1):
        if ep in h['refresh']:
            if refresh_engine is None:raise ValueError("A Bellman refresh engine is required for iterative training.")
            # Keep a checkpoint immediately before and immediately after a costly full-action pass.
            store(ep-1)
            sync();begin=time.perf_counter()
            upd=refresh_engine(net,pairs[:n],dev,ep)
            upd=torch.as_tensor(upd/net.scale,dtype=torch.float32,device=dev)
            if upd.shape!=y[:n].shape or not torch.isfinite(upd).all():raise ArithmeticError("bad Bellman refresh")
            prior=(upd-y[:n])*m[:n]
            err=float((prior.square().sum()/m[:n].sum()).sqrt()*net.scale)
            probe=dict(t=144,q_pct=(pairs[1,0]/k).tolist(),
                       previous_target_cny=float(y[1,0,144]*net.scale),bellman_cny=float(upd[1,0,144]*net.scale))
            y[:n].lerp_(upd,h['blend'])
            del upd,prior
            sync()
            sec=time.perf_counter()-begin
            timers["refresh_s"]+=sec
            events.append(dict(before_epoch=ep,seconds=sec,weight=h['blend'],target_change_rmse_cny=err,**probe))
            log(f"refresh {ep}: {err:.6f} CNY, {sec:.2f}s")
        sync()
        start_time=time.perf_counter()
        cpu=time.process_time()
        lr=h['lr0']*h['lr_decay']**sum(ep>=z for z in h['decay_epochs'])
        for pg in opt.param_groups:pg['lr']=lr
        net.train()
        gen=torch.Generator(device='cpu').manual_seed(h['seed']+ep)
        order=torch.randperm(n,generator=gen).to(dev)
        total=torch.zeros((),device=dev)
        for bi,idx in enumerate(order.split(h["batch"])):
            opt.zero_grad(set_to_none=True)
            v,d=loss_terms(predict(idx),y[idx],m[idx])
            # A one-tick step is 1/(40*k) on the normalized axis.
            loss=v+h['slope_weight']*(40*k)**2*d
            loss.backward()
            grad=torch.nn.utils.clip_grad_norm_(net.parameters(),h['clip'])
            opt.step()
            total+=loss.detach()*len(idx)
        loss=float(total/n)
        sync()
        timers['training_s']+=time.perf_counter()-start_time
        timers['cpu_process_s']+=time.process_time()-cpu
        if not math.isfinite(loss):raise ArithmeticError("Nonfinite loss")
        if ep%evaluate_every==0 or ep in schedule:
            assess(ep,lr,loss)
        if ep%40==0 or ep in h["refresh"] or ep==epochs:store(ep)
        if eval_fn and (ep%10==0 or ep in h["refresh"] or ep==epochs):eval_fn(ep,loss)
    return net,history,events
