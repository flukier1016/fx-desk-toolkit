#!/usr/bin/env python3
"""vanna-volga 的参考值,写进 src/lib/vannavolga.fixture.json。两部分,都不看 src/lib 的代码:

  exact   同一套拼法用 mpmath 40 位精度重算:希腊字母对即期和波动率直接求导,三元方程组用矩阵解,
          敲出价由反射原理对终值区间积分,双边不触碰用特征函数展开;离散监控走 generate.py 的逐次积分,对冲数量用固定步长差分。
  models  两个完整模型的价格,量 vanna-volga 离“真实”有多远。Heston 用 QuantLib 的二维有限差分,
          局部波动率由同一个 Heston 按 Dupire 公式推出、再解一维有限差分。两个模型的香草价相同,
          障碍价却不同:一个把微笑全归给随机波动率,一个全归给即期水平,市场价通常落在两者之间。

用法:pip install mpmath numpy scipy QuantLib && python3 scripts/reference/vannavolga.py [exact|models]
exact 里离散监控改走 generate.py 的逐次积分;models 约 5 分钟(12 个市场,两路并行)。
"""
import json
import sys
from pathlib import Path

import numpy as np
from mpmath import diff, exp, findroot, inf, log, lu_solve, matrix, mpf, pi, sin, sqrt

from generate import N, discrete, hagan, vanilla

OUT = Path(__file__).resolve().parents[2] / "src" / "lib" / "vannavolga.fixture.json"
short = lambda x, n=6: float(f"%.{n}g" % float(x))  # noqa: E731


