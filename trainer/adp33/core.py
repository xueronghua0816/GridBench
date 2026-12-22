"""Definition of the 5-minute experiment, input profiles and integral energy transitions."""
from __future__ import annotations

import csv
import io
from journal import read, file_sha
import hashlib
import itertools
import json
import os
from dataclasses import dataclass
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
CFG = ROOT / "config/experiment.json"
NETWORK = ROOT / "data/case33.json"
T = 288
DT = 5 / 60
N_BAT = 3


def load_json(p):
    return json.loads(read(p).decode("utf-8-sig"))


def digest(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True, allow_nan=False).encode()).hexdigest()


def time_of(t):
    return f"{t//12:02d}:{(t%12)*5:02d}"


def valid_bus(k):
    return type(k) is int and 2 <= k <= 33


def validate(c):
    if c["step_minutes"] != 5 or c["soc_grid_pct"] not in (1, 0.2):
        raise ValueError("Requires 5 min, 1 or 0.2 percentage point SOC.")
    cells = c["batteries"]
    if (len(cells) != N_BAT or len({b["name"] for b in cells}) < N_BAT
            or len({b["bus"] for b in cells}) < N_BAT):
        raise ValueError("Use 3 uniquely named batteries at distinct nodes.")
    if "wind" in c or not valid_bus(c["pv"]["bus"]) or not 0 < c["pv"]["capacity_mw"] < 10:
        raise ValueError("Requires a single PV and no wind.")
    for b in cells:
        if not valid_bus(b["bus"]) or not b["name"] or not 0 < b["eta_c"] <= 1 or not 0 < b["eta_d"] <= 1:
            raise ValueError("Invalid location, name or efficiency.")
        if not (0 < b["e_mwh"] < 100 and 0 < b["p_mw"] < 100):
            raise ValueError("Invalid capacity.")
        if (not all(type(b[k]) is int for k in ("start","target","lo","hi"))
                or not 0 <= b["lo"] < b["hi"] <= 100
                or not b["lo"] <= b["start"] == b["target"] <= b["hi"]):
            raise ValueError("Integer SOC and equal start/target within bounds required.")
    g = c["grid"]
    if not (0 < g["min_pu"] < g["slack_pu"] < g["max_pu"] and
            0 <= g["min_import_mw"] < g["max_import_mw"] and
            g["ampacity_headroom"] > 0 and g["ampacity_step_a"] > 0 and
            0 < g["sweep_tol"] <= 1e-8 and g["max_iterations"] > 0):
        raise ValueError("Invalid grid setup.")
    if not (c["cost"]["mean_price_cny_mwh"] > 0 and c["cost"]["wear_per_internal_mwh_cny"] >= 0):
        raise ValueError("Invalid costs.")
    pr = c["profile"]
    if not (len(pr["error_sd"]) == len(pr["corr_minutes"]) == 3 and
            min(pr["error_sd"]) >= 0 and min(pr["corr_minutes"]) > 0 and pr["peak_load_multiplier"] > 0):
        raise ValueError("Invalid exogenous process.")
    if not all(type(c["reserve"][k]) is int and c["reserve"][k]>0 for k in ("charge_before_23_pct","charge_after_23_pct","discharge_pct")):
        raise ValueError("Positive integer reserve rates required.")
    digest(c)  # reject NaNs / infinities even in non-active parameters


def config(p=CFG):
    c = load_json(p)
    validate(c)
    return c


@dataclass(frozen=True)
class Day:
    load: np.ndarray   # applies to active and reactive demand at every load
    pv: np.ndarray     # MW
    price: np.ndarray  # CNY/MWh
    label: str

    def check(self, c):
        if any(x.shape != (T,) or not np.all(np.isfinite(x)) or np.any(x < 0)
               for x in (self.load, self.pv, self.price)):
            raise ValueError("Each series needs 288 nonnegative finite values.")
        if np.max(self.pv) > c["pv"]["capacity_mw"] + 1e-12:
            raise ValueError("PV capacity exceeded.")
        return self

