"""用自研估值函数替换 future_cost。演示为线性估值，未训练神经网络。"""
from gb_search import Shortlist

NAME = "典型电价估值策略"
INTERFACE = "value"


def reset(case):
    # 在这里加载自己的模型、归一化参数，或初始化循环状态。
    global control, typical_price
    control = Shortlist(case)
    typical_price = [row[2] for row in case["typical"]]


def future_cost(obs, candidates):
    future = typical_price[obs["t"] + 1:]
    unit = max(0., max(future, default=0.) * .95 - 40.)
    def estimate(candidate):
        soc = candidate["next_soc_pct"].values()
        stored = sum((v - 50.) / 100. for v in soc)
        return -unit * stored
    return [estimate(c) for c in candidates]


def decide(obs):
    return control.choose(obs, future_cost)