# ── exact:40 位精度 ───────────────────────────────────────────────────────
class Exact:
    """一个市场:利率、期限和一条 SABR 微笑;25Δ 用远期 delta,ATM 用零 delta 跨式"""

    def __init__(self, S, rd, rf, T, alpha, rho, nu):
        self.S, self.rd, self.rf, self.T = map(mpf, (S, rd, rf, T))
        self.F = self.S * exp((self.rd - self.rf) * self.T)
        self.vol = lambda K: hagan(self.F, K, self.T, alpha, 1, rho, nu)
        d1 = lambda K, s: log(self.F / K) / (s * sqrt(self.T)) + s * sqrt(self.T) / 2  # noqa: E731
        w = mpf(alpha) * sqrt(self.T)
        ks = [findroot(lambda K, t=t, u=u: N(u * d1(K, self.vol(K))) - t, (self.F * exp(u * z * w), self.F * exp(u * (z + 0.05) * w)))
              for t, u, z in ((mpf(1) / 4, -1, mpf("0.67")), (mpf(1) / 2, 1, 0), (mpf(1) / 4, 1, mpf("0.67")))]
        self.legs = [(label, cp, K, self.vol(K)) for (label, cp), K in zip((("25ΔP", "put"), ("ATM", "call"), ("25ΔC", "call")), ks)]
        self.atm = self.legs[1][3]
        self.df = {"dom": exp(-self.rd * self.T), "for": self.S * exp(-self.rf * self.T)}
        self.carry = (self.rd - self.rf) * sqrt(self.T) / self.atm  # 远期离现价几个标准差

    # 单一波动率:(S, σ) 的函数
    def van(self, cp, K, S, s):
        return vanilla(cp, S, K, self.rd, self.rf, s, self.T)

    def dig(self, cp, K, ccy, S, s):
        v, w = s * sqrt(self.T), 1 if cp == "call" else -1
        d2 = log(S / K) / v + (self.rd - self.rf) * self.T / v - v / 2
        return exp(-self.rd * self.T) * N(w * d2) if ccy == "dom" else S * exp(-self.rf * self.T) * N(w * (d2 + v))

    def region(self, a, k, lo, hi, ud, B, S, s, T=None):
        """E[(a·S_T + k)·1(lo<S_T<hi)·1(没碰过 B)] 的现值,反射原理;B 为空就是没有障碍"""
        T = T or self.T
        nu, v = self.rd - self.rf - s * s / 2, s * sqrt(T)
        lo, hi = log(lo / S) if lo else -inf, log(hi / S) if hi else inf
        if B:
            b = log(B / S)
            lo, hi = (max(lo, b), hi) if ud == "down" else (lo, min(hi, b))
        if lo >= hi:
            return mpf(0)
        cdf = lambda z, m: mpf(0) if z == -inf else mpf(1) if z == inf else N((z - m) / v)  # noqa: E731
        part = lambda m: a * S * exp(m + v * v / 2) * (cdf(hi, m + v * v) - cdf(lo, m + v * v)) + k * (cdf(hi, m) - cdf(lo, m))  # noqa: E731
        m = nu * T
        return exp(-self.rd * T) * (part(m) - (exp(2 * nu * b / (s * s)) * part(m + 2 * b) if B else 0))

    def knock_out(self, cp, ud, K, B, S, s):
        return self.region(1, -K, K, None, ud, B, S, s) if cp == "call" else self.region(-1, K, None, K, ud, B, S, s)

    def no_touch(self, ud, B, ccy, S, s):
        return self.region(0, 1, None, None, ud, B, S, s) if ccy == "dom" else self.region(1, 0, None, None, ud, B, S, s)

    def stay(self, ud, B, obs, S, s):
        """每次都没越界、到期付 1。离散监控按逐次积分,不再用 BGK 近似"""
        safe = (B, None) if ud == "down" else (None, B)
        if obs == 1:
            return self.region(0, 1, *safe, ud, None, S, s)
        return mpf(discrete("call" if ud == "down" else "put", ud, float(S), float(B), float(B), float(self.rd), float(self.rf), float(s), float(self.T), int(obs))[1])

    def watched(self, cp, ud, K, B, obs, S, s):
        """敲出价。离散监控按逐次积分"""
        if obs == 1:
            w = 1 if cp == "call" else -1
            lo, hi = (K, None) if cp == "call" else (None, K)
            lo, hi = (max(lo or B, B), hi) if ud == "down" else (lo, min(hi or B, B))
            return self.region(w, -w * K, lo, hi, ud, None, S, s) if not (lo and hi and lo >= hi) else mpf(0)
        return mpf(discrete(cp, ud, float(S), float(K), float(B), float(self.rd), float(self.rf), float(s), float(self.T), int(obs))[0])

    def before(self, ud, B, obs, S, s):
        """到期那一眼之前都没越界的概率"""
        if obs <= 1:
            return mpf(1)
        T = self.T * (obs - 1) / obs
        stay = discrete("call" if ud == "down" else "put", ud, float(S), float(B), float(B), float(self.rd), float(self.rf), float(s), float(T), int(obs - 1))[1]
        return mpf(stay) * exp(self.rd * T)

    def no_touch2(self, L, U, ccy, S, s):
        nu, Z, x = self.rd - self.rf + (s * s / 2 if ccy == "for" else -s * s / 2), log(U / L), log(S / L)
        k, tot, j = nu / (s * s), mpf(0), 1
        while True:
            w = j * pi / Z
            decay = exp(-(w * s) ** 2 * self.T / 2)
            tot += 2 / Z * sin(w * x) * w * (1 - (-1) ** j * exp(k * Z)) / (k * k + w * w) * decay
            if decay < mpf(10) ** -36:
                break
            j += 1
        scale = exp(-self.rd * self.T) if ccy == "dom" else S * exp(-self.rf * self.T)
        return scale * exp(-k * x - (k * s) ** 2 * self.T / 2) * tot

    # 微笑上的欧式价
    def svan(self, cp, K):
        return self.van(cp, K, self.S, self.vol(K))

    def sdig(self, cp, K, ccy):
        cash = -diff(lambda k: self.svan("call", k), K)
        call = cash if ccy == "dom" else self.svan("call", K) + K * cash
        return call if cp == "call" else self.df[ccy] - call

    # vanna-volga
    def hedge(self, f, fd=False):
        """配平 f 的 vega、vanna、volga 的三只香草。逐次积分是双精度,改用固定步长差分,免得高精度微分把网格撑爆"""
        if fd:
            v = self.atm * sqrt(self.T)
            hS, hs = min(self.S * mpf("1e-3"), mpf("0.02") * v * self.S), mpf("0.01") * self.atm
            d1 = lambda fun, e: (8 * (fun(e) - fun(-e)) - (fun(2 * e) - fun(-2 * e))) / (12 * e)  # noqa: E731
            def g(h):
                vega_at = lambda s: d1(lambda e: h(s, self.atm + e), hs)  # noqa: E731
                return [
                    vega_at(self.S),
                    d1(lambda e: vega_at(self.S + e), hS),
                    (16 * (h(self.S, self.atm + hs) + h(self.S, self.atm - hs)) - h(self.S, self.atm + 2 * hs) - h(self.S, self.atm - 2 * hs) - 30 * h(self.S, self.atm)) / (12 * hs * hs),
                ]
        else:
            g = lambda h: [diff(lambda s: h(self.S, s), self.atm), diff(h, (self.S, self.atm), (1, 1)), diff(lambda s: h(self.S, s), self.atm, 2)]  # noqa: E731
        cols = [g(lambda S, s, cp=cp, K=K: self.van(cp, K, S, s)) for _, cp, K, _ in self.legs]
        return lu_solve(matrix([[cols[j][i] for j in range(3)] for i in range(3)]), matrix(g(f)))

    def keep(self, ud):
        """远期背着障碍走时,vanna-volga 那部分按 1/(1+carry²) 打折"""
        return 1 / (1 + self.carry ** 2) if (ud == "up") == (self.carry < 0) else mpf(1)

    def corrected(self, ko, end, end_smile, weight, keep, fd=False):
        """ko、end:单一波动率的敲出价和它的到期支付;end_smile:到期支付在微笑上的价格"""
        q = self.hedge(lambda S, s: end(S, s) - ko(S, s), fd)
        cost = sum(q[i] * (self.van(cp, K, self.S, vol) - self.van(cp, K, self.S, self.atm)) for i, (_, cp, K, vol) in enumerate(self.legs))
        flat = ko(self.S, self.atm)
        return dict(flat=flat, price=flat + weight * (end_smile - end(self.S, self.atm) - keep * cost), weight=weight, end=end_smile)

    @staticmethod
    def bounded(*legs):
        """价格要在 0 和到期支付之间;看涨、看跌成对时挪同样多"""
        move = min(max(0, *(-x["price"] for x in legs)), *(x["end"] - x["price"] for x in legs)) if len(legs) > 1 else 0
        return [dict({k: v for k, v in x.items() if k != "end"}, price=max(min(x["price"] + move, x["end"]), mpf(0))) for x in legs]

    def weight(self, ud, B, obs):
        """全程没碰到障碍的概率;离散监控时不算到期那一眼"""
        if not obs:
            return self.no_touch(ud, B, "dom", self.S, self.atm) / self.df["dom"]
        return self.before(ud, B, obs, self.S, self.atm)

    def price_no_touch(self, H, ccy, obs=0):
        H = mpf(H)
        ud, cp = ("up", "put") if H > self.S else ("down", "call")
        flat = (lambda S, s: self.stay(ud, H, obs, S, s)) if obs else (lambda S, s: self.no_touch(ud, H, ccy, S, s))
        return self.bounded(self.corrected(flat, lambda S, s: self.dig(cp, H, ccy, S, s), self.sdig(cp, H, ccy), self.weight(ud, H, obs), self.keep(ud), obs > 1))[0]

    def price_no_touch2(self, L, U, ccy):
        """双边:另外夹在两个单边给出的上下限之间,P(都没碰) ≥ 1 − P(碰下边) − P(碰上边)"""
        L, U = mpf(L), mpf(U)
        x = self.bounded(self.corrected(
            lambda S, s: self.no_touch2(L, U, ccy, S, s), lambda S, s: self.dig("call", L, ccy, S, s) - self.dig("call", U, ccy, S, s),
            self.sdig("call", L, ccy) - self.sdig("call", U, ccy), self.no_touch2(L, U, "dom", self.S, self.atm) / self.df["dom"], 1))[0]
        a, b = (self.price_no_touch(H, ccy)["price"] for H in (L, U))
        return dict(x, price=min(max(x["price"], a + b - self.df[ccy]), a, b))

    def knock_out_raw(self, cp, ud, K, B, obs):
        inside = (cp == "call") == (ud == "down")  # 普通敲出:障碍在虚值一侧
        beyond = K >= B if cp == "call" else K <= B

        def end(van, dig):
            tail = van(cp, B) + abs(B - K) * dig(cp, B)
            return (van(cp, K) if beyond else tail) if inside else (mpf(0) if beyond else van(cp, K) - tail)

        ko = lambda S, s: self.watched(cp, ud, K, B, obs, S, s) if obs else self.knock_out(cp, ud, K, B, S, s)  # noqa: E731
        r = self.corrected(ko, lambda S, s: end(lambda c, k: self.van(c, k, S, s), lambda c, k: self.dig(c, k, "dom", S, s)),
                           end(self.svan, lambda c, k: self.sdig(c, k, "dom")), self.weight(ud, B, obs), self.keep(ud), obs > 1)
        return dict(r, vanilla=self.svan(cp, K), hedge=list(self.hedge(ko, obs > 1)))

    def price_knock_outs(self, ud, K, B, obs):
        """同一行权价的敲出看涨和敲出看跌"""
        K, B = mpf(K), mpf(B)
        return self.bounded(*(self.knock_out_raw(cp, ud, K, B, obs) for cp in ("call", "put")))


