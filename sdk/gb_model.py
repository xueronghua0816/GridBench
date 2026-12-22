"""GridBench 单步模型。固定设备，三相平衡，按有名值计算。无第三方依赖。"""
from math import sqrt, isfinite

ORDER = ("B18", "B25", "B33")


def observation(t, row, q):
    remaining = 287 - t
    recovery = min(12, remaining) * 10 + max(0, remaining - 12) * 5
    low = max(50, 250 - recovery)
    high = min(450, 250 + 10 * remaining)
    return {
        "t": t, "time": f"{t // 12:02d}:{t % 12 * 5:02d}", "load_factor": row[0],
        "pv_mw": row[1], "price_cny_mwh": row[2],
        "soc_pct": {k: q[j] / 5 for j, k in enumerate(ORDER)},
        "next_soc_bounds_pct": [low / 5, high / 5],
    }


def action_values(action):
    if not isinstance(action, dict) or set(action) != set(ORDER):
        raise ValueError("动作须为仅含 B18、B25、B33 的字典")
    values = [action[k] for k in ORDER]
    if any(type(x) not in (int, float) or not isfinite(x) for x in values):
        raise ValueError("功率必须是有限的数值，单位 MW")
    return values


class Model:
    """公开助手。preview 可检查当前状态的候选指令，不读取后续测试数据。"""

    def __init__(self, case):
        self.case = case
        net = case["network"]
        self.vn = net["base_kv"] / sqrt(3)
        self.base = [0j] * 33
        for load in net["loads"]:
            self.base[load["bus"] - 1] += complex(load["p_mw"], load["q_mvar"])
        self.edges = [(line["fr"]-1, line["to"]-1, complex(line["r"], line["x"]), line["ampacity_a"])
                      for line in net["lines"]]
        self.g = case["grid"]

    def preview(self, obs, action):
        values = action_values(action)
        q = [round(obs["soc_pct"][name] * 5) for name in ORDER]
        lo, hi = [round(p * 5) for p in obs["next_soc_bounds_pct"]]
        steps = []
        for i, p in enumerate(values):
            if abs(p) > .5 + 1e-10:
                raise ValueError(f"{ORDER[i]} 超出 0.5 MW 功率限制")
            d = p * (.95 if p >= 0 else 1 / .95) / .024
            k = round(d)
            if abs(d - k) > 1e-5:
                raise ValueError(f"{ORDER[i]} 不在 0.2 个百分点 SOC 动作网格上")
            if not lo <= q[i] + k <= hi:
                raise ValueError(f"{ORDER[i]} 超出下一步 SOC 或日末恢复范围")
            steps.append(k)
            q[i] += k

        # 与浏览器一致，只消除序列化带来的舍入误差。超出容差的指令已被拒绝。
        powers = [k * .024 / .95 if k >= 0 else k * .024 * .95 for k in steps]
        s = [v * obs["load_factor"] for v in self.base]
        s[17] -= obs["pv_mw"]
        for i, bus in enumerate((18, 25, 33)):
            s[bus-1] += powers[i]
        u = [self.vn * self.g["slack_pu"]] * 33
        for _ in range(80):
            current = [(power / (3*v)).conjugate() for power, v in zip(s,u)]
            for a, b, _, _ in reversed(self.edges):
                current[a] += current[b]
            prev = u.copy()
            for a, b, z, _ in self.edges:
                u[b] = u[a] - z * current[b]
            if max(abs(x-y) for x,y in zip(u,prev)) < self.vn * 1e-12:
                break
        else:
            raise ArithmeticError("交流潮流没有收敛")
        current = [(power / (3*v)).conjugate() for power,v in zip(s,u)]
        for a, b, _, _ in reversed(self.edges):
            current[a] += current[b]
        supply = 3 * u[0] * current[0].conjugate()
        loss = sum(3 * z * abs(current[b])**2 for a,b,z,_ in self.edges)
        if abs(supply - sum(s) - loss) > 1e-8:
            raise ArithmeticError("交流功率平衡未通过")
        volts = [abs(x) / self.vn for x in u]
        loading = [100000 * abs(current[b]) / limit for a,b,z,limit in self.edges]
        if min(volts) < .95 or max(volts) > 1.05:
            ix = volts.index(min(volts) if min(volts) < .95 else max(volts))
            raise ValueError(f"节点 {ix+1} 电压越限 {volts[ix]:.8f} p.u.")
        if max(loading) > 100:
            raise ValueError(f"线路 {loading.index(max(loading))+1} 过载")
        if not 0 <= supply.real <= 10:
            raise ValueError("上级购电超出 0 至 10 MW")
        return dict(next_ticks=q, power_mw=powers, grid_mw=supply.real,
                    bill_cny=supply.real * obs["price_cny_mwh"] / 12,
                    wear_cny=sum(map(abs, steps)) * .08, min_pu=min(volts),
                    max_pu=max(volts), peak_line_pct=max(loading), loss_mw=loss.real)

