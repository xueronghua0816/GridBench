"""Timing extrapolation, checkpoint progress and validation-only selection. No training dependencies."""
import time

def quote(ex,t,device,elapsed,spread):
    """All stage rates come from this probe. Allow time for cold caches, transfers and IO."""
    ns=len(ex.seeds)
    stages={
        'ac':t['ac_day']*ex.unique*1.05,
        'adp':t['adp_setup']+t['adp_min']+t['adp_interp'],
        'base':ns*(t['base_epoch']*ex.epochs+6*(t['base_min']+t['base_planes'])),
        'residual':ns*(t['joint_grid']+ex.rounds*(t['backup']+ex.epochs_r*t['res_epoch'])),
        'validation':ns*len(ex.valid)*len(ex.checks)*t['episode'],
        'test':len(ex.test)*(2*t['episode']+.03*t['ac_day'])
    }
    total=sum(stages.values())
    uncertainty=min(.65,.25+spread*.55+(.12 if device['device']=='cpu' else 0))
    return dict(device=device,samples=t,stages=stages,probe_seconds=elapsed,variation=spread,
                seconds=total,lower=total*(1-uncertainty),upper=total*(1+uncertainty+.18),
                plan=ex.describe(),measured_at=int(time.time()))

class Progress:
    def __init__(self,quote,store,emit):
        self.store=store
        self.emit=emit
        self.quote=quote
        self.cost=dict(quote['stages'])
        self.start=time.monotonic()
        old=store.obj('progress') or {}
        self.before=old.get('elapsed',0.)
        self.stage_time=dict(old.get('stage_time',{}))
        self.fractions=dict(old.get('fractions',{}))
        self.current=None
        self.t=self.start
        self.last=0.

    def __call__(self,key,ratio,message,force=False):
        now=time.monotonic()
        if self.current:
            k=self.current
            self.stage_time[k]=self.stage_time.get(k,0.)+now-self.t
        self.current=key
        self.t=now
        self.fractions[key]=min(1.,max(self.fractions.get(key,0.),ratio))
        if not force and now-self.last<.32 and ratio<1:return
        self.last=now
        secs=self.before+now-self.start
        duration=0.
        for k,value in self.cost.items():
            f=self.fractions.get(k,0.)
            real=self.stage_time.get(k,0.)
            if f>.005 and real>8:
                # Increase the weight of actual speed as more of that stage completes.
                w=min(.92, f*6)
                value=(1-w)*value+w*real/f
            duration+=(1-f)*value
        share=sum(v*self.fractions.get(k,0.) for k,v in self.cost.items())/sum(self.cost.values())
        row=dict(stage=key,detail=message,elapsed=secs,remaining=duration,
                 percent=min(99.95,share*100),stage_time=self.stage_time,fractions=self.fractions)
        self.store.obj('progress',row)
        self.emit(row)

def select(ex,valid):
    if not ex.valid:return ex.seeds[0],ex.rounds
    eligible=[x for x in valid if x['mean'] is not None and x['round']>=min(12,ex.rounds)]
    if not eligible:raise ArithmeticError('没有覆盖所有验证日的可行模型。测试日未用于选择。请核对验证日输入和约束。')
    best=min(eligible,key=lambda x:(x['mean'],x['round'],x['seed']))
    return best['seed'],best['round']