def exact():
    markets, rows = [], []
    for i, (name, a) in enumerate({  # S, rd, rf, T, alpha, rho, nu
        "USDCNH 3M, calls over": (7.2, 0.019, 0.043, 0.25, 0.0545, 0.35, 1.5),
        "USDCNH 1Y, steep": (7.2, 0.019, 0.043, 1, 0.060, 0.5, 1.1),
        "USDJPY 1Y, puts over": (155, 0.005, 0.045, 1, 0.095, -0.4, 0.8),
        "EURUSD 1W": (1.08, 0.045, 0.025, 7 / 365, 0.07, 0.05, 3.0),
        "USDHKD 2Y low vol": (7.78, 0.030, 0.045, 2, 0.011, -0.2, 0.9),
        "negative rates": (0.95, -0.0075, -0.005, 0.5, 0.06, -0.15, 1.1),
        "USDHKD 1Y, wide carry": (7.80, 0.015, 0.043, 1, 0.0105, -0.15, 1.0),
        "USDTRY 6M, wide carry": (40, 0.35, 0.04, 0.5, 0.15, 0.4, 1.2),
    }.items()):
        m = Exact(*a)
        at = lambda z: short(m.S * exp(z * m.atm * sqrt(m.T)))  # noqa: E731
        markets.append(dict(name=name, **dict(zip(("S", "rd", "rf", "T", "alpha", "rho", "nu"), a)), sigma=m.atm, legs=[[x, K, s] for x, _, K, s in m.legs]))
        for ccy in ("dom", "for"):
            for z, obs in ((-1.4, 0), (0.35, 0), (1.1, 0), *(((-1.4, 12), (1.1, 1)) if ccy == "dom" else ())):
                rows.append(dict(m=i, kind="nt", ccy=ccy, H=at(z), obs=obs, **m.price_no_touch(at(z), ccy, obs)))
            rows.append(dict(m=i, kind="dnt", ccy=ccy, L=at(-1.2), U=at(1.5), **m.price_no_touch2(at(-1.2), at(1.5), ccy)))
        for ud, sgn in (("down", -1), ("up", 1)):
            for zb, zk, obs in ((0.9, 1.5, 0), (0.9, 0.2, 63), (1.8, -0.5, 0), (1.8, 0.6, 12), (1.1, 1.6, 3), (0.7, -0.4, 1)):
                B, K = at(sgn * zb), at(sgn * zk)
                for cp, r in zip(("call", "put"), m.price_knock_outs(ud, K, B, obs)):
                    rows.append(dict(m=i, kind="ko", cp=cp, ud=ud, K=K, B=B, obs=obs, **r))
    return dict(markets=markets, rows=rows)


