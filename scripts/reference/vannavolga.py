#!/usr/bin/env python3
"""vanna-volga 的参考值,写进 src/lib/vannavolga.fixture.json。两部分,都不看 src/lib 的代码:

  exact   同一套拼法用 mpmath 40 位精度重算:希腊字母对即期和波动率直接求导,三元方程组用矩阵解,
          敲出价由反射原理对终值区间积分,双边不触碰用特征函数展开。
  models  两个完整模型的价格,量 vanna-volga 离“真实”有多远。Heston 用 QuantLib 的二维有限差分,
          局部波动率由同一个波动率曲面按 Dupire 公式推出、再解一维有限差分。两个模型的香草价相同,
          障碍价却不同:一个把微笑全归给随机波动率,一个全归给即期水平,市场价通常落在两者之间。

用法:pip install mpmath numpy scipy QuantLib && python3 scripts/reference/vannavolga.py [exact|models]
exact 几秒;models 约 10 分钟(12 个市场逐个算)。
"""
import json
import sys
from pathlib import Path

import numpy as np
from mpmath import diff, exp, findroot, inf, log, lu_solve, matrix, mpf, pi, sin, sqrt, zeta

from generate import N, hagan, vanilla

OUT = Path(__file__).resolve().parents[2] / "src" / "lib" / "vannavolga.fixture.json"
BGK = -zeta(mpf(1) / 2) / sqrt(2 * pi)  # 离散监控的障碍平移常数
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

    def region(self, a, k, lo, hi, ud, B, S, s):
        """E[(a·S_T + k)·1(lo<S_T<hi)·1(没碰过 B)] 的现值,反射原理"""
        nu, v, b = self.rd - self.rf - s * s / 2, s * sqrt(self.T), log(B / S)
        lo, hi = log(lo / S) if lo else -inf, log(hi / S) if hi else inf
        lo, hi = (max(lo, b), hi) if ud == "down" else (lo, min(hi, b))
        if lo >= hi:
            return mpf(0)
        cdf = lambda z, m: mpf(0) if z == -inf else mpf(1) if z == inf else N((z - m) / v)  # noqa: E731
        part = lambda m: a * S * exp(m + v * v / 2) * (cdf(hi, m + v * v) - cdf(lo, m + v * v)) + k * (cdf(hi, m) - cdf(lo, m))  # noqa: E731
        m = nu * self.T
        return exp(-self.rd * self.T) * (part(m) - exp(2 * nu * b / (s * s)) * part(m + 2 * b))

    def knock_out(self, cp, ud, K, B, S, s):
        return self.region(1, -K, K, None, ud, B, S, s) if cp == "call" else self.region(-1, K, None, K, ud, B, S, s)

    def no_touch(self, ud, B, ccy, S, s):
        return self.region(0, 1, None, None, ud, B, S, s) if ccy == "dom" else self.region(1, 0, None, None, ud, B, S, s)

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
    def hedge(self, f):
        """配平 f 的 vega、vanna、volga 的三只香草"""
        g = lambda h: [diff(lambda s: h(self.S, s), self.atm), diff(h, (self.S, self.atm), (1, 1)), diff(lambda s: h(self.S, s), self.atm, 2)]  # noqa: E731
        cols = [g(lambda S, s, cp=cp, K=K: self.van(cp, K, S, s)) for _, cp, K, _ in self.legs]
        return lu_solve(matrix([[cols[j][i] for j in range(3)] for i in range(3)]), matrix(g(f)))

    def keep(self, ud):
        """远期背着障碍走时,vanna-volga 那部分按 1/(1+carry²) 打折"""
        return 1 / (1 + self.carry ** 2) if (ud == "up") == (self.carry < 0) else mpf(1)

    def corrected(self, ko, end, end_smile, weight, keep):
        """ko、end:单一波动率的敲出价和它的到期支付;end_smile:到期支付在微笑上的价格"""
        q = self.hedge(lambda S, s: end(S, s) - ko(S, s))
        cost = sum(q[i] * (self.van(cp, K, self.S, vol) - self.van(cp, K, self.S, self.atm)) for i, (_, cp, K, vol) in enumerate(self.legs))
        flat = ko(self.S, self.atm)
        return dict(flat=flat, price=flat + weight * (end_smile - end(self.S, self.atm) - keep * cost), weight=weight, end=end_smile)

    @staticmethod
    def bounded(*legs):
        """价格要在 0 和到期支付之间;看涨、看跌成对时挪同样多"""
        move = min(max(0, *(-x["price"] for x in legs)), *(x["end"] - x["price"] for x in legs)) if len(legs) > 1 else 0
        return [dict({k: v for k, v in x.items() if k != "end"}, price=max(min(x["price"] + move, x["end"]), mpf(0))) for x in legs]

    def stay(self, ud, B):
        return self.no_touch(ud, B, "dom", self.S, self.atm) / self.df["dom"]

    def price_no_touch(self, H, ccy):
        H = mpf(H)
        ud, cp = ("up", "put") if H > self.S else ("down", "call")
        return self.bounded(self.corrected(lambda S, s: self.no_touch(ud, H, ccy, S, s), lambda S, s: self.dig(cp, H, ccy, S, s), self.sdig(cp, H, ccy), self.stay(ud, H), self.keep(ud)))[0]

    def price_no_touch2(self, L, U, ccy):
        """双边:另外夹在两个单边给出的上下限之间,P(都没碰) ≥ 1 − P(碰下边) − P(碰上边)"""
        L, U = mpf(L), mpf(U)
        x = self.bounded(self.corrected(
            lambda S, s: self.no_touch2(L, U, ccy, S, s), lambda S, s: self.dig("call", L, ccy, S, s) - self.dig("call", U, ccy, S, s),
            self.sdig("call", L, ccy) - self.sdig("call", U, ccy), self.no_touch2(L, U, "dom", self.S, self.atm) / self.df["dom"], 1))[0]
        a, b = (self.price_no_touch(H, ccy)["price"] for H in (L, U))
        return dict(x, price=min(max(x["price"], a + b - self.df[ccy]), a, b))

    def knock_out_raw(self, cp, ud, K, at):
        inside = (cp == "call") == (ud == "down")  # 普通敲出:障碍在虚值一侧
        beyond = K >= at(self.atm) if cp == "call" else K <= at(self.atm)

        def end(van, dig, b):
            tail = van(cp, b) + abs(b - K) * dig(cp, b)
            return (van(cp, K) if beyond else tail) if inside else (mpf(0) if beyond else van(cp, K) - tail)

        ko = lambda S, s: self.knock_out(cp, ud, K, at(s), S, s)  # noqa: E731
        r = self.corrected(ko, lambda S, s: end(lambda c, k: self.van(c, k, S, s), lambda c, k: self.dig(c, k, "dom", S, s), at(s)),
                           end(self.svan, lambda c, k: self.sdig(c, k, "dom"), at(self.atm)), self.stay(ud, at(self.atm)), self.keep(ud))
        return dict(r, vanilla=self.svan(cp, K), hedge=list(self.hedge(ko)))

    def price_knock_outs(self, ud, K, B, obs):
        """同一行权价的敲出看涨和敲出看跌"""
        K, B = mpf(K), mpf(B)
        at = lambda s: B * exp((1 if ud == "up" else -1) * BGK * s * sqrt(self.T / obs)) if obs else B  # noqa: E731
        return self.bounded(*(self.knock_out_raw(cp, ud, K, at) for cp in ("call", "put")))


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
            for z in (-1.4, 0.35, 1.1):
                rows.append(dict(m=i, kind="nt", ccy=ccy, H=at(z), **m.price_no_touch(at(z), ccy)))
            rows.append(dict(m=i, kind="dnt", ccy=ccy, L=at(-1.2), U=at(1.5), **m.price_no_touch2(at(-1.2), at(1.5), ccy)))
        for ud, sgn in (("down", -1), ("up", 1)):
            for zb, zk, obs in ((0.9, 1.5, 0), (0.9, 0.2, 63), (1.8, -0.5, 0), (1.8, 0.6, 12)):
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


