#!/usr/bin/env python3
"""参考值生成器:用另一套语言、另一条数学路径重算引擎的每个公式,供 vitest 对拍。

为什么需要它:不变量(平价、往返、极限)能证明公式之间自洽,但两处一起错时照样成立。
这里不翻译 src/lib 的代码,而是从定义出发:
  香草/数字   对数正态密度的高精度闭式,希腊字母用数值微分
  触碰        首达时间密度 f(t) 的积分(含 e^{-rt} 贴现)
  双边不触碰  特征函数展开(引擎用的是镜像级数)
  障碍        带吸收边界的转移密度对赔付积分
  离散监控    逐个观察日向后做 Gauss-Legendre 积分
  SABR        Hagan (2002) 式 (2.17a) 按 40 位精度直算
  微笑数字    看涨价格(每个行权价用各自的 SABR 波动率)对行权价求导

用法:pip install mpmath numpy && python3 scripts/reference/generate.py
输出:src/lib/reference.fixture.json(只在公式口径改变时重新生成)
"""
import json
import math
from functools import lru_cache
from pathlib import Path

import numpy as np
from mpmath import diff, erfc, exp, findroot, log, mp, mpf, pi, quad, sin, sqrt

mp.dps = 40
OUT = Path(__file__).resolve().parents[2] / "src" / "lib" / "reference.fixture.json"

N = lambda x: erfc(-mpf(x) / sqrt(2)) / 2            # noqa: E731
n = lambda x: exp(-mpf(x) ** 2 / 2) / sqrt(2 * pi)   # noqa: E731


# ── 香草与数字 ──────────────────────────────────────────────────────────────
def vanilla(cp, S, K, rd, rf, s, T):
    S, K, rd, rf, s, T = map(mpf, (S, K, rd, rf, s, T))
    w = 1 if cp == "call" else -1
    F, v = S * exp((rd - rf) * T), s * sqrt(T)
    d1 = log(F / K) / v + v / 2
    return exp(-rd * T) * w * (F * N(w * d1) - K * N(w * (d1 - v)))


def vanilla_row(cp, m):
    a = tuple(mpf(m[k]) for k in ("S", "K", "rd", "rf", "sigma", "T"))
    f = lambda *x: vanilla(cp, *x)  # noqa: E731
    d = lambda *o: diff(f, a, o)    # noqa: E731
    S, _, _, rf, _, T = a
    price, delta = f(*a), d(1, 0, 0, 0, 0, 0)
    return dict(
        price=price, deltaSpot=delta, deltaFwd=delta * exp(rf * T),
        deltaPA=delta - price / S, deltaPAFwd=(delta - price / S) * exp(rf * T),
        gamma=d(2, 0, 0, 0, 0, 0), vega=d(0, 0, 0, 0, 1, 0), thetaYear=-d(0, 0, 0, 0, 0, 1),
        rhoD=d(0, 0, 1, 0, 0, 0), rhoF=d(0, 0, 0, 1, 0, 0),
        vanna=d(1, 0, 0, 0, 1, 0), volga=d(0, 0, 0, 0, 2, 0),
    )


def digital(cp, S, K, rd, rf, s, T):
    """(付 1 本币, 付 1 外币):直接对 S_T 的密度积分"""
    S, K, rd, rf, s, T = map(mpf, (S, K, rd, rf, s, T))
    mu, v = log(S) + (rd - rf - s * s / 2) * T, s * sqrt(T)
    k = (log(K) - mu) / v
    lim = [k, max(k, 0) + 16] if cp == "call" else [min(k, 0) - 16, k]
    if lim[0] < 0 < lim[1]:
        lim.insert(1, mpf(0))
    return exp(-rd * T) * quad(n, lim), exp(-rd * T) * quad(lambda z: exp(mu + v * z) * n(z), lim)