# ── models:Heston 与局部波动率 ────────────────────────────────────────────
CASES = [  # 名称, S, rd, rf, T, (v0, kappa, theta, xi, rho)
    ("EURUSD 6M, symmetric", 1.10, .045, .025, .5, (.0064, 1.5, .0064, .25, .05)),
    ("USDJPY 1Y, puts over", 150., .005, .045, 1., (.0100, 1.5, .0100, .35, -.35)),
    ("USDCNH 1Y, calls over", 7.20, .018, .042, 1., (.0030, 1.5, .0030, .18, .45)),
    ("EURUSD 1M, puts over", 1.10, .045, .025, 1 / 12, (.0064, 3., .0064, .5, -.15)),
    ("USDCNH 3M, steep", 7.20, .018, .042, .25, (.0025, 2., .0025, .28, .5)),
    ("USDCNH 6M, mild", 7.20, .018, .042, .5, (.0030, 2., .0030, .12, .35)),
    ("AUDUSD 3M, puts over", .66, .043, .039, .25, (.0100, 2., .0100, .40, -.3)),
    ("USDJPY 2Y, puts over", 150., .005, .045, 2., (.0100, 1.2, .0110, .28, -.40)),
    # 利差比波动率大:远期离现价 0.7 到 1.5 个标准差
    ("USDCNH 1Y, wide carry", 7.20, .015, .043, 1., (.00155, 1.5, .00155, .122, .25)),
    ("USDHKD 3M, wide carry", 7.80, .015, .043, .25, (.00017, 3., .00017, .11, -.14)),
    ("USDBRL 1Y, wide carry", 5.50, .14, .04, 1., (.023, 1.5, .023, .41, .32)),
    ("USDTRY 6M, wide carry", 40., .35, .04, .5, (.0287, 1.5, .0287, .60, .39)),
]
RANGES = [(.6, .6), (1., 1.), (1.5, 1.5), (2., 2.), (.7, 1.6), (1.6, .7)]  # 双边不触碰:下边、上边离现价几个标准差


