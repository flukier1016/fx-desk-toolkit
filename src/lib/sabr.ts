/** L2 · SABR(Hagan 2002 对数正态近似)+ 三点精确校准
 *  与《随机分析与FX定价·完整版》§13 一致。FX 惯例 β=1(对数正态骨架)。
 *  σ(F,K) = α·(z/x(z))·[1 + (ρνα/4 + (2−3ρ²)ν²/24)·T],  z=(ν/α)ln(F/K)
 *  校准:给定 (K_atm,σ_atm),(K_25p,σ_25p),(K_25c,σ_25c) → 解 (α,ρ,ν):
 *    内层 α 让 K_atm(DNS 行权价,不是远期 F)处精确等于 σ_atm;外层 (ρ,ν) 解两翼。
 *  不变量:ν→0 → σ≡α;有解时三锚点复现到 1e-10;ρ 与 RR 同号(β=1,typical)。
 */

export interface SabrParams { alpha: number; beta: number; rho: number; nu: number; }

/** Hagan 对数正态隐含波动率(一般 β;z→0 用级数极限) */
export function sabrVol(F: number, K: number, T: number, p: SabrParams): number {
  const { alpha, beta, rho, nu } = p;
  if (!(alpha > 0) || !(F > 0) || !(K > 0)) return NaN;
  const lnFK = Math.log(F / K);
  const omb = 1 - beta;
  const FKmid = Math.pow(F * K, omb / 2);
  const z = (nu / alpha) * FKmid * lnFK;
  let zOverX: number;
  if (Math.abs(z) < 1e-4) {
    zOverX = 1 - (rho * z) / 2 + ((2 - 3 * rho * rho) * z * z) / 12; // 级数,余项 O(z³)
  } else {
    const root = Math.sqrt(1 - 2 * rho * z + z * z);
    // z 很负时 root+z−ρ 会相消,改写成 (1−ρ²)/(root−z+ρ)
    const num = z - rho >= 0 ? root + z - rho : (1 - rho * rho) / (root - z + rho);
    zOverX = z / Math.log(num / (1 - rho));
  }
  const denom = FKmid * (1 + (omb * omb * lnFK * lnFK) / 24 + (Math.pow(omb, 4) * Math.pow(lnFK, 4)) / 1920);
  const corr = 1 + ((omb * omb * alpha * alpha) / (24 * Math.pow(F * K, omb)) +
                    (rho * beta * nu * alpha) / (4 * FKmid) +
                    ((2 - 3 * rho * rho) * nu * nu) / 24) * T;
  return (alpha / denom) * zOverX * corr;
}

/** 给定 (ρ,ν) 使 σ(F,K)=σ_atm 的 α(β=1)。
 *  K=F 时方程是 α 的二次式,直接写根;K≠F(DNS 锚点)再用割线法把 K 处修到精确。无正根返回 NaN。 */
export function solveAlpha(sigmaAtm: number, rho: number, nu: number, T: number, F = 1, K = F): number {
  const a2 = (rho * nu * T) / 4, a1 = 1 + ((2 - 3 * rho * rho) * nu * nu * T) / 24;
  const disc = a1 * a1 + 4 * a2 * sigmaAtm;
  if (!(a1 > 0) || !(disc >= 0)) return NaN;
  let x0 = (2 * sigmaAtm) / (a1 + Math.sqrt(disc));
  if (K === F) return x0;
  const g = (alpha: number) => sabrVol(F, K, T, { alpha, beta: 1, rho, nu }) - sigmaAtm;
  let y0 = g(x0), x1 = x0 * (1 - y0 / sigmaAtm), y1 = g(x1);
  for (let i = 0; i < 60 && Math.abs(y1) > 1e-16 && y1 !== y0; i++) {
    const x2 = x1 - (y1 * (x1 - x0)) / (y1 - y0);
    if (!(x2 > 0)) return NaN;
    x0 = x1; y0 = y1; x1 = x2; y1 = g(x1);
  }
  return Math.abs(y1) < 1e-10 ? x1 : NaN;
}

export interface CalibInput {
  F: number; T: number;
  Katm: number; sigAtm: number;
  Kp: number; sigP: number;   // 25ΔP 锚点
  Kc: number; sigC: number;   // 25ΔC 锚点
}

/** rmse 覆盖全部三个锚点;exact=false 表示报价超出 SABR 能表达的形状(如 BF 太低甚至为负),结果只是最小二乘近似 */
export interface CalibResult { params: SabrParams; rmse: number; exact: boolean; }