# ── 触碰 ────────────────────────────────────────────────────────────────────
@lru_cache(maxsize=None)
def touch(S, H, rd, rf, s, T):
    """首达时间密度积分:返回到期付/触碰即付 × 本币/外币 四种 one-touch 与两种 no-touch"""
    S, H, rd, rf, s, T = map(mpf, (S, H, rd, rf, s, T))
    a = log(H / S)

    def passage(nu, r):  # ∫ e^{-rt} f(t) dt,对数时间代换
        f = lambda t: abs(a) / (s * sqrt(2 * pi * t ** 3)) * exp(-(a - nu * t) ** 2 / (2 * s * s * t))  # noqa: E731
        lo, hi = log(a * a / (s * s * 300)), log(T)
        if lo >= hi:
            return mpf(0)
        k = 24
        return quad(lambda u: exp(-r * exp(u)) * f(exp(u)) * exp(u), [lo + (hi - lo) * i / k for i in range(k + 1)])

    nu_d, nu_f = rd - rf - s * s / 2, rd - rf + s * s / 2
    p_d, p_f, hit = passage(nu_d, 0), passage(nu_f, 0), passage(nu_d, rd)
    dd, df = exp(-rd * T), S * exp(-rf * T)
    return dict(otExpDom=dd * p_d, otExpFor=df * p_f, otHitDom=hit, otHitFor=H * hit,
                ntDom=dd * (1 - p_d), ntFor=df * (1 - p_f))


def dnt(S, L, U, rd, rf, s, T):
    """双边不触碰:(0,Z) 上带吸收边界的热方程特征展开"""
    S, L, U, rd, rf, s, T = map(mpf, (S, L, U, rd, rf, s, T))
    Z, x, k = log(U / L), log(S / L), (rd - rf - s * s / 2) / (s * s)
    tot = mpf(0)
    for j in range(1, 2000):
        w = j * pi / Z
        decay = exp(-(w * s) ** 2 * T / 2)
        tot += 2 / Z * sin(w * x) * w * (1 - (-1) ** j * exp(k * Z)) / (k * k + w * w) * decay
        if decay < mpf(10) ** -35:
            break
    return exp(-rd * T) * exp(-k * x - (k * s) ** 2 * T / 2) * tot


# ── 障碍 ────────────────────────────────────────────────────────────────────
def knock_out(cp, ud, S, K, B, rd, rf, s, T):
    """带吸收边界的转移密度 × 赔付,数值积分"""
    S, K, B, rd, rf, s, T = map(mpf, (S, K, B, rd, rf, s, T))
    nu, v, b, k = rd - rf - s * s / 2, s * sqrt(T), log(B / S), log(K / S)
    w = 1 if cp == "call" else -1
    dens = lambda x: (n((x - nu * T) / v) - exp(2 * nu * b / (s * s) - ((x - 2 * b - nu * T) / v) ** 2 / 2) / sqrt(2 * pi)) / v  # noqa: E731
    reach = 14 * v + abs(nu) * T + abs(b)
    lo, hi = (b, reach) if ud == "down" else (-reach, b)
    lo, hi = (max(lo, k), hi) if cp == "call" else (lo, min(hi, k))
    if lo >= hi:
        return mpf(0)
    pts = [lo + (hi - lo) * i / 24 for i in range(25)]
    return exp(-rd * T) * quad(lambda x: w * (S * exp(x) - K) * dens(x), pts)