def heston_cf(heston, t, panels=200):
    """求积节点 u、权重,ln(S_t/F_t) 的特征函数在 u − i/2 处的值,以及它对期限的导数(由 Riccati 方程直接得到)。
    节点越靠近零越密,一直取到特征函数小于 1e-19 为止"""
    v0, kappa, theta, xi, rho = heston
    top = max(45 * xi / (np.sqrt(1 - rho ** 2) * (v0 + kappa * theta * t)), 9.5 / np.sqrt(min(v0, theta) * t))
    edge = top * np.linspace(0, 1, panels + 1) ** 3
    xg, wg = np.polynomial.legendre.leggauss(16)
    u, w = (edge[:-1, None] + np.diff(edge)[:, None] * (xg + 1) / 2).ravel(), (np.diff(edge)[:, None] * wg / 2).ravel()
    z = u - .5j
    b, q = kappa - 1j * rho * xi * z, z * z + 1j * z
    d = np.sqrt(b * b + xi * xi * q)
    g, e = (b - d) / (b + d), np.exp(-d * t)
    D = (b - d) / xi ** 2 * (1 - e) / (1 - g * e)
    phi = np.exp(kappa * theta / xi ** 2 * ((b - d) * t - 2 * np.log((1 - g * e) / (1 - g))) + D * v0)
    return u, w, phi, phi * (kappa * theta * D + v0 * (xi ** 2 * D * D / 2 - b * D - q / 2))


