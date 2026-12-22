"""Scenario preparation shared by the timing probe and the confirmed training run."""
from dataclasses import dataclass
from pathlib import Path
import ctypes
import math
import os
import platform
import sys
import time
import numpy as np
from adp33.core import Day,T
from physics import CFG,acname
from journal import sha, json_bytes

SCHEMA = 'GridBenchFit/1'
VERSION = '1.2.0'
SEEDS=(202612,202613,202614)
# Pan33 validation points followed by the original Pan100 selection interval.
CHECKS=(0,1,3,6,9,12)+tuple(range(13,101))

def require(ok,why):
    if not ok:raise ValueError(why)

def integer(x,lo,hi):
    return type(x) is int and lo<=x<=hi

def measurements(day):
    return np.stack([day.load,day.pv,day.price],axis=1)

def make_day(rows,label):
    a=np.asarray(rows,dtype=np.float64)
    require(a.shape==(288,3) and (a[:,0]<=100).all() and (a[:,2]<=1e7).all(),'输入曲线应为每日 288 行且在量程内。')
    return Day(*(np.ascontiguousarray(x) for x in a.T),str(label)).check(CFG)

def noise(a,seed,sd,tau):
    # Exactly the same independent PCG64 draws and AR(1) recursion as Pan33.
    eps=np.random.Generator(np.random.PCG64(seed)).standard_normal((T,3))
    rho=np.exp(-5/tau)
    innovation=np.sqrt(1-rho*rho)
    for t in range(1,T):
        eps[t]=rho*eps[t-1]+innovation*eps[t]
    out=a*np.maximum(1+sd*eps,0.)
    out[:,1]=np.minimum(out[:,1],.8)
    return out

def identity(days):
    buf=b''.join(measurements(d).astype('<f8').tobytes() for d in days.values())
    return sha(json_bytes(list(days))+buf)

class Experiment:
    def __init__(self,p):
        require(p.get('format')==SCHEMA,'实验格式与训练器不一致。')
        self.p=p
        rows=p['profiles']
        require(type(rows) is list and 1<=len(rows)<=100,'仅允许 1 至 100 天。')
        require(p['source'] in ('csv','typical') and p['device'] in ('auto','cuda','cpu'),'无效的来源或训练设备。')
        n,v,m=(p[k] for k in ('n_train','n_valid','n_test'))
        require(integer(n,1,100) and integer(v,0,100) and integer(m,1,100),'日期分配有误。')
        require(p['runs'] in (1,3) and type(p['runs']) is int and (v>0 or p['runs']==1),'无验证集时只允许固定种子。')
        self.seeds=SEEDS[:p['runs']]
        self.rounds=100
        self.epochs=960
        self.epochs_r=18
        self.checks=CHECKS if v else ()
        self.spec=p['split']
        require(self.spec in ('generated','holdout','replay'),'未知日期划分。')
        require(type(p['noise']) is bool and integer(p['seed'],0,4294967295),'请核对随机种子。')
        tau=np.asarray(p['tau'],dtype=float)
        sd=np.asarray(p['sd'],dtype=float)/100
        require(tau.shape==sd.shape==(3,) and np.all((tau>=1)&(tau<=1440)) and np.all((sd>=0)&(sd<=1)),'扰动设置有误。')
        original={}
        for r in rows:
            key=r['day']
            require(integer(key,1,99999999) and key>max(original,default=0),'日期须按升序排列。')
            original[key]=measurements(make_day(r['series'],key))
        data=list(original.values())
        ids=list(original)
        if self.spec=='holdout':
            require(n+v+m==len(data) and n>0 and m>0,'按日留出时，三组日期数量之和必须等于输入天数。')
            public=np.mean(data[:n],axis=0)
            subsets=[list(zip(ids[a:b],data[a:b])) for a,b in [(0,n),(n,n+v),(n+v,len(ids))]]
        elif self.spec=='generated':
            require(p['noise'] and np.any(sd>0) and v>0,'模拟分组需要有效扰动和独立验证日。')
            require(len(rows)==1 or len(rows)==m,'多模板模拟应保留原测试日编号。')
            public=np.mean(data,axis=0)
            subsets=[[(53001+i,data[i%len(data)]) for i in range(n)],
                     [(63001+i,data[i%len(data)]) for i in range(v)],
                     [((ids[i] if len(rows)==m else i+1),data[i%len(data)]) for i in range(m)]]
        else:
            require(not p['noise'] and n==m==len(rows) and not v,'同样本复算只能使用原始输入并固定种子。')
            public=np.mean(data,axis=0)
            subsets=[list(original.items()),[],list(original.items())]
        # Avoid tiny accumulation errors beyond physical bounds at the PV cap.
        public=np.clip(public,0.,[100.,.8,1.e7])
        self.base=make_day(public,'typical')
        self.groups=[]
        self.streams=[]
        seen=set()
        self.exposed=self.spec=='replay'
        # The seed namespaces for training, validation and testing never intersect.
        for group,items in enumerate(subsets):
            values={}
            used=[]
            for i,(key,a) in enumerate(items):
                seed=int(p['seed'])+group*10000+i
                if p['noise']:
                    a=noise(a,seed,sd,tau)
                    used.append(seed)
                values[key]=make_day(a,key)
                h=sha(measurements(values[key]).tobytes())
                if h in seen:self.exposed=True
                seen.add(h)
            self.groups.append(values)
            self.streams.append(used)
        self.train,self.valid,self.test=self.groups
        self.fingerprints=[identity(a) for a in self.groups]
        # Preserve the original feature scale for zero-variance components.
        self.scale=np.where((sd>0)&p['noise'],sd,[.05,.08,.05])
        require(np.all(self.scale>=1.e-9),'相对标准差过小。可直接填 0。')
        if self.spec=='generated' and any(np.array_equal(measurements(d),public) for d in self.test.values()):
            self.exposed=True
        self.unique=len({acname(d) for d in [self.base,*self.train.values(),*self.valid.values(),*self.test.values()]})

    def describe(self):
        return dict(counts=[len(x) for x in self.groups],groups=self.fingerprints,
                    scale=self.scale.tolist(),split=self.spec,seeds=list(self.seeds),
                    epochs=self.epochs,rounds=self.rounds,epochs_r=self.epochs_r,
                    checks=len(self.checks),exposed=bool(self.exposed),unique_ac=self.unique)