def discrete(cp, ud, S, K, B, rd, rf, s, T, m, ng=16):
    """m 次等间隔观察,最后一次在到期日:没越界的那部分密度逐次往前推(双精度,网格再密一倍结果差不到 1e-12)。
    返回 敲出价、每次都没越界到期付 1、第一次观察到越界当时付 1"""
    nseg = max(12, math.ceil(4 * math.sqrt(m)))
    dt = T / m
    nu, v, b, k = (rd - rf - s * s / 2) * dt, s * math.sqrt(dt), math.log(B / S), math.log(K / S)
    w = 1 if cp == "call" else -1
    reach = 9 * s * math.sqrt(T) + abs(nu) * m
    lo, hi = (b, max(reach, k)) if ud == "down" else (min(-reach, k), b)
    cuts = [lo] + ([k] if lo < k < hi else []) + [hi]
    gx, gw = np.polynomial.legendre.leggauss(ng)
    xs, ws = [], []
    for p, q in zip(cuts[:-1], cuts[1:]):
        cells = 2 * max(4, round(nseg * (q - p) / (hi - lo)))
        e = p + (q - p) * (1 - np.cos(np.linspace(0, np.pi, cells + 1))) / 2
        for l, r in zip(e[:-1], e[1:]):
            xs.append((r - l) / 2 * gx + (l + r) / 2)
            ws.append((r - l) / 2 * gw)
    x, wt = np.concatenate(xs), np.concatenate(ws)
    dens = lambda y: np.exp(-0.5 * ((y - nu) / v) ** 2) / (v * math.sqrt(2 * math.pi))  # noqa: E731
    p, step = dens(x), dens(x[:, None] - x[None]) * wt if m > 1 else None
    alive = [1.0, float(p @ wt)]
    for _ in range(m - 1):
        p = step @ p
        alive.append(float(p @ wt))
    df = lambda j: math.exp(-rd * dt * j)  # noqa: E731
    return (df(m) * float(np.sum(np.maximum(w * (S * np.exp(x) - K), 0.0) * p * wt)), df(m) * alive[m],
            sum(df(j) * (alive[j - 1] - alive[j]) for j in range(1, m + 1)))


# ── delta 反解与 SABR ───────────────────────────────────────────────────────
def strike(cp, delta, conv, S, rd, rf, s, T):
    S, rd, rf, s, T, target = map(mpf, (S, rd, rf, s, T, delta))
    F, v, w = S * exp((rd - rf) * T), s * sqrt(T), 1 if cp == "call" else -1

    def d(k):
        d2 = -k / v - v / 2
        x = exp(k) * N(w * d2) if conv.startswith("pa") else N(w * (d2 + v))
        return x * (exp(-rf * T) if conv.endswith("spot") else 1) - target

    k0 = w * mpf("0.7") * v  # 虚值一侧;PA call 从峰值右侧出发,取到的就是市场惯例的那一支
    return F * exp(findroot(d, (k0, k0 + v / 10)))


def hagan(F, K, T, alpha, beta, rho, nu):
    F, K, T, alpha, beta, rho, nu = map(mpf, (F, K, T, alpha, beta, rho, nu))
    l, g = log(F / K), (F * K) ** ((1 - beta) / 2)
    z = nu / alpha * g * l
    ratio = z / log((sqrt(1 - 2 * rho * z + z * z) + z - rho) / (1 - rho)) if z else mpf(1)
    lead = alpha / (g * (1 + (1 - beta) ** 2 / 24 * l ** 2 + (1 - beta) ** 4 / 1920 * l ** 4))
    corr = (1 - beta) ** 2 / 24 * alpha ** 2 / g ** 2 + rho * beta * nu * alpha / (4 * g) + (2 - 3 * rho ** 2) / 24 * nu ** 2
    return lead * ratio * (1 + corr * T)


def smile_digital(S, rd, rf, T, alpha, rho, nu, K):
    """微笑上的到期数字,定义就是 −∂C/∂K;付外币的由 看涨 = 资产数字 − K·现金数字 得到"""
    S, rd, rf, T, K = map(mpf, (S, rd, rf, T, K))
    call = lambda k: vanilla("call", S, k, rd, rf, hagan(S * exp((rd - rf) * T), k, T, alpha, 1, rho, nu), T)  # noqa: E731
    cash = -diff(call, K)
    asset, dd, df = call(K) + K * cash, exp(-rd * T), S * exp(-rf * T)
    return dict(callDom=cash, callFor=asset, putDom=dd - cash, putFor=df - asset)


