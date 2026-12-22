"""Exhaustive single-stage minimization with optional certified neural score screening.

All operational states and actions are ticks. Network inputs, schedules and measurements
are percentages. AC costs are added before pruning. No future observations enter choose().
"""
from __future__ import annotations

from pathlib import Path
from dataclasses import dataclass
import time
import numpy as np
import io
from journal import read

from .core import ROOT,T,DT,Fleet,time_of
from .grid import Feeder,reasons
from .physical import AC,Radial
from .teacher import axes,mesh,bracket,interp


def expand_on_axes(v,source,target):
    r=v
    for i in (2,1,0):
        a,b,w=bracket(target[i],source[i])
        w=w.reshape(tuple(-1 if j==i else 1 for j in range(3)))
        low=np.take(r,a,axis=i)
        r=low+(np.take(r,b,axis=i)-low)*w
    return r


def rect(lo,hi):
    return tuple(np.arange(x,y+1,dtype=np.int32) for x,y in zip(lo,hi))


def logistic(x):
    # Clipping only protects exp against overflow; extreme tails round to 0 or 1.
    return 1./(1.+np.exp(-np.clip(x,-700.,700.)))


def dsilu(z):
    sig=logistic(z)
    return sig*(1+z*(1-sig))


class Neural:
    """Evaluate trained FP32 weights in float64 for ranking small monetary differences."""
    def __init__(self,model,f,fast=True):
        s={k:p.detach().cpu().numpy().astype(np.float64) for k,p in model.state_dict().items()}
        self.k=f.k
        self.f=f
        self.scale=model.scale
        self.target=s['target']
        self.e=s['e']
        self.knots=s['knots'].ravel()
        self.W=s['head.weight']
        off=3+len(self.knots)*3
        self.Wsmooth=self.W[:,off:]
        self.blocks=[(s[f'trunk.{i*2}.weight'],s[f'trunk.{i*2}.bias']) for i in range(model.depth)]
        self.absW=[abs(u) for u,b in self.blocks]
        self.fast=fast
        self.corner_cache=None
        self.ref=self.features(self.target[None])
        if not np.array_equal(self.target*self.k,f.target):
            raise ValueError("Model/target mismatch")

    def features(self,pct):
        x=(pct-self.target)/40.
        h=x
        for a,b in self.blocks:
            h=h@a.T+b
            h*=logistic(h)
        hinges=np.maximum(0.,pct[:,:,None]-self.knots).reshape(len(pct),-1)/160.
        return np.concatenate((x,hinges,h),axis=1)

    def raw(self,t,ticks,batch=3072):
        if t==T:return np.zeros(len(ticks))
        r=np.empty(len(ticks))
        for start in range(0,len(ticks),batch):
            sl=slice(start,start+batch)
            x=ticks[sl]/self.k
            r[sl]=self.scale*((self.features(x)-self.ref)@self.W[t]-((x-self.target)@self.e)/40.)
        return r

    def curvature(self,t,lo,hi):
        """Uniform bounds for diagonal second derivatives of the smooth network in CNY/pp^2.
        The skip/hinge terms are separately affine inside each whole percentage point cell.
        For s(x)=x*sigmoid(x), abs(s'')<=1/2. Bound the change of s' on the entire box.
        """
        center=((hi+lo)/(2*self.k)-self.target)/40
        radius=(hi-lo)/(80*self.k)
        deriv=np.eye(3)
        unc=np.zeros((3,3))
        layers=[]
        for (A,b),absA in zip(self.blocks,self.absW):
            z=A@center+b
            d=dsilu(z)
            # Box enclosure for the Jacobian of each preactivation.
            J=A@deriv
            dev=absA@unc
            M=abs(J)+dev
            dd=.5*(M@radius)
            layers.append((d,dd,M))
            unc=(abs(d)[:,None]*dev+dd[:,None]*M)
            deriv=d[:,None]*J
            center=z*logistic(z)
        v=self.Wsmooth[t]
        dv=np.zeros_like(v)
        bound=np.zeros(3)
        for i in reversed(range(len(layers))):
            d,dd,M=layers[i]
            bound+=.5*((abs(v)+dv)@(M*M))
            if i>0:
                dv=self.absW[i].T@(dv*abs(d)+(abs(v)+dv)*dd)
                v=self.blocks[i][0].T@(v*d)
        return bound*(self.scale/1600.)

    def cache(self,device="cpu",chunk=4096):
        """Optional ~1.14 GiB whole-percent query cache, shared by many days for ONE model.
        It is an accelerator only. Exact 0.2% network values are used for all possible winners.
        """
        import torch
        f=self.f
        if np.any(f.lo%f.k) or np.any(f.hi%f.k):
            raise ValueError("Cache needs whole-percent physical end points")
        sizes=(f.hi-f.lo)//f.k+1
        count=int(np.prod(sizes))
        q=mesh(tuple(np.arange(a//f.k,b//f.k+1) for a,b in zip(f.lo,f.hi)))
        buf=np.empty((count,T),np.float64)
        if str(device).startswith('cuda'):
            # Only fixed training-day network parameters enter this computation.
            def store(x):return torch.as_tensor(x,dtype=torch.float64,device=device)
            target,knots,ref,e,W=map(store,(self.target,self.knots,self.ref,self.e,self.W))
            layers=[(store(a),store(b)) for a,b in self.blocks]
            for j in range(0,count,chunk):
                sl=slice(j,j+chunk)
                x=store(q[sl]); u=(x-target)/40.
                h=u
                for a,b in layers:
                    h=torch.nn.functional.silu(h@a.T+b)
                hinge=(x[:,:,None]-knots).clamp_min_(0).flatten(1)/160.
                z=torch.cat((u,hinge,h),dim=1)
                buf[sl]=(((z-ref)@W.T-(u@e)[:,None])*self.scale).cpu().numpy()
        else:
            for j in range(0,count,chunk):
                sl=slice(j,j+chunk)
                x=q[sl]
                buf[sl]=self.scale*((self.features(x)-self.ref)@self.W.T-(((x-self.target)@self.e)/40.)[:,None])
        self.corner_cache=buf.reshape(*sizes,T)
        return self

    def corners(self,t,ax):
        if self.corner_cache is None:
            return self.raw(t,mesh(ax)).reshape(tuple(map(len,ax)))
        idx=[(a-u)//self.k for a,u in zip(ax,self.f.lo)]
        return self.corner_cache[...,t][np.ix_(*idx)]

    def score(self,t,ax,cost):
        """Cost tensor spans all successor SOC in a box. +inf masks blocked actions."""
        flat=cost.ravel()
        valid=np.flatnonzero(np.isfinite(flat))
        if t==T or len(valid)==1:
            i=int(valid[0]);v=0. if t==T else float(self.raw(t,mesh(ax)[[i]])[0])
            return i,v,1
        if self.k==1 and self.corner_cache is not None:
            v=self.corners(t,ax).ravel()
            i=int((flat+v).argmin())
            return i,float(v[i]),len(valid)
        if not self.fast or self.k==1 or len(valid)<300:
            keep=valid
        else:
            # Build the smallest whole-% grid covering all candidate successors.
            lo=np.array([u[0]//self.k*self.k for u in ax])
            hi=np.array([(u[-1]+self.k-1)//self.k*self.k for u in ax])
            support=tuple(np.arange(l,h+1,self.k) for l,h in zip(lo,hi))
            approx=expand_on_axes(self.corners(t,support),support,ax)
            M=self.curvature(t,lo,hi)
            # Per-axis interpolation error <= M/2 * (q-a) * (b-q) in the enclosing cell.
            half=[.5*u*(x%self.k)*(self.k-x%self.k)/self.k**2 for u,x in zip(M,ax)]
            err=half[0][:,None,None]+half[1][None,:,None]+half[2][None,None,:]
            pred=cost+approx
            smallest=(pred+err).min()
            keep=np.flatnonzero((pred-err).ravel()<=smallest+1.e-7)
        if not len(keep):raise ArithmeticError("Empty bound set")
        ix=np.unravel_index(keep,cost.shape)
        q=np.stack([a[k] for a,k in zip(ax,ix)],axis=1)
        raw=self.raw(t,q)
        j=int((flat[keep]+raw).argmin())
        return int(keep[j]),float(raw[j]),len(keep)


class Infeasible(RuntimeError):
    pass


def choose(f,t,q,row,model=None,idle=False):
    """Only current SOC, this step's measured AC prices, and frozen parameters are inputs."""
    lo=np.maximum(f.lower[t+1],q-f.down)
    hi=np.minimum(f.upper[t+1],q+f.up)
    shape=tuple(map(len,f.axes))
    offset=lo-q+f.down
    idx=tuple(slice(int(i),int(i+r)) for i,r in zip(offset,hi-lo+1))
    g=row.reshape(shape)[idx]
    n=int(np.isfinite(g).sum())
    if n==0 or idle and (not np.isfinite(row[f.zero]) or np.any(q<lo) or np.any(q>hi)):
        raise Infeasible(f"No action at {time_of(t)}, SOC {q/f.k}")
    if idle:return f.zero,0.,n,1
    if model is None:
        i,v,nx=int(g.argmin()),0.,n
    else:
        i,v,nx=model.score(t+1,rect(lo,hi),g)
    if not np.isfinite(g.ravel()[i]+v):raise ArithmeticError("Forbidden score")
    a=int(np.ravel_multi_index(tuple(offset+np.array(np.unravel_index(i,g.shape))),shape))
    return a,v,n,nx


@dataclass
class Trace:
    method:str
    ids:np.ndarray
    q:np.ndarray
    future:np.ndarray
    feasible:np.ndarray
    screened:np.ndarray
    wall:float

    def inspect(self,b):
        f=b.f
        if not (self.ids.dtype.kind in 'iu' and self.ids.shape==(T,) and
                ((self.ids>=0)&(self.ids<len(f.delta))).all() and self.q.shape==(T+1,3)
                and self.q.dtype.kind in "iu" and (self.q[0]==f.start).all() and (self.q[-1]==f.target).all()
                and np.array_equal(np.diff(self.q,axis=0),f.delta[self.ids]) and (self.q>=f.lower).all()
                and (self.q<=f.upper).all() and not b.flag[np.arange(T),self.ids].any()):
            raise ArithmeticError("Trajectory, action, corridor, or terminal violation")
        p=f.power[self.ids]
        energy=np.abs(f.change(p)-np.diff(self.q,axis=0)*f.unit)
        if energy.max()>1e-12 or np.any(abs(p)>f.p_mw+1e-12):raise ArithmeticError("Energy or power violation")
        r=Feeder(b.c)
        d=b.day
        sol=r.solve(r.injection(d.load,d.pv,p))
        loading=sol.current_a/r.limit
        if not sol.converged.all(): raise ArithmeticError("Selected AC solve failed")
        err=float(abs(sol.mw-b.pgrid[np.arange(T),self.ids]).max())
        flags=reasons(r.g,sol.vm.min(1),sol.vm.max(1),loading.max(1),sol.mw)
        if err>1.e-9 or flags.any():
            raise ArithmeticError(f"Selected action AC verification failed ({err}, {flags.sum()})")
        bill=sol.mw*d.price*DT
        wear=b.wear[self.ids]
        cost=float(bill.sum()+wear.sum())
        s=dict(method=self.method,day=d.label,grid_pct=1/f.k,status='ok',total_cny=cost,
            bill_cny=float(bill.sum()),wear_cny=float(wear.sum()),saving_cny=b.idle()-cost,
            min_pu=float(sol.vm.min()),max_pu=float(sol.vm.max()),max_loading_pct=100*float(loading.max()),
            energy_mwh=float(sol.mw.sum()*DT),loss_mwh=float(sol.loss.sum()*DT),peak_mw=float(sol.mw.max()),
            throughput_mwh=float(f.throughput[self.ids].sum()),soc_min_pct=float(self.q.min()/f.k),
            soc_max_pct=float(self.q.max()/f.k),terminal_error_pct=float(abs(self.q[-1]-f.target).max()/f.k),
            grid_violations=int(np.count_nonzero(flags)),max_energy_residual=float(energy.max()),max_ac_mw_difference=err,
            feasible_choices=int(self.feasible.sum()),n_network_queries=int(self.screened.sum()),decision_s=float(self.wall))
        return s,sol,bill,wear,loading
