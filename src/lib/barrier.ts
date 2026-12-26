/** 障碍期权:连续监控用闭式解(反射/镜像法),离散监控逐次积分,观察很密时用 BGK 平移再补一阶。
 *  敲出 = 香草 − (B/S)^{2λ−2}·镜像香草 ; in–out 平价 ; BGK 平移。
 *  实现采用 Reiner–Rubinstein 标准分解(A/B/C/D 块 + rebate 的 E/F 块),支持 8 种(上下 × 敲入/敲出 × call/put)。
 *  敲入和敲出各走各的分解,不互相用平价倒推;否则“KI+KO=香草”只是恒真式,查不出错。
 */
import { expPhi, gauss, phi, Phi } from "./norm";
import { gk, gkPrice, fwd, type CP } from "./gk";
import { cashDigital, oneTouch, noTouch, type PayCcy } from "./digital";

export type InOut = "out" | "in";
export type UpDown = "down" | "up";

export interface BarrierCtx {
  S: number; K: number; B: number; rd: number; rf: number; sigma: number; T: number;
  /** 返还金(本币,每 1 外币名义):敲出时触碰即付;敲入时到期仍未敲入才付 */
  rebate?: number;
}

function blocks({ S, K, B, rd, rf, sigma, T }: BarrierCtx, cp: CP, eta: 1 | -1) {
  // eta: down=+1, up=−1 ; w: call=+1, put=−1
  const w = cp === "call" ? 1 : -1;
  const v = sigma * Math.sqrt(T);
  const lam = (rd - rf) / (sigma * sigma) + 0.5; // = (rd−rf+σ²/2)/σ² ,即手册的 λ
  const pvS = S * Math.exp(-rf * T), pvK = K * Math.exp(-rd * T);
  const h = Math.log(B / S), k = Math.log(S / K);
  // 镜像块带 (B/S)^{2λ} 与 (B/S)^{2λ−2} 两个幂;和尾部概率合并取指数,低波动时才不会 Infinity·0
  const block = (s: 1 | -1, d: number, g: number) =>
    w * (pvS * expPhi(2 * lam * h * g, s * d) - pvK * expPhi((2 * lam - 2) * h * g, s * (d - v)));
  const W = w as 1 | -1;
  return {
    A: block(W, k / v + lam * v, 0),
    B: block(W, -h / v + lam * v, 0),
    C: block(eta, (2 * h + k) / v + lam * v, 1),
    D: block(eta, h / v + lam * v, 1),
  };
}

const touched = (ud: UpDown, S: number, B: number) => (ud === "down" ? S <= B : S >= B);
/** 有输入缺失就整体返回 NaN。不能指望它自己传播:反向敲出的“恒为 0”分支、K 与 B 的比较都会把 NaN 吞掉 */
const missing = (c: BarrierCtx) => Number.isNaN(c.S + c.K + c.B + c.rd + c.rf + c.sigma + c.T + (c.rebate ?? 0));

/** σ√T = 0:路径确定(S 单调走到 F),只需看途中是否越过 B */
function degenerate(cp: CP, ud: UpDown, io: InOut, c: BarrierCtx): number {
  const hit = touched(ud, fwd(c.S, c.rd, c.rf, Math.max(c.T, 0)), c.B);
  if (io === "in") return hit ? gkPrice(cp, c) : (c.rebate ?? 0) * Math.exp(-c.rd * Math.max(c.T, 0));
  return hit ? (c.rebate ?? 0) * oneTouch(c.S, c.B, c.rd, c.rf, 0, c.T, "hit") : gkPrice(cp, c);
}

/** 敲入期权:Reiner–Rubinstein 分解 */
export function knockIn(cp: CP, ud: UpDown, c: BarrierCtx): number {
  if (missing(c)) return NaN;
  if (touched(ud, c.S, c.B)) return gkPrice(cp, c); // 已触碰=香草
  if (c.sigma * Math.sqrt(c.T) === 0) return degenerate(cp, ud, "in", c);
  const x = blocks(c, cp, ud === "down" ? 1 : -1);
  const hiK = c.K > c.B;
  const px = cp === "call"
    ? (ud === "down" ? (hiK ? x.C : x.A - x.B + x.D) : (hiK ? x.A : x.B - x.C + x.D))
    : (ud === "up" ? (hiK ? x.A - x.B + x.D : x.C) : (hiK ? x.B - x.C + x.D : x.A));
  const reb = c.rebate ? c.rebate * noTouch(c.S, c.B, c.rd, c.rf, c.sigma, c.T) : 0;
  return Math.max(px, 0) + reb;
}

