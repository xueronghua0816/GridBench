"""Unrounded, full action AC tables, per-day integrity checks, locked scenario roles."""
from __future__ import annotations
import io,time,gc
import numpy as np
from adp33.core import T,DT,Day
from adp33.grid import fingerprint
from adp33.physical import AC,Radial,settings,_basis,_contract
from journal import npz,unpack


CFG=settings(5)

A=41**3
D=11
AX,MASK=_basis(Radial(CFG).f,D)
PINV=np.linalg.pinv(AX)
NA=MASK.sum()
def compress(b):
    g=b.pgrid.reshape(T,41,41,41)
    coef=np.empty((T,NA));err=0.
    for j in range(0,T,12):
        ss=slice(j,j+12)
        v=_contract(g[ss],PINV)
        coef[ss]=v[:,MASK]
        v[:,~MASK]=0.
        err=max(float(np.max(np.abs(_contract(v,AX)-g[ss]))),err)
    if not np.isfinite(coef).all() or not err<1.e-10:raise ArithmeticError('AC codec error')
    flags=np.packbits(b.flag!=0,axis=1,bitorder='little')
    meta=b.info
    return npz(coef=coef,bits=flags,err=err,key=b.key,res=meta['max_residual_mva'],
               steps=meta['max_sweeps'],idle_bad=(b.flag[:,b.f.zero]!=0).sum(),
               source=meta.get('source','reference'),ncheck=meta.get('ncheck',0),
               maxdiff=meta.get('maxdiff',0.))
def restore(day,data):
    z=unpack(data)
    if str(z['key'])!=fingerprint(CFG,day) or float(z['err'])>=1.e-10:raise ValueError('Bad AC cache')
    v=np.zeros((T,D+1,D+1,D+1))
    v[:,MASK]=z['coef']
    flag=np.unpackbits(z['bits'],axis=1,count=A,bitorder='little')
    g=np.empty((T,A))
    for j in range(0,T,12):
        sl=slice(j,j+12);g[sl]=_contract(v[sl],AX).reshape(-1,A)
    return AC(CFG,day,g,flag,dict(key=str(z['key']),max_sweeps=int(z['steps']),max_residual_mva=float(z['res'])))
def acname(day):return 'ac_'+fingerprint(CFG,day)[:20]

class ACWork:
    def __init__(self,store,device,log):
        self.store=store;self.device=device;self.log=log;self.engine=None
    def build(self,day,callback=None):
        if self.engine is None:
            from gpu_flow import GPUFlow
            self.engine=GPUFlow(CFG,self.device,chunk=68921)
        solver=self.engine
        solver.max_sample_mw_error=0.
        if not solver.accelerated:raise RuntimeError('CUDA 潮流不可用，请检查显存。'+solver.reason)
        grid=np.empty((T,A));flag=np.empty((T,A),np.uint8)
        err=0.;mxit=0;n0=solver.rows_checked
        for t,(l,p) in enumerate(zip(day.load,day.pv)):
            grid[t],flag[t],it,e=solver(l,p)
            if not solver.accelerated:raise RuntimeError('GPU AC check failed. '+solver.reason)
            err=max(err,e);mxit=max(mxit,it)
            if callback and (t+1)%24==0:callback(t+1)
        meta=dict(key=fingerprint(CFG,day),max_residual_mva=err,max_sweeps=mxit,
            source='torch_fp64_checked',ncheck=solver.rows_checked-n0,maxdiff=solver.max_sample_mw_error)
        if meta['ncheck']!=T or err>=1.e-8:raise ArithmeticError('Incomplete AC check')
        return AC(CFG,day,grid,flag,meta)
