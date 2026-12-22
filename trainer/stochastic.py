"""Post-decision residual fitted value iteration. A frozen joint FVI at the exact
SOC resolution plus a learned, observation-dependent separable slope correction.
All functions use ticks (1/5 percentage point) except slopes in CNY/percentage point.
"""
from __future__ import annotations
import gc,math,time
import numpy as np
import torch
from torch import nn
from adp33.core import T,DT,Fleet
from adp33.policy import Neural,choose,Infeasible
from physics import CFG,A,D,AX,MASK,acname,restore
from journal import unpack
TRAIN_STEPS=18
F=Fleet(CFG)
assert np.array_equal(F.down,[21]*3) and np.array_equal(F.up,[19]*3)
GRID=401
BASE_TICK=50
CENTER=250
KNOTS=np.arange(50,451,25,dtype=np.int32)
X=np.arange(50,451,dtype=np.int32)
H=(np.clip(X[:,None]-KNOTS[None,:-1],0,25)-np.clip(CENTER-KNOTS[None,:-1],0,25))/5.
assert H.shape==(401,16)
U=np.arange(-21,20,dtype=np.int32)
LEFT=np.array([0,1,2])
SCALE=.35 # a 5% price error at 700 CNY/MWh on one stored percentage point of 1 MWh
INPUTS=12
BASE=None
SD=None

def configure(base,sd):
    global BASE,SD
    BASE=base
    SD=np.array(sd,dtype=float)
    if SD.shape!=(3,) or np.any(SD<=0):raise ValueError("Invalid deviation scale")

def obs(day,base):
    cur=np.stack((day.load,day.pv,day.price),axis=1)
    ref=np.stack((base.load,base.pv,base.price),axis=1)
    return np.divide(cur-ref,ref*SD,out=np.zeros_like(cur),where=ref>1e-10)

def features(day):
    # Column t contains measurements available at t only and an ex-ante deterministic profile.
    t=np.arange(T-1)
    p=BASE.price
    return np.column_stack([obs(day,BASE)[t],np.sin(2*np.pi*t/T),np.cos(2*np.pi*t/T),
        2*BASE.load[t]-1,2*BASE.pv[t]-.8,(p[t]-700)/300,(p[t+1]-p[t])/35,
        (p[np.minimum(t+6,T-1)]-p[t])/120,(F.lower[1:T,0]-50)/200,(450-F.upper[1:T,0])/200]).astype(np.float32)

class Residual(nn.Module):
    """Shared 2 x 512 context MLP, local affine heads. Zero initialization reproduces fixed FVI."""
    def __init__(self):
        super().__init__()
        self.trunk=nn.Sequential(nn.Linear(INPUTS,512),nn.SiLU(),nn.Linear(512,512),nn.SiLU())
        self.output=nn.Linear(512,48)
        nn.init.zeros_(self.output.weight);nn.init.zeros_(self.output.bias)
        self.local=nn.Parameter(torch.zeros(T-1,4,48))
    def forward(self,x,slots=None):
        # x shape: time x days x 12. All 16 segment slopes are integrated from 50%.
        lin=self.local if slots is None else self.local.index_select(0,slots)
        z=torch.cat((torch.ones_like(x[...,:1]),x[...,:3]),-1)
        raw=self.output(self.trunk(x))+torch.bmm(z,lin)
        return (2.*torch.tanh((SCALE/2.)*raw)).reshape(*x.shape[:2],3,16)
    @torch.no_grad()
    def predict_days(self,days):
        a=np.stack([features(d) for d in days],axis=1)
        x=torch.as_tensor(a,device=self.local.device,dtype=self.local.dtype)
        y=self.eval()(x).cpu().numpy().astype(float)
        return np.transpose(y,(1,0,2,3))