def heston_vol(heston, T, x):
    """行权价 F·e^x 的隐含波动率。不用 QuantLib 的 HestonBlackVolSurface:美元港币那种 1% 的波动率上它会差 1 bp 以上"""
    from scipy.optimize import brentq
    from scipy.stats import norm
    u, w, phi, _ = heston_cf(heston, T)
    call = 1 - np.exp(x / 2) / np.pi * np.sum((np.exp(-1j * u * x) * phi).real / (u * u + .25) * w)  # 以远期价为 1
    return brentq(lambda s: norm.cdf(-x / s + s / 2) - np.exp(x) * norm.cdf(-x / s - s / 2) - call, 1e-6, 3, xtol=1e-14) / np.sqrt(T)


def local_vol(heston, T, nt=100, nz=481, reach=7.0, dense=.6):
    """局部方差 = 给定即期时瞬时方差的条件期望,由特征函数直接积分(Dupire 公式的分子分母),不对隐含波动率求差分。
    波动率的波动率很大时,方差常常贴着零走,局部波动率在远期附近有个很窄的坑,所以坐标 z = ln(K/F)/√(θt) 的节点在零附近加密"""
    theta = heston[2]
    zs = dense * np.sinh(np.linspace(-1, 1, nz) * np.arcsinh(reach / dense))
    ss = np.linspace(.03, 1, nt) * np.sqrt(T)  # 时间按 √t 等距
    rows = []
    for s in ss:
        u, w, phi, phi_t = heston_cf(heston, s * s)
        wave = np.exp(-1j * np.outer(zs * np.sqrt(theta) * s, u))
        num, den = -(wave @ (phi_t / (u * u + .25) * w)).real, (wave @ (phi * w)).real
        ok = np.flatnonzero((den > 1e-10 * den.max()) & (num > 0))  # 尾部的密度小到只剩舍入误差,沿用最近的有效值
        rows.append(np.interp(np.arange(nz), ok, 2 * num[ok] / den[ok]))
    rows = np.array(rows)

    def vol(t, y):
        s = max(np.sqrt(t), ss[0])
        i = min(np.searchsorted(ss, s, side="right") - 1, nt - 2)
        a = min((s - ss[i]) / (ss[i + 1] - ss[i]), 1)
        return np.sqrt(np.maximum(np.interp(y / (np.sqrt(theta) * s), zs, (1 - a) * rows[i] + a * rows[i + 1]), 1e-10))
    return vol


def fd_knock_out(vol, S, rd, rf, T, down, up, pays, sd, nx=800, nt=300, wide=8):
    """一维有限差分:障碍正好在网格边界上(没有障碍的一边放得很远),头 4 步全隐式、之后 Crank-Nicolson,一次解多个赔付"""
    from scipy.linalg import solve_banded
    x0 = np.log(down / S) if down else min(-wide * sd, (np.log(up / S) if up else 0) - 3 * sd)
    x = np.linspace(x0, np.log(up / S) if up else max(wide * sd, x0 + 3 * sd), nx + 1)
    h, mid = x[1] - x[0], slice(1, -1)
    at_b, far = [i for i, H in ((0, down), (-1, up)) if H], [i for i, H in ((0, down), (-1, up)) if not H]
    q, wq = np.linspace(-.5, .5, 21), np.ones(21)
    wq[[0, -1]] = .5
    V = np.column_stack([sum(a * g(S * np.exp(x + c * h)) for a, c in zip(wq / wq.sum(), q)) for g in pays])  # 终值按格子取平均,抹平折点
    V[at_b] = 0
    grid = (np.linspace(0, 1, nt + 1) ** 2 * T)[::-1]  # √t 上均匀:靠近今天时局部波动率变化最快
    steps = list(zip(grid[:-1], grid[:-1] - grid[1:], [.5] * nt))
    t0, k0, _ = steps[0]
    for t, k, th in [(t0 - j * k0 / 4, k0 / 4, 1.) for j in range(4)] + steps[1:]:
        v2 = vol(t - k / 2, x - (rd - rf) * (t - k / 2)) ** 2
        a, d = v2 / (2 * h * h), (rd - rf - v2 / 2) / (2 * h)
        lo, di, up = a - d, -2 * a - rd, a + d
        R = V.copy()
        R[mid] += (1 - th) * k * (lo[mid, None] * V[:-2] + di[mid, None] * V[1:-1] + up[mid, None] * V[2:])
        A = np.zeros((3, nx + 1))
        A[1], A[1, mid] = 1, 1 - th * k * di[mid]
        A[0, 2:], A[2, :-2] = -th * k * up[mid], -th * k * lo[mid]
        tau = T - (t - k)
        for i in far:
            R[i] = [g(S * np.exp(x[i] + (rd - rf) * tau)) * np.exp(-rd * tau) for g in pays]
        R[at_b] = 0
        V = solve_banded((1, 1), A, R)
    i = int(np.clip(np.searchsorted(x, 0) - 2, 0, nx - 3))
    X = x[i:i + 4]
    return np.array([np.prod([X[q] / (X[q] - X[p]) for q in range(4) if q != p]) for p in range(4)]) @ V[i:i + 4]