def free_ram():
    if sys.platform=='win32':
        class Memory(ctypes.Structure):
            _fields_=[('length',ctypes.c_ulong),('load',ctypes.c_ulong)]+[(name,ctypes.c_uint64) for name in
               ('total','available','page','pagefree','virtual','virtualfree','extended')]
        status=Memory()
        status.length=ctypes.sizeof(status)
        if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
            return status.available
    try:return os.sysconf('SC_AVPHYS_PAGES')*os.sysconf('SC_PAGE_SIZE')
    except (ValueError,AttributeError):return None

def device_for(requested):
    import torch
    from adp33.neural import choose_device
    cpu=os.environ.get('PROCESSOR_IDENTIFIER') or platform.processor() or 'CPU'
    if sys.platform=='win32':
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE,r'HARDWARE\DESCRIPTION\System\CentralProcessor\0') as k:
                cpu=winreg.QueryValueEx(k,'ProcessorNameString')[0].strip()
        except OSError:pass
    mem=free_ram()
    dev=choose_device(requested)
    gpu=dev.type=='cuda'
    threads=1 if gpu else min(8,max(1,(os.cpu_count() or 2)//2))
    torch.set_num_threads(threads)
    torch.use_deterministic_algorithms(True)
    torch.set_float32_matmul_precision('highest')
    torch.manual_seed(202612)
    name=torch.cuda.get_device_name(dev) if gpu else cpu
    free,total=torch.cuda.mem_get_info(dev) if gpu else (0,0)
    if gpu and free<5*2**30:
        raise RuntimeError('本次全动作计算需要约 5 GiB 可用显存。请释放显存后重新测速，或明确选择 CPU。')
    if mem and mem<(3 if gpu else 6)*2**30:
        raise RuntimeError('当前可用内存不足，请关闭其他大型程序后重新测速。')
    info=dict(device=str(dev),name=name,cpu=cpu,threads=threads,
              ram_gib=round(mem/2**30,2) if mem else None,
              vram_free_gib=round(free/2**30,2),vram_gib=round(total/2**30,2),
              python=platform.python_version(),torch=str(torch.__version__),numpy=str(np.__version__))
    info['id']=sha(json_bytes([info[k] for k in ['device','name','cpu','threads','python','torch','numpy','vram_gib']]))
    return dev,info