/** 敲出期权:Reiner–Rubinstein 分解 */
export function knockOut(cp: CP, ud: UpDown, c: BarrierCtx): number {
  if (missing(c)) return NaN;
  if (touched(ud, c.S, c.B)) return c.rebate ?? 0; // 已敲出:只剩返还金
  if (c.sigma * Math.sqrt(c.T) === 0) return degenerate(cp, ud, "out", c);
  const x = blocks(c, cp, ud === "down" ? 1 : -1);
  const hiK = c.K > c.B;
  const px = cp === "call"
    ? (ud === "down" ? (hiK ? x.A - x.C : x.B - x.D) : (hiK ? 0 : x.A - x.B + x.C - x.D))
    : (ud === "up" ? (hiK ? x.B - x.D : x.A - x.C) : (hiK ? x.A - x.B + x.C - x.D : 0));
  const reb = c.rebate ? c.rebate * oneTouch(c.S, c.B, c.rd, c.rf, c.sigma, c.T, "hit") : 0;
  return Math.max(px, 0) + reb; // 只抹掉 1e-17 量级的舍入负数
}

/** −ζ(1/2)/√(2π):BGK 修正常数 */
export const BGK_BETA = 0.5825971579390106;

const bgkFactor = (sigma: number, T: number, m: number) => Math.exp(BGK_BETA * sigma * Math.sqrt(T / Math.max(m, 1)));
/** BGK 离散监控修正:把 B 沿“远离现价”方向平移 exp(±0.5826·σ√Δt)。给了方向就按方向移,现价越过障碍时也不会移反 */
export const bgkAdjustedBarrier = (B: number, S: number, sigma: number, T: number, mObs: number, ud?: UpDown): number =>
  (ud ? ud === "down" : B < S) ? B / bgkFactor(sigma, T, mObs) : B * bgkFactor(sigma, T, mObs);

/** 欧式价格的两个零件:香草和到期数字 */
export interface Book { van: (cp: CP, K: number) => number; dig: (cp: CP, K: number, ccy: PayCcy) => number }
/** 向下障碍的看涨、向上障碍的看跌是普通敲出(障碍在虚值一侧),另外两种是反向敲出 */
const regular = (cp: CP, ud: UpDown) => (cp === "call") === (ud === "down");
/** 敲出期权的到期支付,只算障碍安全一侧,拆成香草和到期数字 */
export function payoffAtExpiry(b: Book, cp: CP, ud: UpDown, K: number, B: number): number {
  const beyond = cp === "call" ? K >= B : K <= B, gap = Math.abs(B - K); // 行权价在障碍的实值一侧
  if (regular(cp, ud)) return beyond ? b.van(cp, K) : b.van(cp, B) + gap * b.dig(cp, B, "dom");
  return beyond ? 0 : b.van(cp, K) - b.van(cp, B) - gap * b.dig(cp, B, "dom");
}

/** 离散监控的零件:stay 每次观察都没越界、到期付 1;hit 第一次观察到越界当时付 1;out 敲出价,不含返还金;before 到期那一眼之前都没越界的概率 */
export interface Watched { stay: number; hit: number; out: number; before: number }
/** 看这么多次以内逐次积分,没有近似误差。再密就用 BGK 修正;每个间隔的漂移超过 0.08 个标准差时修正不准,放宽到 366 次仍逐次积分 */
export const EXACT_LOOKS = 64;
const DRIFTY = 0.08, MOST_LOOKS = 366;
type Terms = Omit<BarrierCtx, "S" | "rebate">;
const clip01 = (x: number) => Math.min(1, Math.max(0, x));
/** 这一组观察次数是否走逐次积分。页面用它决定还要不要提示 BGK 在障碍附近不准 */
export function discreteExact(rd: number, rf: number, sigma: number, T: number, looks: number): boolean {
  const m = Math.max(1, Math.round(looks)), dt = T / m, sd = sigma * Math.sqrt(dt);
  return sd > 0 && m <= ((Math.abs(rd - rf - (sigma * sigma) / 2) * dt) / sd > DRIFTY ? MOST_LOOKS : EXACT_LOOKS);
}