def local_vol(black, drift, T, scale, nt=70, nx=121, reach=8.0):
    """Dupire 公式(Gatheral 的总方差写法)。坐标 z = ln(K/F)/(scale·√t),节点跟着期限展开"""
    from scipy.interpolate import RectBivariateSpline
    ts, zs = np.linspace(np.sqrt(.005 * T), np.sqrt(1.02 * T), nt) ** 2, np.linspace(-reach, reach, nx)
    rate = np.array([[black(t, drift * t + z * scale * np.sqrt(t)) ** 2 for z in zs] for t in ts])
    f = RectBivariateSpline(np.log(ts), zs, rate, kx=3, ky=3)

    def vol(t, y):
        t = max(t, ts[0])
        s = scale * np.sqrt(t)
        z = np.clip(y / s, -reach, reach)
        g = lambda i, j: f.ev(np.full_like(z, np.log(t)), z, dx=i, dy=j)  # noqa: E731
        r, rz = g(0, 0), g(0, 1)
        w, w_t, w_y, w_yy = r * t, r + g(1, 0) - z * rz / 2, rz * t / s, g(0, 2) * t / s ** 2
        dens = 1 - y / w * w_y + (-.25 - 1 / w + (y / w) ** 2) * w_y ** 2 / 4 + w_yy / 2
        return np.sqrt(np.clip(w_t / np.maximum(dens, 1e-3), 1e-5, 1.))
    return vol


