"""可修改的逐步策略。只使用公开规则和当前量测，正值充电，负值放电。"""
NAME = "分时阈值策略"


def reset(case):
    """每个模拟日开始时调用。case 仅含公开算例、典型日和约束。"""
    global devices
    devices = case["action_order"]


def decide(obs):
    t, price = obs["t"], obs["price_cny_mwh"]
    buy = 24 <= t < 96 and price < 460
    sell = t >= 120 and (price >= 870 or t >= 234)
    def mw(soc):
        if buy and soc < 80 and obs["load_factor"] < 0.73:
            return 0.12 / 0.95
        if sell and soc > 50:
            return -0.12 * 0.95
        return 0.0
    return {b: mw(obs["soc_pct"][b]) for b in devices}

