"""Deployment of the same policy that is used for validation and testing."""
import time
import numpy as np
from adp33.core import T,DT
from adp33.policy import Neural,Trace,choose,Infeasible
from stochastic import H,F,BASE_TICK,features,Residual,CFG


class Adjusted:
    """For each candidate, add the exact residual to stage cost before network screening.
    This leaves the original uniform interpolation bound applicable to the frozen component.
    """
    def __init__(self,base,slopes):
        self.base=base
        self.slopes=slopes
    def score(self,t,ax,cost):
        if t==T:return self.base.score(t,ax,cost)
        c=self.slopes[t-1]
        u=[H[ax[j]-BASE_TICK]@c[j] for j in range(3)]
        adjusted=cost+u[0][:,None,None]+u[1][None,:,None]+u[2][None,None,:]
        i,v,n=self.base.score(t,ax,adjusted)
        return i,float(v+adjusted.ravel()[i]-cost.ravel()[i]),n

def episode(b,policy=None,idle=False):
    f=b.f
    q=np.empty((T+1,3),np.int32);q[0]=f.start
    a=np.full(T,-1,np.int32);n=np.zeros(T,np.int32);nq=np.zeros(T,np.int32);v=np.zeros(T)
    start=time.perf_counter()
    safeidle=not b.flag[:,f.zero].any()
    for t in range(T):
        row=b.row(t)
        try:
            a[t],v[t],n[t],nq[t]=choose(f,t,q[t],row,policy,idle)
        except Infeasible:
            available=f.feasible(t,q[t]) & np.isfinite(row)
            if (idle and available[f.zero]) or (not idle and available.any()):
                raise ArithmeticError('Feasible candidate was missed')
            return dict(status='infeasible',failed_at=t,soc_at_failure=','.join(map(str,q[t]/f.k)),
                        steps=t,idle_ok=safeidle,total_cny=None,saving_cny=None),a
        q[t+1]=q[t]+f.delta[a[t]]
    tr=Trace('closed_loop',a,q,v,n,nq,time.perf_counter()-start)
    s=tr.inspect(b)[0];s.pop('method');s.pop('day')
    s.update(steps=T,idle_ok=safeidle)
    if not safeidle:s['saving_cny']=None
    return s,a

def model_pair(base,weights):
    from adp33.neural import ValueNet
    import torch
    net=ValueNet(CFG,512,2)
    net.load_state_dict(base);net.eval().requires_grad_(False)
    residual=Residual();residual.load_state_dict(weights);residual.double().eval().requires_grad_(False)
    return Neural(net,F),residual