# ── 参数组(覆盖低波动、负利率、深度实/虚值、一天、十年)────────────────────
MKT = {
    "USDCNY 3M": dict(S=7.2, K=7.25, rd=0.019, rf=0.043, sigma=0.055, T=0.25),
    "EURUSD 1Y": dict(S=1.08, K=1.10, rd=0.045, rf=0.025, sigma=0.075, T=1),
    "USDJPY 2Y": dict(S=155, K=140, rd=0.005, rf=0.045, sigma=0.10, T=2),
    "USDHKD 1Y low vol": dict(S=7.78, K=7.80, rd=0.030, rf=0.045, sigma=0.008, T=1),
    "negative rates": dict(S=0.95, K=0.97, rd=-0.0075, rf=-0.005, sigma=0.06, T=0.5),
    "deep ITM call": dict(S=1.08, K=0.90, rd=0.045, rf=0.025, sigma=0.08, T=1 / 12),
    "deep OTM call": dict(S=1.08, K=1.25, rd=0.045, rf=0.025, sigma=0.08, T=1 / 12),
    "USDTRY 1Y": dict(S=35, K=50, rd=0.45, rf=0.045, sigma=0.35, T=1),
    "one day": dict(S=7.2, K=7.2, rd=0.019, rf=0.043, sigma=0.05, T=1 / 365),
    "ten years": dict(S=1.1, K=1.3, rd=0.035, rf=0.02, sigma=0.12, T=10),
}