def model_market(i):
    """一个市场:从 Heston 的微笑读出 ATM、RR、BF 报价,再算两个模型的障碍价"""
    import QuantLib as ql
    from scipy.interpolate import CubicSpline
    from scipy.optimize import brentq
    from scipy.stats import norm
    (name, S, rd, rf, T, (v0, kappa, theta, xi, rho)), rows = CASES[i], []
    today, dc, days = ql.Date(25, 12, 2026), ql.Actual365Fixed(), round(365 * T)
    ql.Settings.instance().evaluationDate = today
    T = days / 365
    curve = lambda r: ql.YieldTermStructureHandle(ql.FlatForward(today, r, dc))  # noqa: E731
    heston = ql.HestonModel(ql.HestonProcess(curve(rd), curve(rf), ql.QuoteHandle(ql.SimpleQuote(S)), v0, kappa, theta, xi, rho))
    F, df = S * np.exp((rd - rf) * T), np.exp(-rd * T)
    # ATM 是零 delta 跨式,25Δ 用远期 delta
    xs = np.linspace(-6, 6, 321) * np.sqrt(theta * T)
    spline = CubicSpline(xs, [heston_vol((v0, kappa, theta, xi, rho), T, x) for x in xs])
    delta = lambda x: norm.cdf(-x / (spline(x) * np.sqrt(T)) + spline(x) * np.sqrt(T) / 2)  # noqa: E731
    reach = 3 * np.sqrt(theta * T)
    put, atm, call = (float(spline(brentq(lambda x: delta(x) - d, -reach, reach))) for d in (.75, .5, .25))
    sd = atm * np.sqrt(T)
    market = dict(name=name, S=S, rd=rd, rf=rf, T=T, sigma=round(atm, 7), rr25=round(call - put, 7), bf25=round((call + put) / 2 - atm, 7))
    lv = local_vol((v0, kappa, theta, xi, rho), T)
    # 自查:局部波动率解出来的香草要和 Heston 的一样,差到 0.1 bp 波动率就停
    x = np.array([-1.5, -.7, 0, .7, 1.5]) * sd
    d1 = -x / (spline(x) * np.sqrt(T)) + spline(x) * np.sqrt(T) / 2
    calls = df * F * (norm.cdf(d1) - np.exp(x) * norm.cdf(d1 - spline(x) * np.sqrt(T)))
    solved = fd_knock_out(lv, S, rd, rf, T, None, None, [lambda s, K=K: np.maximum(s - K, 0) for K in F * np.exp(x)], sd, nx=2400, wide=14)
    off = max(abs(1e4 * (solved - calls) / (df * F * np.sqrt(T) * norm.pdf(d1))))
    assert off < .1, (name, off)

    engines = [ql.FdHestonBarrierEngine(heston, k, 200, 40) for k in (100, 200)]
    for ud, sgn in (("up", 1), ("down", -1)):
        for b in (.4, .7, 1.2, 1.8, 2.5):
            B = S * np.exp(sgn * b * sd)
            book = [("nt", 0.)] + [(cp, F * np.exp(z * sd)) for cp in ("call", "put") for z in (-1., -.3, .3, 1.)]
            book = [(k, K) for k, K in book if not (k == "call" and ud == "up" and K >= B * .997 or k == "put" and ud == "down" and K <= B * 1.003)]
            pays = [(lambda s: np.ones_like(s)) if k == "nt" else (lambda s, K=K: np.maximum(s - K, 0)) if k == "call" else (lambda s, K=K: np.maximum(K - s, 0)) for k, K in book]
            for (k, K), local in zip(book, fd_knock_out(lv, S, rd, rf, T, *((None, B) if ud == "up" else (B, None)), pays, sd)):
                pay = ql.CashOrNothingPayoff(ql.Option.Call, 1e-6 * S, 1.) if k == "nt" else ql.PlainVanillaPayoff(ql.Option.Call if k == "call" else ql.Option.Put, float(K))
                opt, npv = ql.BarrierOption(ql.Barrier.UpOut if ud == "up" else ql.Barrier.DownOut, float(B), 0., pay, ql.EuropeanExercise(today + days)), []
                for e in engines:
                    opt.setPricingEngine(e)
                    npv.append(opt.NPV())
                rows.append([i, k, ud, short(K, 7), short(B, 7), short(2 * npv[1] - npv[0]), short(local)])  # 时间步长外推
    for down, up in RANGES:
        L, U = float(S * np.exp(-down * sd)), float(S * np.exp(up * sd))
        opt = ql.DoubleBarrierOption(ql.DoubleBarrier.KnockOut, L, U, 0., ql.CashOrNothingPayoff(ql.Option.Call, 1e-6 * S, 1.), ql.EuropeanExercise(today + days))
        npv = []
        for k in (100, 200):  # 区间窄、波动率的波动率大时,默认的分裂格式会发散,这里用全隐式再外推
            opt.setPricingEngine(ql.FdHestonDoubleBarrierEngine(heston, k, 100, 40, 0, ql.FdmSchemeDesc.ImplicitEuler()))
            npv.append(opt.NPV())
        rows.append([i, "dnt", "", short(L, 7), short(U, 7), short(2 * npv[1] - npv[0]), short(fd_knock_out(lv, S, rd, rf, T, L, U, [np.ones_like], sd)[0])])
    print(name, f"ATM {atm:.3%} RR {call - put:.3%} 香草还原最多差 {off:.3f} bp 波动率", len(rows), flush=True)
    return market, rows