/** 逐次积分。每隔 Δt = T/m 看一次,最后一次在到期日。
 *  z 是离障碍还有几个“一次观察间隔的标准差”,没越界时为正;过一个间隔,z 加上漂移 d 再加一个标准正态。
 *  从到期往回推的是“到期之前就有一次越了界”的那部分价值:越界当时,它等于剩余期限的欧式价。最后用欧式价减去它。
 *  返回的函数以即期为自变量,同一组条款换即期不用重推。间隔内漂移太大、网格要很长时返回 null */
function lookByLook(ud: UpDown, { K, B, rd, rf, sigma, T }: Terms, m: number): ((S: number) => Omit<Watched, "out"> & { call: number; put: number }) | null {
  const dt = T / m, sd = sigma * Math.sqrt(dt), side = ud === "up" ? 1 : -1, d = (-side * (rd - rf - (sigma * sigma) / 2) * dt) / sd;
  const reach = 7.5 * Math.sqrt(m - 1) + (m - 1) * Math.max(0, -d); // 比这更远,剩下几次观察里碰不到障碍
  if (!(reach < 160)) return null;
  /** 一段 z 上的求积节点。每个标准差放近 3 个点,误差在 1e-12 以下 */
  const grid = (from: number, len: number) => { const [x, w] = gauss(Math.ceil(2.8 * len) + 6); return { z: x.map((t) => from + len * t), w: w.map((t) => (len * t) / Math.sqrt(2 * Math.PI)) }; };
  const alive = grid(0, m > 1 ? reach : 0), dead = grid(Math.min(d - 8, -1), Math.max(8 - d, 1)), n = alive.z.length;
  /** 即期 x、还剩 t 年时的欧式价:到期支付的看涨、看跌,到期没越界付 1 */
  const european = (x: number, t: number): [number, number, number] => {
    const c = { S: x, rd, rf, sigma, T: t }, book: Book = { van: (cp, k) => gkPrice(cp, { ...c, K: k }), dig: (cp, k) => cashDigital(cp, { ...c, K: k }) };
    return [payoffAtExpiry(book, "call", ud, K, B), payoffAtExpiry(book, "put", ud, K, B), cashDigital(ud === "down" ? "call" : "put", { ...c, K: B })];
  };
  /** 第 i 次观察落在越界一侧各点上时的五种价值:三种欧式价,再加“越界当时付 1”和“越界的概率”这两个 1 */
  const crossed = (z: Float64Array, i: number) => Array.from(z, (y) => [...european(B * Math.exp(-side * sd * y), T - i * dt), 1, 1]);
  const q = Math.exp(-rd * dt), disc = [q, q, q, q, 1]; // 概率不贴现
  /** 从 z 走一个间隔,落到一段节点上的概率;离落点中心 8.5 个标准差以外的忽略 */
  const land = (z: number, to: typeof dead) => {
    const from = Math.max(to.z.findIndex((y) => y > z + d - 8.5), 0), end = to.z.findIndex((y) => y > z + d + 8.5);
    return { from, p: to.w.slice(from, end < 0 ? undefined : end).map((w, j) => w * Math.exp(-0.5 * (to.z[from + j] - z - d) ** 2)) };
  };
  /** 走这一步之后五种价值各值多少:u 是没越界时各节点的价值,v 是越界时的 */
  const step = (a: ReturnType<typeof land>, u: Float64Array[], b: ReturnType<typeof land>, v: number[][]) => disc.map((q1, c) => {
    let s = 0;
    for (let j = 0; j < a.p.length; j++) s += a.p[j] * u[c][a.from + j];
    for (let j = 0; j < b.p.length; j++) s += b.p[j] * v[b.from + j][c];
    return q1 * s;
  });
  let u = disc.map(() => new Float64Array(n));
  const go = Array.from(alive.z, (z) => [land(z, alive), land(z, dead)] as const);
  for (let i = m - 1; i > 1; i--) {
    const v = crossed(dead.z, i), next = disc.map(() => new Float64Array(n));
    go.forEach(([a, b], k) => step(a, u, b, v).forEach((x, c) => { next[c][k] = x; }));
    u = next;
  }
  const first = m > 1 ? crossed(dead.z, 1) : [], df = Math.exp(-rd * T);
  return (S) => {
    const z = (side * Math.log(B / S)) / sd, [call, put, stay] = european(S, T), c = z + d;
    // 现价已在障碍外侧、还没到第一个观察日:下一步的落点可能不在原来那段节点里,另铺一段
    const own = m > 1 && z < 0 && c < 8 ? grid(c - 8, Math.min(16, 8 - c)) : null;
    const g = m > 1 ? step(land(z, alive), u, land(z, own ?? dead), own ? crossed(own.z, 1) : first) : [0, 0, 0, 0, 0], before = clip01(1 - g[4]), out = Math.max(stay - g[2], 0);
    return { call: Math.max(call - g[0], 0), put: Math.max(put - g[1], 0), stay: out, before, hit: Math.max(g[3] + df * before - out, 0) };
  };
}
const memo = new Map<string, ReturnType<typeof lookByLook>>();
/** 同一组条款只推一次:差分、画图都是换着即期反复问 */
function exactly(ud: UpDown, c: Terms, m: number) {
  const key = [ud, c.K, c.B, c.rd, c.rf, c.sigma, c.T, m].join();
  let f = memo.get(key);
  if (f === undefined) { if (memo.size >= 40) memo.delete(memo.keys().next().value!); memo.set(key, (f = lookByLook(ud, c, m))); }
  return f;
}

