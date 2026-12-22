"""Optional FP64 accelerator for the IEEE33 radial solver. No training code.
The NumPy implementation remains the reference on every row. A failed check
or lack of CUDA stops this job without silently starting a long CPU run.
"""
import math
import numpy as np
from adp33.physical import Radial
from adp33.grid import reasons

class GPUFlow:
    def __init__(self, cfg, device="cuda", chunk=81920):
        self.ref = Radial(cfg)
        self.f = self.ref.f
        self.grid = self.ref.grid
        self.c = cfg
        self.chunk = int(chunk)
        if self.chunk < 1:
            raise ValueError("Invalid block size")
        self.device = device
        self.accelerated = False
        self.rows_checked = 0
        self.max_sample_mw_error = 0.0
        self.reason = ""
        try:
            import torch
            self.torch = torch
            if str(device).startswith("cuda") and not torch.cuda.is_available():
                raise RuntimeError("No CUDA device")
            g = self.grid
            def array(x):
                return torch.as_tensor(np.ascontiguousarray(x), device=device)
            self.dlf_t = array(g.dlf.T)
            self.h_t = array(g.h.T)
            self.z = array(g.z)
            self.limits = array(g.limit)
            self.power = array(self.f.power)
            self.accelerated = True
            print(f"AC torch {device} FP64 with CPU verification", flush=True)
        except (ImportError, OSError, RuntimeError, AttributeError, ValueError) as exc:
            self._disable(exc)

    def _disable(self, exc):
        self.accelerated = False
        self.reason = str(exc)
        for name in ("dlf_t", "h_t", "z", "limits", "power"):
            setattr(self, name, None)
        raise RuntimeError("CUDA AC unavailable or failed verification: "+self.reason) from exc

    def _block(self, load, pv, p):
        torch = self.torch
        g = self.grid
        cfg = g.g
        slack = float(cfg["slack_pu"])
        base = g.base * float(load)
        base[g.pv_idx] -= float(pv)
        s = torch.as_tensor(base, device=self.device).expand(len(p), -1).clone()
        for j, node in enumerate(g.bat_idx):
            s[:, node].add_(p[:, j])
        pu = s / g.mva
        u = torch.full_like(pu, slack)
        for it in range(1, cfg["max_iterations"]+1):
            new = slack - ((pu/u).conj() @ self.dlf_t)
            deviation = (new-u).abs().amax()
            u = new
            if deviation.item() <= cfg["sweep_tol"]:
                break
        else:
            raise ArithmeticError("AC sweep did not converge")
        ib = (pu/u).conj() @ self.h_t
        slack_s = slack * ib[:, 0].conj() * g.mva
        current = ib.abs()
        losses = (current.square() * self.z).sum(dim=1) * g.mva
        mismatch = (slack_s - s.sum(dim=1) - losses).abs().amax().item()
        if not math.isfinite(mismatch) or mismatch >= 1.e-8:
            raise ArithmeticError("AC power mismatch")
        volts = u.abs()
        vmin, vmax = torch.aminmax(volts, dim=1)
        loading = (current*g.amps/self.limits).amax(dim=1)
        data = torch.stack([slack_s.real,vmin,vmax,loading]).cpu().numpy()
        if not np.isfinite(data).all():
            raise ArithmeticError("Nonfinite AC result")
        data[1] = np.minimum(data[1], slack)
        data[2] = np.maximum(data[2], slack)
        return data, it, mismatch

    def __call__(self, load, pv, power=None):
        if not self.accelerated:
            return self.ref(load,pv,power)
        p = self.f.power if power is None else np.ascontiguousarray(power,dtype=float)
        if (not np.isfinite([load,pv]).all() or load < 0 or
                not 0 <= pv <= self.c["pv"]["capacity_mw"] or
                p.ndim != 2 or p.shape[1] != 3 or len(p)==0 or not np.isfinite(p).all()):
            raise ValueError("Invalid observed load, PV or power array")
        try:
            n = len(p)
            values = np.empty((4,n),float)
            it, err = 0, 0.
            with self.torch.inference_mode():
                powers = self.power if power is None else self.torch.as_tensor(p,device=self.device)
                for a in range(0,n,self.chunk):
                    sl = slice(a,a+self.chunk)
                    data, iterations, mismatch = self._block(load,pv,powers[sl])
                    values[:,sl] = data
                    it, err = max(it, iterations), max(err, mismatch)
            mw, lo, hi, ratio = values
            cfg = self.grid.g
            flags = reasons(cfg,lo,hi,ratio,mw)
            # Protect decisions close to hard constraints against roundoff.
            near = ((abs(lo-cfg["min_pu"])<1e-9) | (abs(hi-cfg["max_pu"])<1e-9) |
                    (abs(ratio-1)<1e-9) | (abs(mw-cfg["min_import_mw"])<1e-9) |
                    (abs(mw-cfg["max_import_mw"])<1e-9))
            sample = np.unique(np.r_[np.linspace(0,n-1,min(17,n),dtype=int),
                                     lo.argmin(),hi.argmax(),ratio.argmax(),np.flatnonzero(near)])
            cp, cf, ct, ce = self.ref(load,pv,p[sample])
            dev = float(np.abs(cp-mw[sample]).max())
            self.max_sample_mw_error = max(dev,self.max_sample_mw_error)
            if dev>1e-9 or not np.array_equal(cf,flags[sample]):
                raise ArithmeticError(f"CPU check failed, max sampled MW error {dev:.3g}")
            mw[sample[near[sample]]] = cp[near[sample]]
            self.rows_checked += 1
            return mw.copy(), flags, max(it,ct), max(err,ce)
        except (RuntimeError, ArithmeticError, MemoryError, ValueError, TypeError) as exc:
            if "out of memory" in str(exc).lower() and self.chunk>4096:
                self.chunk=max(4096,self.chunk//2)
                print("CUDA: retry AC with",self.chunk, "actions per tile",flush=True)
            else:self._disable(exc)
        return self(load,pv,power)