def models():
    from concurrent.futures import ProcessPoolExecutor
    with ProcessPoolExecutor(2) as pool:
        markets, rows = zip(*pool.map(model_market, range(len(CASES))))
    return dict(cols=["market", "kind", "ud", "K", "B", "heston", "local"], markets=list(markets), rows=[r for part in rows for r in part])


def main():
    todo = sys.argv[1:] or ["exact", "models"]
    out = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {}
    for part in todo:
        out[part] = {"exact": exact, "models": models}[part]()
    clean = lambda x: ({k: clean(v) for k, v in x.items()} if isinstance(x, dict)  # noqa: E731
                       else [clean(v) for v in x] if isinstance(x, list) else x if isinstance(x, (str, int)) else float(x))
    line = lambda v: ",\n".join("      " + json.dumps(clean(r), ensure_ascii=False) for r in v)  # noqa: E731
    body = lambda p: ",\n".join(f'    "{k}": ' + (json.dumps(v) if k == "cols" else "[\n" + line(v) + "\n    ]") for k, v in p.items())  # noqa: E731
    OUT.write_text("{\n" + ",\n".join(f'  "{k}": {{\n{body(out[k])}\n  }}' for k in ("exact", "models") if k in out) + "\n}\n", encoding="utf-8")
    print({k: len(v["rows"]) for k, v in out.items()}, "->", OUT.name, OUT.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