def main():
    pick = lambda m, *k: [m[x] for x in k]  # noqa: E731
    out = dict(vanilla=[], digital=[], touch=[], dnt=[], barrier=[], discrete=[], watched=[], strike=[], sabr=[], smileDigital=[])
    for name, m in MKT.items():
        for cp in ("call", "put"):
            out["vanilla"].append(dict(name=name, cp=cp, mkt=m, ref=vanilla_row(cp, m)))
            cash, asset = digital(cp, *m.values())
            out["digital"].append(dict(name=name, cp=cp, mkt=m, cash=cash, asset=asset))
        S, v = m["S"], m["sigma"] * math.sqrt(m["T"])
        for sgn in (-1, 1):
            H = float("%.6g" % (S * math.exp(sgn * 0.8 * v)))
            out["touch"].append(dict(name=name, H=H, mkt=m, ref=touch(S, H, *pick(m, "rd", "rf", "sigma", "T"))))
        L, U = float("%.6g" % (S * math.exp(-1.1 * v))), float("%.6g" % (S * math.exp(1.3 * v)))
        out["dnt"].append(dict(name=name, L=L, U=U, mkt=m, ref=dnt(S, L, U, *pick(m, "rd", "rf", "sigma", "T"))))
        for ud, sgn in (("down", -1), ("up", 1)):
            for tag, kb in (("K beyond B", 1.6), ("K inside B", 0.3)):
                B, K = (float("%.6g" % (S * math.exp(sgn * x * v))) for x in (0.9, kb))
                mk = dict(m, K=K)
                t = touch(S, B, *pick(m, "rd", "rf", "sigma", "T"))
                for cp in ("call", "put"):
                    ko = knock_out(cp, ud, *pick(mk, "S", "K"), B, *pick(m, "rd", "rf", "sigma", "T"))
                    out["barrier"].append(dict(name=f"{name}, {tag}", cp=cp, ud=ud, B=B, mkt=mk, ko=ko,
                                               ki=vanilla(cp, *mk.values()) - ko, koRebate1=t["otHitDom"], kiRebate1=t["ntDom"]))
    for name in ("EURUSD 1Y", "USDJPY 2Y", "USDHKD 1Y low vol", "negative rates"):
        m = MKT[name]
        for conv in ("spot", "forward", "pa-spot", "pa-forward"):
            for cp in ("call", "put"):
                for delta in (0.10, 0.25):
                    out["strike"].append(dict(name=name, cp=cp, delta=delta, conv=conv, mkt=m,
                                              K=strike(cp, delta, conv, *pick(m, "S", "rd", "rf", "sigma", "T"))))
    for B in range(85, 100):  # Broadie-Glasserman-Kou (1997) 表 1 的参数
        out["discrete"].append(dict(cp="call", ud="down", obs=50, B=B, mkt=dict(S=100, K=100, rd=0.10, rf=0.0, sigma=0.30, T=0.2),
                                    ko=discrete("call", "down", 100, 100, B, 0.10, 0.0, 0.30, 0.2, 50)[0]))
    for name in ("USDCNY 3M", "USDJPY 2Y"):  # 四种方向、行权价在障碍内外,从只看一次到每周看:[市场, 看涨看跌, 方向, 次数, K, B, 敲出价, 不触碰, 触碰即付]
        m = MKT[name]
        for obs in (1, 2, 3, 6, 13, 52):
            for ud, sgn in (("down", -1), ("up", 1)):
                for zb, zk in ((0.5, 0.2), (0.5, 1.5), (1.2, 0.2), (1.2, 1.5)):
                    B, K = (float("%.6g" % (m["S"] * math.exp(sgn * z * m["sigma"] * math.sqrt(m["T"])))) for z in (zb, zk))
                    for cp in ("call", "put"):
                        out["watched"].append([name, cp, ud, obs, K, B, *discrete(cp, ud, m["S"], K, B, *pick(m, "rd", "rf", "sigma", "T"), obs)])
    for args in [(100, 80, 1, 0.2, 1, -0.4, 0.5), (100, 100, 1, 0.2, 1, -0.4, 0.5), (100, 130, 1, 0.2, 1, -0.4, 0.5),
                 (7.157, 7.4, 0.25, 0.055, 1, 0.24, 1.6), (150, 120, 2, 0.11, 1, -0.6, 0.6), (1.1, 1.1000001, 0.5, 0.08, 1, 0.1, 0.9),
                 (0.03, 0.025, 5, 0.03, 0.5, -0.3, 0.4), (0.03, 0.045, 5, 0.008, 0, 0.2, 0.35), (100, 60, 3, 0.25, 1, 0.9, 0.8)]:
        out["sabr"].append(dict(zip(("F", "K", "T", "alpha", "beta", "rho", "nu"), args), vol=hagan(*args)))

    for name, a in {  # S, rd, rf, T, alpha, rho, nu
        "USDCNH 3M, calls over": (7.2, 0.019, 0.043, 0.25, 0.0545, 0.35, 1.5),
        "USDJPY 1Y, puts over": (155, 0.005, 0.045, 1, 0.095, -0.4, 0.8),
        "EURUSD 1W": (1.08, 0.045, 0.025, 7 / 365, 0.07, 0.05, 3.0),
        "USDHKD 2Y low vol": (7.78, 0.030, 0.045, 2, 0.011, -0.2, 0.9),
        "negative rates": (0.95, -0.0075, -0.005, 0.5, 0.06, -0.15, 1.1),
    }.items():
        S, rd, rf, T, alpha, rho, nu = a
        for z in (-2, -0.7, 0, 0.6, 1.8):
            K = float("%.6g" % (S * math.exp((rd - rf) * T + z * alpha * math.sqrt(T))))
            out["smileDigital"].append(dict(name=name, S=S, rd=rd, rf=rf, T=T, alpha=alpha, rho=rho, nu=nu, K=K, ref=smile_digital(*a, K)))

    clean = lambda x: ({k: clean(v) for k, v in x.items()} if isinstance(x, dict)  # noqa: E731
                       else [clean(v) for v in x] if isinstance(x, list) else x if isinstance(x, (str, int)) else float(x))
    rows = ",\n".join(f'  "{k}": [\n' + ",\n".join("    " + json.dumps(clean(r), ensure_ascii=False) for r in v) + "\n  ]" for k, v in out.items())
    OUT.write_text("{\n" + rows + "\n}\n", encoding="utf-8")
    print({k: len(v) for k, v in out.items()}, "->", OUT.name, OUT.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