def section(s):
    """Axis samples for W_{s-1}. The non-varying batteries are at the 50% reference."""
    axis=np.clip(KNOTS,F.lower[s,0],F.upper[s,0])
    q=np.full((49,3),CENTER,dtype=np.int32)
    index=np.zeros((3,17),dtype=np.int64)
    lines=np.zeros(len(q),dtype=np.int64)
    nxt=1
    for j in range(3):
        for k,a in enumerate(axis):
            if k==8:continue
            q[nxt,j]=a;index[j,k]=nxt;lines[nxt]=j;nxt+=1
    return q,index,lines,np.diff(axis).astype(np.float32)/5.

def base_points():
    """Union (with harmless duplicates) of all possible 0.2% successors of axis samples."""
    pts=np.empty((3,401,41,41,3),np.float32)
    for j in range(3):
        i,k=[u for u in range(3) if u!=j]
        pts[j,...,j]=X[:,None,None]
        pts[j,...,i]=CENTER+U[None,:,None]
        pts[j,...,k]=CENTER+U[None,None,:]
    return pts.reshape(-1,3)/5

@torch.no_grad()
def joint_grid(net,dev,log):
    """One batched forward per group of points for all 288 heads, ~2.17 GiB persistent."""
    t0=time.perf_counter()
    net=net.to(dev).eval()
    pts=torch.as_tensor(base_points(),device=dev)
    grid=torch.empty(T,len(pts),device=dev,dtype=torch.float32)
    for j in range(0,len(pts),8192):
        p=pts[j:j+8192]
        grid[:,j:j+len(p)]=(net(p)*net.scale).T
    if not torch.isfinite(grid[:,:100]).all().item():raise ArithmeticError('Nonfinite deterministic values')
    log('固定网络的三条 SOC 采样轴已展开，网格间距 0.2%%，耗时 %.1f s'%(time.perf_counter()-t0))
    return grid