let layer: ((z: number) => number) | null = null;
/** 贴着障碍的那一层。z 是离障碍几个“一次观察间隔的标准差”,每步加一个标准正态,落到 0 以下就出局;U 是这个随机游走的调和函数:
 *  U(z) = ∫₀^∞ φ(y−z)·U(y)dy,远处等于 z + β,在障碍上恰为 1/√2。BGK 等于一律用 z + β,离障碍不到一个间隔时差得多 */
export function nearBarrier(z: number): number {
  if (!layer) {
    const L = 10, [x, w] = gauss(40), y = x.map((t) => t * L), g = (a: number) => phi(a) - (a + BGK_BETA) * Phi(-a);
    // U = z + β + r,r 往远处很快衰减;在节点上解线性方程组(高斯–若尔当消元)
    const M = Array.from(y, (a, i) => [...Array.from(y, (b, j) => (i === j ? 1 : 0) - L * w[j] * phi(b - a)), g(a)]);
    M.forEach((row, i) => M.forEach((to, k) => { if (k !== i) { const f = to[i] / row[i]; for (let c = i; c < to.length; c++) to[c] -= f * row[c]; } }));
    const r = M.map((row, i) => (L * w[i] * row[40]) / row[i]);
    layer = (a) => (a + BGK_BETA) * Phi(a) + phi(a) + r.reduce((sum, v, j) => sum + v * phi(y[j] - a), 0);
  }
  return z > 9 ? z + BGK_BETA : layer(z);
}

/** 每隔 Δt = T/m 看一次,最后一次在到期日。次数不多时逐次积分;更密时用 BGK:障碍外移到 H,再按连续监控算。这样还差一阶,差在时间上:
 *  第一次观察到越界,平均比连续路径碰到 H 晚 Δt/4(Howison–Steinberg 2007,4.2 节给返还金推出的是同一个 1/4),
 *  所以“每次都没越界”相当于到 T + Δt/4 没碰过 H。贴着障碍时再把现价换成 nearBarrier 给出的等效距离。
 *  障碍的方向由 ud 定,S 可以落在障碍外侧:还没到观察日,合约仍有效 */
