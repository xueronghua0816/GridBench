"""Machine-specific measurements. No user-day labels or weights are fitted or saved here."""
import math
import statistics
import time
import gc
import numpy as np
import torch
from adp33.core import T
from adp33.neural import ValueNet, loss_terms
from adp33.policy import Neural, choose
from adp33.refresh import torch_plan, queries
from adp33.teacher import axes, masks, mesh
from gpu_flow import GPUFlow
from physics import CFG,AX,D,MASK,A
from teacher_gpu import indices, expand
from stochastic import F,Residual,Bank,Backup
from dispatch import Adjusted
from planning import quote

class Clock:
    def __init__(self,dev):
        self.dev=dev
        self.gpu=dev.type=='cuda'
        self.spreads=[]

    def sync(self):
        if self.gpu:torch.cuda.synchronize(self.dev)

    def sample(self,fn,repeats=3):
        # Discard first-use CUDA and allocator setup. Always fence async kernels.
        fn()
        self.sync()
        values=[]
        for i in range(repeats):
            now=time.perf_counter()
            fn()
            self.sync()
            values.append(max(1e-7,time.perf_counter()-now))
        med=statistics.median(values)
        self.spreads.append((max(values)-min(values))/med)
        return med

def benchmark_flow(c):
    solver=GPUFlow(CFG,c.dev,chunk=A)
    obs=[(.65,0.),(.93,.55),(.90,0.)]
    rows=[]
    for a,b in obs:
        rows.append(c.sample(lambda:solver(a,b),3 if c.gpu else 2))
    return statistics.mean(rows)*T

@torch.inference_mode()
def benchmark_minima(c,net):
    # Measure the actual 41^3 window gather, stage cost addition and min operation.
    pts,_=queries(F,indices()[:8192])
    unique,_=queries(F,indices())
    all_heads=masks(F,pts)[:,:T-1].sum()
    adp_count=int(masks(F,unique).sum())+sum(math.prod(map(len,axes(F,t))) for t in range(T))
    work={}
    for dtype,block,key,amount in [(torch.float64,200,'adp_min',adp_count),
                                   (torch.float32,121,'base_min',int(all_heads))]:
        sample=unique if dtype==torch.float64 else pts
        # A sustained full-size sweep on CUDA captures bandwidth and synchronization costs.
        # Use a short contiguous slice on CPU. Both paths only consume synthetic values.
        if key=='adp_min':
            anchors=mesh(axes(F,1))
            def merge():
                return np.unique(np.vstack((anchors,unique)),axis=0,return_inverse=True)
            work['adp_setup']=c.sample(merge)*T
            sample=merge()[0]
        cap=len(sample) if c.gpu else min(len(sample),384)
        offset=(len(sample)-cap)//2
        indexes=torch.tensor(sample[offset:offset+cap]-F.lo,device=c.dev,dtype=torch.long)
        # A zero-filled constant array can be compressed by hardware. Use nonconstant data.
        volume=torch.rand((441,441,441),device=c.dev,dtype=dtype)
        view=volume
        for j in range(3):view=view.unfold(j,41,1)
        cost=torch.rand(A,device=c.dev,dtype=dtype)
        scratch=torch.empty(cap,device=c.dev,dtype=dtype)
        def reduce():
            for start in range(0,cap,block):
                x,y,z=indexes[start:start+block].unbind(1)
                values=view[x,y,z].reshape(len(x),-1)
                scratch[start:start+len(x)]=values.add_(cost).amin(1)
                del values
        work[key]=c.sample(reduce,2 if c.gpu and key=='adp_min' else 3)*amount/cap
        if key=='adp_min':
            ax=axes(F,1)
            v=torch.rand(tuple(map(len,ax)),device=c.dev,dtype=dtype)
            work['adp_interp']=c.sample(lambda:volume[21:422,21:422,21:422].copy_(expand(v,ax,c.dev)))*T
        del volume,view
    return work

