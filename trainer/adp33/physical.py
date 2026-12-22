"""Five-minute radial AC cache. Prices and battery life cost are applied after solving."""
from __future__ import annotations
import ctypes as ct
import os
from pathlib import Path
import time
import numpy as np
import io
from journal import read
from .core import ROOT,T,DT,Fleet,config,Day,load_json,file_sha
from .grid import Feeder,reasons,fingerprint

def settings(k):
    if k not in (1,5): raise ValueError("ticks per percentage point must be 1 or 5")
    return config(ROOT/("config/one.json" if k==1 else "config/experiment.json"))

class Radial:
    """Solve all powers for one observation. NumPy always available. Native plugin is opt-in."""
    def __init__(self,c,native=None):
        self.c=c
        self.f=Fleet(c)
        self.grid=g=Feeder(c)
        self.native=None
        if native is not None:
            if [v for u,v in g.ends]!=list(range(2,34)): raise ValueError("Needs topological order")
            nd=np.ctypeslib.ndpointer
            dbl=nd(dtype=np.float64,flags='C_CONTIGUOUS')
            integer=nd(dtype=np.int32,flags='C_CONTIGUOUS')
            bits=nd(dtype=np.uint8,flags='C_CONTIGUOUS')
            self.native=ct.CDLL(str(Path(native).resolve())).radial_row
            self.native.argtypes=[ct.c_int,integer,dbl,dbl,dbl,dbl,integer,dbl,dbl,dbl,ct.c_int,dbl,bits,dbl]
            self.native.restype=ct.c_int
            self.parent=np.array([u-2 for u,v in g.ends],np.int32)
            self.r,self.x=g.z.real.copy(),g.z.imag.copy()
            self.b=np.array(g.bat_idx,np.int32)
            self.limits=g.limit/g.amps
            p=c["grid"]
            self.params=np.array([p["slack_pu"],p["sweep_tol"],g.mva,p["min_pu"],p["max_pu"],
                                  p["min_import_mw"],p["max_import_mw"]],np.float64)
    def __call__(self,load,pv,power=None):
        m=self.grid
        if not np.isfinite([load,pv]).all() or load<0 or not 0<=pv<=self.c['pv']['capacity_mw']:
            raise ValueError("Invalid observed load or PV")
        p=self.f.power if power is None else np.ascontiguousarray(power,np.float64)
        if p.ndim!=2 or p.shape[1]!=3 or not np.isfinite(p).all() or not 0<len(p)<2**31:
            raise ValueError("Expected [actions,3] finite powers")
        n=len(p)
        a=np.empty(n,np.float64);b=np.empty(n,np.uint8)
        if self.native is not None:
            bas=m.base*(load/m.mva)
            bas[m.pv_idx]-=pv/m.mva
            err=np.zeros(1)
            it=self.native(n,self.parent,self.r,self.x,bas.real.copy(),bas.imag.copy(),self.b,p,self.limits,
                           self.params,int(m.g["max_iterations"]),a,b,err)
            if it<1:raise ArithmeticError(f"Native AC failure {it}")
            return a,b,it,float(err[0])
        err,it=0.,0
        for j in range(0,n,4096):
            ss=slice(j,j+4096)
            r=m.solve(m.injection(load,pv,p[ss]))
            if not r.converged.all():raise ArithmeticError("AC did not converge")
            a[ss]=r.mw
            b[ss]=reasons(m.g,r.vm.min(-1),r.vm.max(-1),(r.current_a/m.limit).max(-1),r.mw)
            err=max(err,float(r.residual.max()));it=max(it,r.iterations)
        return a,b,it,err


class AC:
    def __init__(self,c,day,pgrid,flag,info):
        self.c,self.day,self.f=c,day,Fleet(c)
        self.key=fingerprint(c,day)
        if info['key']!=self.key:raise ValueError('AC data do not match the configuration or day')
        self.pgrid=pgrid
        self.flag=flag
        self.info=info
        self.wear=self.c['cost']['wear_per_internal_mwh_cny']*self.f.throughput
        if (pgrid.shape!=(T,len(self.f.power)) or flag.shape!=pgrid.shape or
             not np.isfinite(pgrid).all() or flag.dtype!=np.uint8):
            raise ValueError('Corrupted AC data')
    def row(self,t,relative=True):
        g=self.pgrid[t]*(self.day.price[t]*DT)+self.wear
        if relative: g-=g[self.f.zero]
        g[self.flag[t]!=0]=np.inf
        return g
    def idle(self):
        return float(self.pgrid[:,self.f.zero]@self.day.price*DT)
    def masked(self):
        return np.stack([self.row(t) for t in range(T)])
    def summary(self):
        f=self.f
        gaps=0
        groups={}
        caps=np.c_[f.lower[1:]-f.lower[:-1],f.upper[:-1]-f.upper[1:]]
        for t,z in enumerate(caps):
            key=tuple(z)
            if key not in groups:
                groups[key]=np.flatnonzero(((f.delta>=-z[3:])&(f.delta<=z[:3])).all(1))
            gaps+=int((self.flag[t,groups[key]]!=0).sum())
        return dict(**self.info,actions=len(f.delta),count=int(self.flag.size),n_forbidden=int(np.count_nonzero(self.flag)),
            reasons=dict(zip(["under","over","current","reverse","over_import"],
                 [int(np.count_nonzero(self.flag&k)) for k in (1,2,4,8,16)])),
            fallback_gaps=gaps,idle_rejected=int((self.flag[:,f.zero]!=0).sum()),
            minimum_availability=int((self.flag==0).sum(1).min()),idle_bill=self.idle())
def _contract(v,A):
    for j in (1,2,3):
        v=np.moveaxis(np.ascontiguousarray(np.moveaxis(v,j,-1))@A.T,-1,j)
    return v


def _basis(f,degree):
    if f.k!=5 or len(f.delta)!=41**3: raise ValueError("Only fine evaluation table supported")
    p=f.power[:,0].reshape(41,41,41)[:,0,0]
    a=2*(p-p.min())/np.ptp(p)-1
    return np.polynomial.chebyshev.chebvander(a,degree),np.indices((degree+1,)*3).sum(0)<=degree