def fd_knock_out(vol, S, rd, rf, T, down, up, pays, sd, nx=800, nt=300, wide=8):
    """一维有限差分:障碍正好在网格边界上(只有一边时另一边放得很远),头 4 步全隐式、之后 Crank-Nicolson,一次解多个赔付"""
    from scipy.linalg import solve_banded
    x0 = np.log(down / S) if down else min(-wide * sd, np.log(up / S) - 3 * sd)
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


def models():
    import QuantLib as ql
    from scipy.interpolate import CubicSpline
    from scipy.optimize import brentq
    from scipy.stats import norm
    markets, rows = [], []
    for i, (name, S, rd, rf, T, (v0, kappa, theta, xi, rho)) in enumerate(CASES):
        today, dc, days = ql.Date(25, 12, 2026), ql.Actual365Fixed(), round(365 * T)
        ql.Settings.instance().evaluationDate = today
        T = days / 365
        curve = lambda r: ql.YieldTermStructureHandle(ql.FlatForward(today, r, dc))  # noqa: E731
        heston = ql.HestonModel(ql.HestonProcess(curve(rd), curve(rf), ql.QuoteHandle(ql.SimpleQuote(S)), v0, kappa, theta, xi, rho))
        surf = ql.HestonBlackVolSurface(ql.HestonModelHandle(heston))
        F = S * np.exp((rd - rf) * T)
        # 从 Heston 的微笑上读出 ATM(零 delta 跨式)和 25Δ(远期 delta)报价
        xs = np.linspace(-6, 6, 161) * np.sqrt(theta * T)
        spline = CubicSpline(xs, [surf.blackVol(T, float(F * np.exp(x)), True) for x in xs])
        delta = lambda x: norm.cdf(-x / (spline(x) * np.sqrt(T)) + spline(x) * np.sqrt(T) / 2)  # noqa: E731
        reach = 3 * np.sqrt(theta * T)
        put, atm, call = (float(spline(brentq(lambda x: delta(x) - d, -reach, reach))) for d in (.75, .5, .25))
        sd = atm * np.sqrt(T)
        markets.append(dict(name=name, S=S, rd=rd, rf=rf, T=T, sigma=round(atm, 7), rr25=round(call - put, 7), bf25=round((call + put) / 2 - atm, 7)))
        lv = local_vol(lambda t, x: surf.blackVol(float(t), float(S * np.exp(x)), True), rd - rf, T, np.sqrt(theta))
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
        print(name, f"ATM {atm:.3%} RR {call - put:.3%}", sum(r[0] == i for r in rows), flush=True)
    return dict(cols=["market", "kind", "ud", "K", "B", "heston", "local"], markets=markets, rows=rows)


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
