"""Balanced AC power flow on an unloaded-shunt radial feeder. All branch currents are line currents."""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .core import NETWORK, digest, file_sha, load_json


@dataclass
class Flow:
    vm: np.ndarray
    current_a: np.ndarray
    mw: np.ndarray
    mvar: np.ndarray
    loss: np.ndarray
    residual: np.ndarray
    converged: np.ndarray
    iterations: int


class Feeder:
    """Path matrix H maps constant-power bus currents to the upstream branch currents.

    I_branch = H conj(S/V), V = V_slack - H.T diag(z) I_branch, per unit.
    Uses fixed topology, balanced three phase powers, PQ buses, no shunt capacitance.
    """

    def __init__(self, c):
        d = load_json(NETWORK)
        self.cfg = c
        self.g = c["grid"]
        self.kv = d["base_kv"]
        self.mva = d["base_mva"]
        self.amps = 1000*self.mva/(np.sqrt(3)*self.kv)
        self.base = np.zeros(32, dtype=complex)
        for row in d["loads"]:
            self.base[row["bus"]-2] += row["p_mw"]+1j*row["q_mvar"]
        if not np.isclose(self.base.sum(), 3.715+2.300j):
            raise ValueError("Unexpected total load.")
        h = np.zeros((32,32))
        self.ends = [(r["fr"],r["to"]) for r in d["lines"]]
        parent = {v:(u,j) for j,(u,v) in enumerate(self.ends)}
        if len(self.ends) != 32 or set(parent) != set(range(2,34)):
            raise ValueError("Not a radial feeder.")
        for k in range(32):
            node = k+2
            while node != 1:
                node, line = parent[node]
                if h[line,k]:
                    raise ValueError("Cycle.")
                h[line,k] = 1
        self.h = h.astype(complex)
        self.z = np.array([complex(r["r"],r["x"]) for r in d["lines"]])*self.mva/self.kv**2
        self.dlf = h.T @ (self.z[:,None]*h)
        base_a = np.array([r["base_a"] for r in d["lines"]])
        step = self.g["ampacity_step_a"]
        self.limit = np.ceil(base_a*self.g["ampacity_headroom"]/step)*step
        self.pv_idx = c["pv"]["bus"]-2
        self.bat_idx = [b["bus"]-2 for b in c["batteries"]]

    def injection(self, load, pv, power):
        """Net demand at buses 2..33 in MVA, positive = consumption."""
        load, pv, power = np.asarray(load), np.asarray(pv), np.asarray(power)
        shape = np.broadcast_shapes(load.shape, pv.shape, power.shape[:-1])
        s = np.broadcast_to(load[...,None]*self.base, shape+(32,)).copy()
        s[...,self.pv_idx] -= pv
        s[...,self.bat_idx] += power
        return s

    def solve(self, demand, slack=None):
        s = np.asarray(demand, dtype=np.complex128)
        if s.shape[-1] != 32 or not np.isfinite(s).all():
            raise ValueError("Expected finite MVA for all 32 non-slack nodes.")
        shape = s.shape[:-1]
        pu = s.reshape(-1,32)/self.mva
        slack = self.g["slack_pu"] if slack is None else float(slack)
        tol = self.g["sweep_tol"]
        u = np.full_like(pu, slack)
        with np.errstate(divide="ignore", invalid="ignore", over="ignore"):
            for k in range(1, self.g["max_iterations"]+1):
                new = slack - (pu/u).conj() @ self.dlf.T
                err = np.max(np.abs(new-u), axis=1)
                u = new
                if np.all(err <= tol):
                    break
            ib = (pu/u).conj() @ self.h.T
            slack_s = slack*ib[:,0].conj()*self.mva
            losses = (np.abs(ib)**2)@self.z*self.mva
            residual = np.abs(slack_s - s.reshape(-1,32).sum(axis=1) - losses)
            good = (err <= tol) & (residual < 1e-8) & np.isfinite(ib).all(axis=1)
            vm = np.column_stack((np.full(len(u),slack),np.abs(u)))
        return Flow(vm.reshape(shape+(33,)), (np.abs(ib)*self.amps).reshape(shape+(32,)),
                    slack_s.real.reshape(shape),slack_s.imag.reshape(shape),losses.real.reshape(shape),
                    residual.reshape(shape),good.reshape(shape),k)


def reasons(g, vmin, vmax, ratio, mw):
    # Bit flags. A failed solve cannot be mistaken for a feasible action.
    return ((vmin < g["min_pu"]).astype(np.uint8) + 2*(vmax > g["max_pu"]).astype(np.uint8)
            + 4*(ratio > 1.).astype(np.uint8) + 8*(mw < g["min_import_mw"]).astype(np.uint8)
            + 16*(mw > g["max_import_mw"]).astype(np.uint8))


def fingerprint(c, day):
    return digest({"schema": 2, "config": c, "network": file_sha(NETWORK),
                   "series": np.column_stack((day.load,day.pv,day.price)).tolist()})
