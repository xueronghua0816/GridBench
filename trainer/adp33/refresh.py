"""Full-discrete fitted Bellman updates. No dense 64,481,201 x 288 value array on disk or GPU.

The PyTorch version tiles time heads. 
"""
from __future__ import annotations
import ctypes as ct
import time
from pathlib import Path
import numpy as np
import torch

from .core import T
from .teacher import masks


def queries(f,pairs):
    if pairs.ndim!=3 or pairs.shape[1:]!=(2,3) or pairs.dtype.kind not in 'iu':
        raise ValueError("Expected integer [N,2,3] tick pairs")
    q,inv=np.unique(np.vstack((f.target,pairs.reshape(-1,3))),axis=0,return_inverse=True)
    if np.any(q<f.lo) or np.any(q>f.hi):raise ValueError("Query outside fleet")
    return np.ascontiguousarray(q,np.int32),inv.ravel()


def final_slot(b,q):
    """The corridor at 24:00 is a singleton, so there is exactly one successor."""
    f=b.f
    live=((q>=f.lower[-2])&(q<=f.upper[-2])).all(1)
    out=np.zeros(len(q),np.float32)
    ix=np.ravel_multi_index((f.target-q[live]+f.down).T,tuple(map(len,f.axes)))
    out[live]=b.row(T-1)[ix]
    if not np.isfinite(out).all():raise ArithmeticError("Unreachable terminal state")
    return out


def normalized(b,pairs,inv,q,raw):
    raw[:,T-1]=final_slot(b,q)
    valid=masks(b.f,q)
    raw-=raw[inv[0]:inv[0]+1].copy()
    raw[~valid]=0.
    if not np.isfinite(raw).all():raise ArithmeticError("Nonfinite NN Bellman target")
    return raw[inv[1:]].reshape(len(pairs),2,T)


def torch_plan(net,f,device,heads=None,actions=None,points=None):
    """Set conservative working-set limits. Always compute FP32 model outputs."""
    size=f.hi-f.lo+1
    pad=size+f.down+f.up
    need=int(np.prod(pad))*4
    if device.type=='cuda':
        torch.cuda.empty_cache()
        free,total=torch.cuda.mem_get_info(device)
        usable=min(int(free*.72),free-1024**3)
        if usable<need+400*2**20:
            raise RuntimeError("Not enough available VRAM for one Bellman tile. Close other programs or free device memory.")
    else:usable=1450*2**20
    n_heads=max(1,min(T-1,(usable-400*2**20)//need)) if heads is None else int(heads)
    if n_heads*need>usable:raise ValueError("Explicit time tile exceeds working memory")
    n_actions=actions if actions is not None else min(2048,max(1,2**23//len(f.delta)))
    n_points=points if points is not None else max(1024,min(65536,2**23//(net.width+60)))
    if min(n_points,n_heads,n_actions)<1:raise ValueError("Invalid tile shape")
    return n_heads,n_actions,n_points


@torch.inference_mode()
def torch_raw(net,b,q,device,heads=None,actions=None,points=None,log=None):
    """One row per unique sample, one column per time, before baseline subtraction.
    Unfold is a view. Only a small chunk of current queries is materialized.
    """
    device=torch.device(device)
    net.eval()
    f=b.f
    nheads,qa,bs=torch_plan(net,f,device,heads,actions,points)
    shape=f.hi-f.lo+1
    pad=shape+f.down+f.up
    windows=f.down+f.up+1
    q0=torch.tensor(q-f.lo,dtype=torch.long,device=device)
    cost=torch.as_tensor(b.masked(),device=device,dtype=torch.float32)
    y=torch.zeros((T,len(q)),device=device)
    pos=np.flatnonzero
    active=masks(f,q)
    ref=net.features(net.target[None])
    pool=torch.empty((nheads,*map(int,pad)),dtype=torch.float32,device=device)
    yy,zz=map(int,shape[1:])
    count=int(np.prod(shape))
    offset=torch.tensor(f.lo,dtype=torch.float32,device=device)
    tic=time.perf_counter()
    if log:log(f"Bellman time tile={nheads} query batch={qa} point batch={bs}, {count} joint states")
    for first in range(0,T-1,nheads):
        stop=min(first+nheads,T-1)
        nm=stop-first
        buf=pool[:nm]
        buf.fill_(float("inf"))
        # Each requested head t+1 has exactly the same trunk and local coordinate transform.
        weight=net.head.weight[first+1:stop+1].T
        # Avoid scatter into a non-contiguous large tensor, including on deterministic CUDA.
        # Prebuild the y-z coordinates. The x component is constant across this section.
        rows=max(1,bs//zz)
        origin=tuple(map(int,f.down))
        sy,sz=origin[1:]
        yz=torch.empty((yy,zz,3),dtype=torch.float32,device=device)
        yz[:,:,1]=(torch.arange(yy,device=device)[:,None]+offset[1])/f.k
        yz[:,:,2]=(torch.arange(zz,device=device)[None,:]+offset[2])/f.k
        for x in range(int(shape[0])):
            yz[:,:,0].fill_((x+int(f.lo[0]))/f.k)
            for start in range(0,yy,rows):
                end=min(start+rows,yy)
                pct=yz[start:end].view(-1,3)
                h=net.features(pct)-ref
                z=(h@weight-((pct-net.target)*net.e).sum(1,keepdim=True)/40.)*net.scale
                region=buf[:,x+origin[0],sy+start:sy+end,sz:sz+zz]
                region.copy_(z.T.reshape(nm,end-start,zz))
        for it,t in enumerate(range(first,stop)):
            tile=buf[it]
            for j in range(3):
                l=int(f.lower[t+1,j]-f.lo[j]+f.down[j])
                r=int(f.upper[t+1,j]-f.lo[j]+f.down[j]+1)
                if f.lower[t+1,j]!=f.lo[j]:tile.narrow(j,0,l).fill_(float('inf'))
                if f.upper[t+1,j]!=f.hi[j]:tile.narrow(j,r,int(pad[j])-r).fill_(float('inf'))
            # [nx,ny,nz,A1,A2,A3] in the same product order as Fleet.delta
            view=tile
            for j,w in enumerate(windows):
                view=view.unfold(j,int(w),1)
            valid=torch.as_tensor(pos(active[:,t]),dtype=torch.long,device=device)
            ii=q0.index_select(0,valid)
            block=torch.empty(len(ii),dtype=torch.float32,device=device)
            for start in range(0,len(ii),qa):
                sl=slice(start,start+qa)
                x0,x1,x2=ii[sl].unbind(1)
                # Streaming minimum with a mean working set below 32 MiB by default.
                score=view[x0,x1,x2].reshape(len(x0),-1)
                score.add_(cost[t])
                block[sl]=score.amin(1)
            y[t].index_copy_(0,valid,block)
        if log and (first==0 or stop==T-1 or first//24!=stop//24):
            if device.type=="cuda":torch.cuda.synchronize(device)
            log(f"Bellman heads {stop}/{T-1} after {time.perf_counter()-tic:.1f}s")
    return y.T.contiguous().cpu().numpy()
