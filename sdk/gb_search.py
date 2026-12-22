"""教学用小规模候选控制器。与 Pan100 的全量搜索分开记录。"""
from math import isfinite
from itertools import product
from gb_model import Model, ORDER

# 固定顺序，平局取第一项。每次只移动一台，或三台同步移动。
MOVES = [(0, 0, 0), (-5, -5, -5), (5, 5, 5)]
MOVES += [tuple(delta if i == j else 0 for j in range(3))
          for delta in (-5, 5) for i in range(3)]


class Shortlist:
    def __init__(self, case):
        self.model = Model(case)
        self.grid27 = case.get('controller') == 'grid27'

    def choose(self, obs, future_cost):
        # 固定存档沿用 9 候选模板。新场景用 27 个候选，SOC 可在 10% 到 90% 范围内变化。
        low, high = obs["next_soc_bounds_pct"]
        if not self.grid27:
            low, high = max(50., low), min(high, 50. + 287 - obs["t"])
        options, actions, costs = [], [], []
        moves = MOVES
        if self.grid27:
            def axis(soc):
                q = round(soc * 5)
                lower, upper = max(-10, round(low * 5) - q), min(10, round(high * 5) - q)
                if lower > upper:
                    return ()
                return tuple(dict.fromkeys([min(upper, max(lower, 0)), lower, upper]))
            moves = product(*(axis(obs["soc_pct"][key]) for key in ORDER))
        for move in moves:
            after = {k: obs["soc_pct"][k] + d / 5 for k, d in zip(ORDER, move)}
            if not all(low <= s <= high for s in after.values()):
                continue
            action = {k: d * .024 / .95 if d >= 0 else d * .024 * .95
                      for k, d in zip(ORDER, move)}
            try:
                sim = self.model.preview(obs, action)
            except ValueError:
                continue  # 去掉违反当前物理约束的候选，最终动作仍由评测器独立检查。
            actions.append(action)
            costs.append(sim["bill_cny"] + sim["wear_cny"])
            options.append({"next_soc_pct": after, "power_mw": action.copy(),
                            "now_cny": costs[-1], "min_pu": sim["min_pu"]})
        if not options:
            raise ValueError("教学控制器的候选动作均不可行")
        scores = [float(v) for v in future_cost(obs, options)]
        if len(scores) != len(actions) or not all(isfinite(s) for s in scores):
            raise ValueError("每个候选需要恰好一个有限的后续费用估计")
        total = [c + v for c, v in zip(costs, scores)]
        if not all(isfinite(v) for v in total):
            raise ValueError("当前费用与后续费用估计之和无效")
        return actions[min(range(len(actions)), key=total.__getitem__)]