class Fleet:
    """State is integer 1% or 0.2% ticks. Action is the change in stored energy in ticks."""

    def __init__(self, c):
        validate(c)
        self.names = [b["name"] for b in c["batteries"]]
        for key in ("lo","hi","start","target","bus","p_mw","e_mwh","eta_c","eta_d"):
            dtype = np.int32 if key in ("lo","hi","start","target","bus") else np.float64
            setattr(self, key, np.array([b[key] for b in c["batteries"]], dtype=dtype))
        self.k = int(round(1/c["soc_grid_pct"]))
        self.step_pct = 1/self.k
        for name in ("lo","hi","start","target"):
            getattr(self,name)[:] *= self.k
        self.unit = self.e_mwh/(100*self.k)
        self.up = np.minimum(self.hi-self.lo, np.floor(self.p_mw*DT*self.eta_c/self.unit+1e-10)).astype(np.int32)
        self.down = np.minimum(self.hi-self.lo, np.floor(self.p_mw*DT/self.eta_d/self.unit+1e-10)).astype(np.int32)
        if min(self.up.min(), self.down.min()) < 1:
            raise ValueError("Cannot move one SOC step.")
        r = c["reserve"]
        cap = np.where(np.arange(T) < 276, r["charge_before_23_pct"], r["charge_after_23_pct"])
        self.safe_up = np.minimum(cap[:,None]*self.k,self.up)
        self.safe_down = np.minimum(np.full((T,3), r["discharge_pct"]*self.k), self.down)
        self.lower = np.maximum(self.lo, self.target - np.vstack((
            np.cumsum(self.safe_up[::-1],axis=0)[::-1],np.zeros((1,3),int)))).astype(np.int32)
        self.upper = np.minimum(self.hi, self.target + np.vstack((
            np.cumsum(self.safe_down[::-1],axis=0)[::-1],np.zeros((1,3),int)))).astype(np.int32)
        self.axes = [np.arange(-d,u+1) for d,u in zip(self.down,self.up)]
        self.delta = np.array(list(itertools.product(*self.axes)), dtype=np.int32)
        self.zero = int(np.flatnonzero(~self.delta.any(axis=1))[0])
        self.power = self.power_for(self.delta)
        self.throughput = (np.abs(self.delta)*self.unit).sum(axis=1)
        if np.any(abs(self.power) > self.p_mw+1e-10):
            raise ValueError("Power above inverter rating.")
        if not np.allclose(self.change(self.power), self.delta*self.unit, atol=1e-13, rtol=0):
            raise ValueError("Energy conversion error.")

    def to_ticks(self, state_pct):
        x = np.asarray(state_pct, dtype=np.float64)*self.k
        if x.shape!=(3,) or not np.isfinite(x).all() or np.any(x<self.lo) or np.any(x>self.hi) or np.max(abs(x-np.rint(x)))>1e-9:
            raise ValueError(f"Use 3 SOC values on the {self.step_pct}% grid inside equipment limits.")
        return np.rint(x).astype(np.int32)

    def to_pct(self, ticks):
        return np.asarray(ticks)/self.k

    def power_for(self, delta):
        de = delta*self.unit
        return np.where(de >= 0, de/self.eta_c, de*self.eta_d)/DT

    def change(self, p):
        return DT*np.where(p >= 0, p*self.eta_c, p/self.eta_d)

    def bounds(self, t):
        """Start SOC corridor. Recovery rates are conservative caps on a fallback, not on the actual action."""
        return self.lower[t], self.upper[t]

    def feasible(self, t, q):
        lo, hi = self.bounds(t+1)
        z = q+self.delta
        return ((z >= lo) & (z <= hi)).all(axis=1)

    def step(self, t, q, a):
        q = np.asarray(q)
        if (not np.issubdtype(type(t),np.integer) or not 0 <= t < T or q.shape != (3,) or not np.issubdtype(q.dtype, np.integer)
                or np.any(q < self.lower[t]) or np.any(q > self.upper[t])):
            raise ValueError("Invalid time or start state.")
        if not (np.issubdtype(type(a),np.integer) and 0 <= a < len(self.delta) and self.feasible(t, q)[a]):
            raise ValueError("Power, SOC, or terminal reachability violated.")
        return q + self.delta[a]