export function watched(cp: CP, ud: UpDown, { S, K, B, rd, rf, sigma, T }: BarrierCtx, looks: number): Watched {
  const m = Math.max(1, Math.round(looks)), dt = T / m, sd = sigma * Math.sqrt(dt);
  const f = discreteExact(rd, rf, sigma, T, m) ? exactly(ud, { K, B, rd, rf, sigma, T }, m) : null;
  if (f) { const { stay, hit, before, [cp]: out } = f(S); return { stay, hit, before, out }; }
  const side = ud === "up" ? 1 : -1, H = B * Math.exp(side * BGK_BETA * sd), s = H * Math.exp(-side * sd * nearBarrier((side * Math.log(B / S)) / sd)), later = Math.exp((-rd * dt) / 4);
  if (touched(ud, s, H)) return { stay: 0, hit: later, out: 0, before: 0 };
  const clear = (t: number) => noTouch(s, H, rd, rf, sigma, t) * Math.exp(rd * t), df = Math.exp(-rd * T), stay = df * clear(T + dt / 4);
  const parts: Book = { van: (x, k) => knockOut(x, ud, { S: s, K: k, B: H, rd, rf, sigma, T }), dig: () => (regular(cp, ud) ? stay : df * clear(T) - stay) };
  return { stay, out: Math.max(payoffAtExpiry(parts, cp, ud, K, B), 0), before: clear(T - 0.75 * dt), hit: oneTouch(s, H, rd, rf, sigma, T + dt / 4, "hit") * later };
}
/** 离散监控的价格。敲入 = 香草 − 敲出 */
export function discretePrice(cp: CP, ud: UpDown, io: InOut, c: BarrierCtx, m: number): number {
  const w = watched(cp, ud, c, m), rebate = c.rebate ?? 0;
  return io === "out" ? w.out + rebate * w.hit : Math.max(gkPrice(cp, c) - w.out, 0) + rebate * w.stay;
}

export function barrierPrice(
  cp: CP, ud: UpDown, io: InOut, c: BarrierCtx,
  discreteObs?: number, // 传入观察次数则按离散监控算
): number {
  if (discreteObs && discreteObs > 0 && !missing(c) && c.sigma * Math.sqrt(c.T) > 0) return discretePrice(cp, ud, io, c, discreteObs); // 现价越过了障碍也照算:没到观察日还不算触碰
  return io === "in" ? knockIn(cp, ud, c) : knockOut(cp, ud, c);
}

export interface BarrierGreeks { price: number; delta: number; gamma: number; vegaPct: number; }

/** 差分希腊字母。即期步长取 S 的万分之一,不超过一个标准差的 2%,也不超过漂移与波动相当的那段距离 σ²/|rd−rf| 的 0.5%(利差比波动率大得多时,
 *  障碍附近的价格就在这么窄的一段里变完);差分点越过障碍会把“已敲出”的价格混进来,离障碍太近时步长缩到距离的一半 */
export function barrierGreeks(cp: CP, ud: UpDown, io: InOut, c: BarrierCtx, discreteObs?: number): BarrierGreeks {
  if (!discreteObs && touched(ud, c.S, c.B)) { // 已经触碰:敲出不再有风险,敲入就是香草
    const g = gk(cp, c), live = io === "in" ? 1 : 0;
    return { price: barrierPrice(cp, ud, io, c), delta: live * g.deltaSpot, gamma: live && g.gamma, vegaPct: live * g.vegaPct };
  }
  const f = (S: number, sigma = c.sigma) => (discreteObs && c.sigma * Math.sqrt(c.T) > 0 ? discretePrice : barrierPrice)(cp, ud, io, { ...c, S, sigma }, discreteObs!);
  const gap = Math.abs(c.B - c.S); // 离散监控也按原障碍算距离:BGK 外移后的障碍更远,步长会跨过原障碍,贴边时 delta 会偏
  const sd = c.S * c.sigma * Math.sqrt(c.T);
  const drift = (0.005 * c.S * c.sigma * c.sigma) / Math.abs(c.rd - c.rf); // 利差为零时是无穷大,不起作用
  const h = Math.min(c.S * 1e-4, sd > 0 ? 0.02 * sd : Infinity, sd > 0 ? drift : Infinity, gap > 0 ? gap / 2 : Infinity), dv = Math.min(1e-4, c.sigma / 2);
  const p0 = f(c.S), up = f(c.S + h), dn = f(c.S - h);
  return {
    price: p0, delta: (up - dn) / (2 * h), gamma: h < 2e-7 * c.S ? NaN : (up - 2 * p0 + dn) / (h * h), // 几乎贴在障碍上:二阶差分只剩舍入噪声,不给数
    vegaPct: ((f(c.S, c.sigma + dv) - f(c.S, c.sigma - dv)) / (2 * dv)) * 0.01,
  };
}
