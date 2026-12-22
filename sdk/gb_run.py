"""GridBench 本地逐步评测。请只运行自己信任的 Python 文件。"""
import argparse
import hashlib
import importlib.util
import json
import multiprocessing as mp
from pathlib import Path
import sys
import time

# Windows embeddable Python runs in isolated mode and omits the script directory.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from gb_model import Model, ORDER, action_values, observation

HERE = Path(__file__).resolve().parent


class StrategyError(ValueError):
    """保留策略自己的异常类型和说明。"""


def digest(blob):
    return hashlib.sha256(blob).hexdigest()


def send(channel, obj):
    channel.send_bytes(json.dumps(obj, allow_nan=False, ensure_ascii=False).encode("utf8"))


def receive(channel, timeout):
    if not channel.poll(timeout):
        raise TimeoutError(f"响应超过 {timeout:g} 秒")
    obj = json.loads(channel.recv_bytes(1024 * 1024).decode("utf8"))
    if "error" in obj:
        raise StrategyError(obj["error"])
    return obj


def worker(channel, filename, public):
    # 进程分离方便重置和超时处理，不构成安全沙箱。
    sys.dont_write_bytecode = True
    try:
        sys.path.insert(1, str(Path(filename).resolve().parent))
        import os
        os.chdir(str(Path(filename).resolve().parent))
        spec = importlib.util.spec_from_file_location("gb_local_strategy", filename)
        policy = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = policy
        spec.loader.exec_module(policy)
        if not callable(getattr(policy, "decide", None)):
            raise ValueError("缺少 decide(obs) 函数")
        if hasattr(policy, "reset"):
            policy.reset(public)
        send(channel, {"name": str(getattr(policy, "NAME", Path(filename).stem))[:60],
                       "interface": "value" if getattr(policy, "INTERFACE", "") == "value" else "policy"})
        while True:
            obs = json.loads(channel.recv_bytes().decode("utf8"))
            if obs is None:
                break
            action = policy.decide(obs)
            send(channel, {"action": action_values(action)})
    except (EOFError, BrokenPipeError):
        pass
    except Exception as exc:
        send(channel, {"error": f"{type(exc).__name__} {str(exc)[:350]}"})
    finally:
        channel.close()


def episode(filename, public, day):
    context = mp.get_context("spawn")
    parent, child = context.Pipe()
    proc = context.Process(target=worker, args=(child, str(filename), public))
    proc.start()
    child.close()
    model = Model(public)
    q = [250, 250, 250]
    out = {"day": day["day"], "actions": []}
    name = None
    interface = "policy"
    t = 0
    total = 0.
    latencies = []
    try:
        hello = receive(parent, 30)
        name = hello["name"]
        interface = hello["interface"]
        for t, row in enumerate(day["series"]):
            obs = observation(t, row, q)
            begin = time.perf_counter()
            send(parent, obs)
            values = receive(parent, 2)["action"]
            latencies.append((time.perf_counter() - begin) * 1000)
            out["actions"].append(values)
            result = model.preview(obs, dict(zip(ORDER, values)))
            q = result["next_ticks"]
            total += result["bill_cny"] + result["wear_cny"]
        if q != [250,250,250] or len(out["actions"]) != 288:
            raise ValueError("日末 SOC 或步数错误")
        out["cost_hint"] = total
        out["p95_ms"] = sorted(latencies)[273]
    except (ValueError, OverflowError, ArithmeticError, OSError, EOFError, TimeoutError) as exc:
        detail = str(exc) if isinstance(exc, StrategyError) else f"{type(exc).__name__} {exc}"
        out["failure"] = {"t": t, "detail": detail[:400]}
    finally:
        if proc.is_alive() and "failure" not in out:
            try:
                send(parent, None)
            except (OSError, EOFError):
                pass
        parent.close()
        proc.join(.5)
        if proc.is_alive():
            proc.terminate()
            proc.join(2)
        if proc.is_alive():
            proc.kill()
            proc.join()
        proc.close()
    return name, interface, out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("policy", type=Path, help="可信的 Python 策略文件")
    parser.add_argument("--days", type=int, default=None,
                        help="1 为首日调试，默认使用全部场景")
    parser.add_argument("--out", type=Path, default=Path("my_run.gb.json"))
    args = parser.parse_args()
    policy = args.policy.resolve()
    if not policy.is_file() or policy.suffix.lower() != ".py":
        parser.error("请选择 .py 文件")
    if args.out.exists() or not args.out.name.endswith(".gb.json"):
        parser.error("请用 --out 指定未占用的 .gb.json 文件，以免覆盖历史实验")
    raw = (HERE / "suite.json").read_bytes()
    sid = digest(raw)
    if sid != (HERE / "suite.sha256").read_text(encoding="ascii").strip():
        parser.error("套件已变更，请重新解压原始示例包")
    case = json.loads(raw)
    if args.days is None:
        args.days = len(case['days'])
    if args.days not in (1, len(case['days'])) or not 1 <= args.days <= 100:
        parser.error("请选择首日或完整的全部场景")
    if sys.version_info < (3, 10):
        parser.error("请使用 Python 3.10 或更新版本")
    module_id = digest(policy.read_bytes())
    report = {"format":"GridBenchLocal/1", "suite_id":sid, "policy_sha256":module_id,
              "name":policy.stem[:60], "action_unit":"MW", "positive":"charge",
              "order":list(ORDER), "days":[], "scope":args.days, "protocol":"step-local-v1"}
    for i, day in enumerate(case["days"][:args.days]):
        if digest(policy.read_bytes()) != module_id:
            raise RuntimeError("评测过程中源文件发生变更，请重新运行")
        name, interface, rec = episode(policy, case["public"], day)
        if name:
            report["name"] = name
            report["interface"] = interface
            if interface == "value":
                report["helper_sha256"] = digest((HERE / "gb_search.py").read_bytes())
        report["days"].append(rec)
        text = rec["failure"]["detail"] if "failure" in rec else f"{rec['cost_hint']:.6f} 元"
        print(f"{i+1:3}/{args.days}  {day['day']}  {text}", flush=True)
        if "failure" in rec:
            # 外部接口错误和物理越限都按原样记录。未启动的日子在界面单列。
            break
    if digest(policy.read_bytes()) != module_id:
        raise RuntimeError("评测过程中源文件发生变更，请重新运行")
    with args.out.open("x", encoding="utf8", newline="\n") as f:
        json.dump(report, f, allow_nan=False, separators=(",",":"), ensure_ascii=False)
    print("在 GridBench 的算法接入页导入", args.out)
    if any("failure" in d for d in report["days"]):
        return 2
    print("日均费用 %.6f 元" % (sum(d["cost_hint"] for d in report["days"]) / args.days))
    return 0


if __name__ == "__main__":
    mp.freeze_support()
    sys.exit(main())

