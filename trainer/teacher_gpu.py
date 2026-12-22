"""Generate fresh ADP supervision on the user's typical day, at full action resolution."""
import time
from pathlib import Path
import numpy as np
import torch
from adp33.teacher import axes, masks, mesh, bracket, interp
from adp33.core import T
from adp33.refresh import normalized, queries, torch_plan, torch_raw
from journal import npz, unpack, read, sha

PAIR_HASH='4fe22cc7282259ff4b2c1a54caeb46eaf4397c4bca7d3f4f28cc9ac5e6887f04'

def indices():
    p=Path(__file__).resolve().parent/'data/pairs.npy'
    if sha(read(p))!=PAIR_HASH:raise ValueError('SOC 采样点校验失败')
    return np.load(p,allow_pickle=False).astype(np.int32)

@torch.inference_mode()
def expand(v,ax,dev):
    # Trilinear interpolation in FP64 with exact recovery corridor endpoints.
    for j in (2,1,0):
        u=ax[j]
        lo,hi,w=bracket(np.arange(u[0],u[-1]+1),u)
        left,right=[torch.as_tensor(x,dtype=torch.long,device=dev) for x in (lo,hi)]
        weight=torch.as_tensor(w,dtype=torch.float64,device=dev).reshape(
            *[-1 if k==j else 1 for k in range(3)])
        a=v.index_select(j,left)
        v=a+(v.index_select(j,right)-a)*weight
    return v

@torch.inference_mode()
def targets(b,pairs,dev,notify,store,block=200):
    """Rebuild the full 5 pp trilinear anchor table and sampled adjacent labels."""
    f=b.f
    unique,inv=queries(f,pairs)
    valid=masks(f,unique)
    pad=(f.hi-f.lo+1+f.down+f.up).astype(int)
    start=T-1
    vals=np.zeros((len(unique),T),np.float32)
    v=np.zeros((1,1,1),np.float64)
    ck=store.get("adp")
    if ck is not None:
        state=unpack(ck)
        start=int(state['next'])
        vals=state['vals']
        v=state['v']
    if start<0:return vals[inv[1:]].reshape(len(pairs),2,T)
    tile=torch.full(tuple(map(int,pad)),float('inf'),dtype=torch.float64,device=dev)
    view=tile
    for j in range(3):view=view.unfold(j,41,1)
    last=None
    for t in range(start,-1,-1):
        nx=axes(f,t+1)
        a=np.array([u[0] for u in nx])
        e=np.array([u[-1] for u in nx])
        if last is not None and (np.any(a>last[0]) or np.any(e<last[1])):
            tile.fill_(float('inf'))
        last=(a,e)
        offset=a-f.lo+f.down
        val=expand(torch.as_tensor(v,device=dev),nx,dev)
        tile[tuple(slice(int(k),int(k+n)) for k,n in zip(offset,val.shape))].copy_(val)
        del val
        ax=axes(f,t)
        pts=mesh(ax)
        live=valid[:,t]
        q,idx=np.unique(np.vstack((pts,unique[live])),axis=0,return_inverse=True)
        idx=idx.ravel()
        pos=torch.as_tensor(q-f.lo,device=dev,dtype=torch.long)
        cost=torch.as_tensor(b.row(t),device=dev,dtype=torch.float64)
        best=torch.empty(len(q),device=dev,dtype=torch.float64)
        for j in range(0,len(q),block):
            x,y,z=pos[j:j+block].unbind(1)
            vals_tile=view[x,y,z].reshape(len(x),-1)
            best[j:j+block]=vals_tile.add_(cost).amin(1)
            del vals_tile
        y=best.cpu().numpy()[idx]
        if not np.isfinite(y).all():
            raise ValueError(f'典型日 {t//12:02d}:{t%12*5:02d} 存在没有可行后继的电量状态，无法按原方案生成监督标签。请检查负荷和光伏。')
        if t in (0,36,144,276,287):
            for i in (0,len(pts)//2,len(y)-1):
                state=q[idx[i]]
                ok=f.feasible(t,state)&(b.flag[t]==0)
                exact=np.min(b.row(t)[ok]+interp(state+f.delta[ok],nx,v))
                if abs(float(exact)-y[i])>1e-8:raise ArithmeticError('表格 ADP 与独立枚举不一致')
        v=y[:len(pts)].reshape(tuple(map(len,ax)))
        center=y[int(np.flatnonzero((pts==f.target).all(1))[0])]
        vals[live,t]=y[len(pts):]-center
        if t%32==0:
            store.put('adp',npz(next=t-1,vals=vals,v=v))
        if t%4==0:notify(T-t)
    return vals[inv[1:]].reshape(len(pairs),2,T)

def pool(b,dev,notify,store):
    pairs,n=indices(),8192
    y=targets(b,pairs,dev,notify,store)
    mask=masks(b.f,pairs)
    if not np.isfinite(y).all() or y[~mask].any():
        raise ArithmeticError('标签含非有限值或越界样本')
    return pairs,y,mask,n,b.key,sha(y.tobytes()+pairs.tobytes())

class Refresh:
    def __init__(self,b,notify):
        self.b=b
        self.notify=notify

    def __call__(self,net,pairs,dev,epoch):
        q,inv=queries(self.b.f,pairs)
        heads=min(12,torch_plan(net,self.b.f,dev)[0])
        self.notify(epoch,0)
        def progress(msg):
            if msg.startswith('Bellman heads '):
                self.notify(epoch,int(msg.split()[2].split('/')[0]))
        while True:
            try:
                raw=torch_raw(net,self.b,q,dev,heads=heads,log=progress)
                return normalized(self.b,pairs,inv,q,raw)
            except torch.cuda.OutOfMemoryError:
                if heads<=1:raise
                heads=max(1,heads//2)
            torch.cuda.empty_cache()