class Bank:
    """Training scenarios only. Compressed per-step AC rehydrated in FP64, exact feasibility bits."""
    def __init__(self,days,store,dev,allowed):
        if list(days)!=list(allowed):raise ValueError('Training bank split mismatch')
        self.n=n=len(days);self.dev=dev
        self.first=next(iter(days.values()))
        cf=np.empty((T,n,MASK.sum()),np.float64);bt=np.empty((T,n,(A+7)//8),np.uint8)
        for i,d in enumerate(days.values()):
            tag=acname(d);v=unpack(store.get(tag))
            if 'ac_'+str(v['key'])[:20]!=tag or not float(v['err'])<1.e-10:raise ValueError(tag)
            cf[:,i]=v['coef'];bt[:,i]=v['bits']
        self.coef=torch.from_numpy(cf).to(dev);self.bits=torch.from_numpy(bt).to(dev)
        self.deg=torch.as_tensor(np.flatnonzero(MASK),device=dev)
        self.price=torch.as_tensor(np.stack([d.price for d in days.values()],1),device=dev)
        self.wear=torch.as_tensor(F.throughput*CFG['cost']['wear_per_internal_mwh_cny'],device=dev)
        self.x=torch.as_tensor(np.stack([features(d) for d in days.values()],1),device=dev)
        self.ax=torch.as_tensor(AX.T.copy(),device=dev)
        self.shift=torch.arange(8,device=dev,dtype=torch.uint8)
    def cost(self,s):
        g=torch.zeros(self.n,(D+1)**3,device=self.dev,dtype=torch.float64)
        g.index_copy_(1,self.deg,self.coef[s]);g=g.view(self.n,D+1,D+1,D+1)
        for j in (1,2,3):
            z=g.movedim(j,-1).contiguous()
            g=(z.view(-1,D+1)@self.ax).view(*z.shape[:-1],41).movedim(-1,j)
        v=g.reshape(self.n,A)*(self.price[s,:,None]*DT)+self.wear
        v=v-v[:,F.zero:F.zero+1]
        bad=((self.bits[s,:,:,None]>>self.shift)&1).reshape(self.n,-1)[:,:A]
        return v.float().masked_fill_(bad.bool(),float('inf')).view(-1,41,41,41)
    def check(self,b,i=0):
        worst=0.
        for s in (2,91,158,266,287):
            ref=b.row(s).astype(np.float32)
            cand=self.cost(s)[i].cpu().numpy().ravel()
            ok=np.isfinite(ref)
            if not np.array_equal(ok,np.isfinite(cand)):raise ArithmeticError('GPU flags inconsistent')
            worst=max(worst,float(np.max(abs(ref[ok]-cand[ok]))))
        if worst>5e-5:raise ArithmeticError('GPU current costs inconsistent')
        return worst

class Backup:
    def __init__(self,bank,net,dev,log,grid=None,tile=8):
        self.b=bank;self.net=net.eval().to(dev);self.dev=dev;self.log=log;self.tile=tile
        self.h=torch.as_tensor(H.T.copy(),dtype=torch.float32,device=dev)
        self.grid=joint_grid(net,dev,log) if grid is None else grid
        self.offset=torch.as_tensor(U.astype(np.int64),device=dev)
        self.last=None
        self.index=torch.as_tensor(section(1)[1].ravel(),device=dev)
    def geometry(self,s):
        key=tuple(int(x) for x in (F.lower[s,0],F.upper[s,0]))
        if self.last==key:return
        q,index,lines,widths=section(s)
        self.widths=torch.as_tensor(widths,device=self.dev)
        cur=torch.as_tensor(q.astype(np.int64),device=self.dev)
        self.ids=cur[:,:,None]+self.offset
        self.pos=(self.ids-BASE_TICK).clamp(0,400)
        # Lookup at (axis, varying SOC, two other increments). Their order is the natural axis order.
        base=torch.arange(41,device=self.dev)
        self.allix=torch.empty((49,41,41,41),dtype=torch.int64,device=self.dev)
        self.center=torch.as_tensor([((int(j)*401+int(x[j])-BASE_TICK)*41+21)*41+21 for x,j in zip(q,lines)],device=self.dev)
        for k in range(3):
            start,stop=((0,17),(17,33),(33,49))[k]
            abc=[base[None,:,None,None],base[None,None,:,None],base[None,None,None,:]]
            varying=self.pos[start:stop,k].reshape(-1,*[41 if j==k else 1 for j in range(3)])
            ot=[abc[j] for j in range(3) if j!=k]
            self.allix[start:stop]=((k*401+varying)*41+ot[0])*41+ot[1]
        self.last=key
    @torch.no_grad()
    def one(self,s,mod,debug=False):
        # s is the next time slot of the same day, 1..287. The input is measured at s-1.
        self.geometry(s)
        cost=self.b.cost(s)
        ref=self.grid[s].index_select(0,self.center)
        if s==T-1:
            base=torch.zeros_like(self.allix,dtype=torch.float32)
        else:
            base=self.grid[s+1].index_select(0,self.allix.reshape(-1)).reshape(self.allix.shape)
        good=((self.ids>=int(F.lower[s+1,0]))&(self.ids<=int(F.upper[s+1,0])))
        for j in range(3):
            base.masked_fill_(~good[:,j].view(49,*[41 if u==j else 1 for u in range(3)]),float('inf'))
        n=len(cost)
        if s<T-1:
            regs=(mod[s].reshape(-1,16)@self.h).view(n,3,401)
            corr=[regs[:,j].index_select(1,self.pos[:,j].reshape(-1)).reshape(n,49,41) for j in range(3)]
        y=torch.empty(n,49,dtype=torch.float32,device=self.dev)
        for j in range(0,n,self.tile):
            sl=slice(j,j+self.tile)
            score=cost[sl,None]+base[None]
            if s<T-1:
                score.add_(corr[0][sl,:,:,None,None])
                score.add_(corr[1][sl,:,None,:,None])
                score.add_(corr[2][sl,:,None,None,:])
            y[sl]=score.flatten(2).amin(2)
            del score
        d=(y-ref).index_select(1,self.index).view(n,3,17)
        labels=(d[:,:,1:]-d[:,:,:-1])/self.widths.clamp_min(.2)
        valid=(self.widths>0)[None,None,:] & torch.isfinite(labels)
        ret=labels.masked_fill(~valid,0.),valid
        if debug:return (*ret,y,ref)
        return ret

def safe_one(engine,s,mod,debug=False):
    while True:
        try:return engine.one(s,mod,debug=debug)
        except torch.cuda.OutOfMemoryError:
            if engine.tile<=1:raise
            engine.tile=max(1,engine.tile//2)
            engine.log('显存分块已缩小到',engine.tile)
        gc.collect();torch.cuda.empty_cache()

@torch.no_grad()
def check_backup(engine,store,model):
    """Compare training kernels with independent double-precision online scoring.
    Probe only the first training day, never a validation or test observation.
    """
    day=engine.b.first
    ac=restore(day,store.get(acname(day)))
    value=Neural(engine.net,ac.f)
    mod=model.eval()(engine.b.x)
    # A deterministic perturbation probes the nonzero correction path even at r=0.
    probe=torch.arange(48,device=mod.device,dtype=mod.dtype).view(1,1,3,16)
    mod=.1*torch.sin(probe)+mod
    worst=0.;count=0
    for s in (1,144,269,287):
        _,_,bellman,det=safe_one(engine,s,mod,debug=True)
        q,_,_,_=section(s)
        worst=max(worst,float(abs(value.raw(s,q)-det.cpu().numpy()).max()))
        for k in (0,2,15,23,42):
            row=ac.row(s)
            if s<T-1:
                for j in range(3):
                    corr=H@mod[s,0,j].cpu().numpy()
                    row+=corr[(q[k,j]+F.delta[:,j]-BASE_TICK).clip(0,400)]
            approx=float(bellman[0,k])
            try:action,v,_,_=choose(F,s,q[k],row,value)
            except Infeasible:
                if not np.isposinf(approx):raise ArithmeticError('Mismatch in training feasibility')
                continue
            expected=float(row[action]+v)
            if not np.isfinite(approx):raise ArithmeticError('Nonfinite training score')
            worst=max(worst,abs(approx-expected));count+=1
    if not count or not worst<.002:raise ArithmeticError('FP32 / FP64 Bellman self-check failed')
    engine.log(f'训练日抽查 {count} 个贝尔曼最小值，双精度对照最大差 {worst:.7f} 元')
    return worst,count

def tensor_weights(model):
    return {k:x.detach().cpu().clone() for k,x in model.state_dict().items()}

def fit(model,x,target,mask,seed,r,epochs=TRAIN_STEPS):
    """All transitions belonging to each of the 100 training days contribute. No test samples."""
    opt=torch.optim.AdamW(model.parameters(),lr=1.e-3,weight_decay=1.e-4)
    gen=torch.Generator().manual_seed(seed*100+r)
    W=mask.float()
    model.train()
    for epoch in range(epochs):
        lr=(0.0012 if r==1 else .0006)*(.1+.9*.5*(1.+math.cos(math.pi*epoch/epochs)))
        for pg in opt.param_groups:pg['lr']=lr
        for ix in torch.randperm(T-1,generator=gen).split(12):
            j=ix.to(x.device)
            u=x.index_select(0,j);weight=W.index_select(0,j);y=target.index_select(0,j)
            opt.zero_grad(set_to_none=True)
            out=model(u,j)
            loss=(((out-y).square()+0.015*out.square())*weight).sum()/(SCALE**2*weight.sum().clamp_min(1.))
            loss.backward();torch.nn.utils.clip_grad_norm_(model.parameters(),1.0)
            opt.step()
    if not all(torch.isfinite(a).all().item() for a in model.parameters()):raise ArithmeticError('Nonfinite fit')

def calc_errors(model,x,y,mask):
    with torch.no_grad():
        pred=model.eval()(x)
        return float((((pred-y).square()*mask).sum()/mask.sum()).sqrt())

def weight_digest(model):
    import hashlib
    h=hashlib.sha256()
    for k,p in model.state_dict().items():
        h.update(k.encode());h.update(p.detach().cpu().contiguous().numpy().tobytes())
    return h.hexdigest()