/** 三点校准(β=1)。初值取小 ln(K/F) 展开的闭式解,再对 (atanh ρ, ln ν) 做阻尼 Gauss–Newton;
 *  初值不收敛时换一组粗网格起点,取残差最小者。 */
export function calibrateSabr({ F, T, Katm, sigAtm, Kp, sigP, Kc, sigC }: CalibInput): CalibResult {
  type V2 = [number, number];
  const toParams = ([u, w]: V2): SabrParams => {
    const rho = Math.tanh(u), nu = Math.exp(w);
    return { alpha: solveAlpha(sigAtm, rho, nu, T, F, Katm), beta: 1, rho, nu };
  };
  const resid = (x: V2): V2 => {
    const p = toParams(x);
    return [sabrVol(F, Kp, T, p) - sigP, sabrVol(F, Kc, T, p) - sigC];
  };
  const sse = (r: V2) => (Number.isFinite(r[0] + r[1]) ? r[0] * r[0] + r[1] * r[1] : Infinity);

  const solve = (x0: V2): { x: V2; e: number } => {
    let x = x0, r = resid(x), e = sse(r), mu = 1e-6;
    for (let it = 0; it < 80 && e > 1e-28 && Number.isFinite(e); it++) {
      const h = 1e-6;
      const col = (i: 0 | 1): V2 => {
        const up: V2 = [x[0], x[1]], dn: V2 = [x[0], x[1]];
        up[i] += h; dn[i] -= h;
        const a = resid(up), b = resid(dn);
        return [(a[0] - b[0]) / (2 * h), (a[1] - b[1]) / (2 * h)];
      };
      const J0 = col(0), J1 = col(1);
      const g0 = J0[0] * r[0] + J0[1] * r[1], g1 = J1[0] * r[0] + J1[1] * r[1];
      const a00 = J0[0] ** 2 + J0[1] ** 2, a11 = J1[0] ** 2 + J1[1] ** 2, a01 = J0[0] * J1[0] + J0[1] * J1[1];
      let moved = false;
      for (let k = 0; k < 12; k++, mu *= 10) { // 阻尼不够就加大,直到误差真的下降
        const b00 = a00 * (1 + mu) + 1e-300, b11 = a11 * (1 + mu) + 1e-300, det = b00 * b11 - a01 * a01;
        const s0 = (-g0 * b11 + g1 * a01) / det, s1 = (-g1 * b00 + g0 * a01) / det;
        const nx: V2 = [Math.max(-4, Math.min(4, x[0] + s0)), Math.max(-12, Math.min(4, x[1] + s1))]; // ν 的下限要够小,否则 5 年的平坦微笑也会差出 1e-9
        const nr = resid(nx), ne = sse(nr);
        if (ne < e) { x = nx; r = nr; e = ne; mu = Math.max(mu / 30, 1e-12); moved = true; break; }
      }
      if (!moved) break;
    }
    return { x, e };
  };

  // 闭式初值:过三点的抛物线 σ(k)=α+bk+ck²(k=ln K/F),对应 ρν=2b, ν²=6(αc+b²)
  const kp = Math.log(Kp / F), kc = Math.log(Kc / F), ka = Math.log(Katm / F);
  const s1 = (sigP - sigAtm) / (kp - ka), s2 = (sigC - sigAtm) / (kc - ka);
  const c = (s2 - s1) / (kc - kp), b = s1 - c * (kp + ka);
  const nu2 = 6 * (sigAtm * c + b * b);
  const nu0 = nu2 > 1e-4 ? Math.sqrt(nu2) : 0.1;
  const rho0 = Math.max(-0.95, Math.min(0.95, (2 * b) / nu0));
  let best = solve([Math.atanh(rho0), Math.log(nu0)]);
  if (best.e > 1e-20) {
    for (const rho of [-0.8, -0.4, 0, 0.4, 0.8]) for (const nu of [0.05, 0.3, 1, 3]) {
      const s = solve([Math.atanh(rho), Math.log(nu)]);
      if (s.e < best.e) best = s;
    }
  }
  const params = toParams(best.x);
  const eA = sabrVol(F, Katm, T, params) - sigAtm;
  const rmse = Math.sqrt((best.e + eA * eA) / 3);
  return { params, rmse, exact: rmse < 1e-9 };
}