@torch.inference_mode()
def benchmark_heads(c,net):
    heads=min(12,torch_plan(net,F,c.dev)[0])
    size=401*401
    origin=torch.rand(size,3,device=c.dev)*80+10
    ref=net.features(net.target[None])
    weights=net.head.weight[1:heads+1].T
    batch=401*(torch_plan(net,F,c.dev)[2]//401)
    out=torch.empty((heads,size),device=c.dev)
    def plane():
        for ix in range(0,size,batch):
            seg=origin[ix:ix+batch]
            z=((net.features(seg)-ref)@weights-((seg-net.target)*net.e).sum(1,keepdim=True)/40.)*net.scale
            out[:,ix:ix+len(seg)].copy_(z.T)
    per=c.sample(plane,5 if c.gpu else 3)
    secs=per*401*math.ceil((T-1)/heads)
    def joint():
        net(origin[:8192])
    return dict(tile_heads=heads,base_planes=secs,
                joint_grid=c.sample(joint,6)*math.ceil(3*401*41**2/8192))

def benchmark_models(c,n):
    # Disposable synthetic batches. No actual profiles, files, or experiment models.
    b=ValueNet(CFG,512,2).to(c.dev)
    r=Residual().to(c.dev)
    # Return temporary gradients only. No optimizer, parameter updates or experiment labels.
    def measure_gradients(loss,model):
        g=torch.autograd.grad(loss,tuple(model.parameters()))
        # Measure elementwise moment arithmetic on scratch tensors without updating any parameters.
        for x in g:
            torch.addcdiv(x, x, torch.sqrt(x.square()+1e-8), value=-.001)
    x=torch.rand(2048,3,device=c.dev)*80+10
    y=torch.rand(1024,2,T,device=c.dev)
    mask=torch.ones_like(y)
    inp=torch.rand(T-1,n,12,device=c.dev)
    target=torch.rand(T-1,n,3,16,device=c.dev)
    def b_step():
        v,d=loss_terms(b(x).reshape(-1,2,T),y,mask)
        measure_gradients(v+40000*d,b)
    def r_step():
        j=torch.arange(12,device=c.dev)
        out=r(inp.index_select(0,j),j)
        measure_gradients(((out-target.index_select(0,j)).square()+.015*out.square()).mean()/.35**2,r)
    def batch(fn,k):
        for _ in range(k):fn()
    return dict(base_epoch=c.sample(lambda:batch(b_step,8),4),
                res_epoch=c.sample(lambda:batch(r_step,24),4))

@torch.inference_mode()
def benchmark_r(c,n,net):
    # Same geometry, decompression and Bellman kernel as a production residual update.
    m=min(n,100 if c.gpu else 12)
    bank=object.__new__(Bank)
    dev=c.dev
    bank.n=m
    bank.dev=dev
    bank.coef=torch.rand(3,m,int(MASK.sum()),device=dev,dtype=torch.float64)
    bank.bits=torch.zeros(3,m,(A+7)//8,device=dev,dtype=torch.uint8)
    bank.price=torch.full((3,m),700.,device=dev,dtype=torch.float64)
    bank.ax=torch.as_tensor(AX.T.copy(),device=dev)
    bank.deg=torch.as_tensor(np.flatnonzero(MASK),device=dev)
    bank.shift=torch.arange(8,device=dev,dtype=torch.uint8)
    bank.wear=torch.as_tensor(F.throughput*40,device=dev)
    grid=torch.rand(3,3*401*41*41,device=dev)
    engine=Backup(bank,net,dev,lambda *a:None,grid=grid)
    model=torch.rand(3,m,3,16,device=dev)
    return c.sample(lambda:engine.one(1,model),4 if c.gpu else 3)*287*n/m

def benchmark_dispatch(c,net):
    # Synthetic untrained linear head has an exact cache. Time full-action online ranking on CPU.
    nn=Neural(net,F)
    axis=np.arange(10,91,dtype=float)-50
    vals=-(axis[:,None,None]+axis[None,:,None]+axis[None,None,:])*net.scale/40
    nn.corner_cache=np.broadcast_to(vals[...,None],(*vals.shape,T))
    controller=Adjusted(nn,np.zeros((T-1,3,16)))
    p=F.power.sum(axis=1)
    cost=p*600/12+.04*p**2+F.throughput*40
    def run():
        for t in range(12):choose(F,t,F.start,cost,controller)
    return c.sample(run)*T/12

def measure(ex,dev,info,progress):
    start=time.perf_counter()
    c=Clock(dev)
    n=len(ex.train)
    net=ValueNet(CFG,512,2).to(dev).eval()
    timed={}
    progress('交流潮流',1,6,'双精度潮流与 CPU 抽查')
    timed['ac_day']=benchmark_flow(c)
    progress('表格 ADP',2,6,'三线性插值和 68,921 个联合动作取最小值')
    timed.update(benchmark_minima(c,net))
    progress('固定日网络 B',3,6,'分块计算 288 个时段的价值输出')
    timed.update(benchmark_heads(c,net))
    progress('网络运算',4,6,'用临时张量计时前向和梯度计算，不更新权重')
    timed.update(benchmark_models(c,n))
    progress('随机残差 R',5,6,'测量当前训练规模的贝尔曼计算')
    timed['backup']=benchmark_r(c,n,net)
    progress('策略回放',6,6,'全动作评分、可行性和动作选择')
    timed['episode']=benchmark_dispatch(c,net)
    gc.collect()
    if c.gpu:torch.cuda.empty_cache()
    if not all(math.isfinite(float(v)) and float(v)>0 for v in timed.values()):
        raise ArithmeticError('部分实测无效，请关闭其他大型任务后重新测速。')
    return quote(ex,timed,info,time.perf_counter()-start,statistics.median(c.spreads))


