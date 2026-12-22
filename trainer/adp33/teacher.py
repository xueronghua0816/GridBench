"""Training-set preparation at full physical action resolution.

For each time, keep a 5 percentage point trilinear interpolant of continuation
cost with the exact recovery limits added as knots. The backup still minimizes
over all feasible 0.2% actions. Only two time slices are needed.
"""
from __future__ import annotations
import ctypes as ct
import os,time
from pathlib import Path
import numpy as np
from .core import ROOT,T
from .physical import AC


def masks(f,pairs):
    q=pairs[...,None,:]
    return ((q>=f.lower[:-1])&(q<=f.upper[:-1])).all(-1)


def axes(f,t):
    lo,hi=f.bounds(t)
    return tuple(np.unique(np.r_[a,np.arange(m-100*f.k,m+101*f.k,5*f.k).clip(a,b),b]).astype(np.int32)
                 for a,b,m in zip(lo,hi,f.target))


def mesh(ax):
    return np.stack(np.meshgrid(*ax,indexing="ij"),-1).reshape(-1,3)


def bracket(x,axis):
    a=np.maximum(np.searchsorted(axis,x,side="right")-1,0)
    b=np.minimum(len(axis)-1,a+1)
    w=(x-axis[a])/np.maximum(1,axis[b]-axis[a])
    return a.astype(np.int32),b.astype(np.int32),w.astype(np.float64)


def interp(q,ax,v):
    brackets=[bracket(q[:,j],x) for j,x in enumerate(ax)]
    total=0.
    for k in range(8):
        z=[(k>>j)&1 for j in range(3)]
        index=tuple(qq[i] for i,qq in zip(z,brackets))
        w=np.prod([p[2] if i else 1-p[2] for i,p in zip(z,brackets)],axis=0)
        total+=v[index]*w
    return total
