/** L0 · 标准正态分布工具(双精度,尾部保持相对精度)
 *  Φ 走 Cody (1969) 的 erfcx 有理逼近:Φ(−z) = φ(z)·M(z),M 为 Mills 比率。
 *  为什么在意“相对”精度:障碍与触碰公式里有 (B/S)^{2ν/σ²}·Φ(深尾) 这种“巨大 × 极小”的乘积,
 *  Φ 在 −8 处错 0.1%,低波动货币对(USDHKD 一类)的障碍价就跟着错。
 */

const SQRT2 = Math.SQRT2;
const SQRT_2PI = Math.sqrt(2 * Math.PI);
const INV_SQRT_PI = 1 / Math.sqrt(Math.PI);

/** 标准正态密度 φ(x) */
export function phi(x: number): number {
  return Math.exp(-0.5 * x * x) / SQRT_2PI;
}

// Cody (1969), Rational Chebyshev approximations for the error function
const ERF_A = [3.1611237438705656, 113.864154151050156, 377.485237685302021, 3209.37758913846947, 0.185777706184603153];
const ERF_B = [23.6012909523441209, 244.024637934444173, 1282.61652607737228, 2844.23683343917062];
const ERFC_C = [0.564188496988670089, 8.88314979438837594, 66.1191906371416295, 298.635138197400131, 881.95222124176909,
  1712.04761263407058, 2051.07837782607147, 1230.33935479799725, 2.15311535474403846e-8];
const ERFC_D = [15.7449261107098347, 117.693950891312499, 537.181101862009858, 1621.38957456669019, 3290.79923573345963,
  4362.61909014324716, 3439.36767414372164, 1230.33935480374942];
const ERFC_P = [0.305326634961232344, 0.360344899949804439, 0.125781726111229246, 0.0160837851487422766, 6.58749161529837803e-4,
  0.0163153871373020978];
const ERFC_Q = [2.56852019228982242, 1.87295284992346047, 0.527905102951428412, 0.0605183413124413191, 0.00233520497626869185];

/** erf(x),仅用于 |x| ≤ 0.46875 */
function erfSmall(x: number): number {
  const y = x * x;
  let num = ERF_A[4] * y, den = y;
  for (let i = 0; i < 3; i++) { num = (num + ERF_A[i]) * y; den = (den + ERF_B[i]) * y; }
  return (x * (num + ERF_A[3])) / (den + ERF_B[3]);
}

/** 缩放互补误差函数 erfcx(x) = e^{x²}·erfc(x),x ≥ 0 */
function erfcx(x: number): number {
  if (x <= 0.46875) return Math.exp(x * x) * (1 - erfSmall(x));
  if (x <= 4) {
    let num = ERFC_C[8] * x, den = x;
    for (let i = 0; i < 7; i++) { num = (num + ERFC_C[i]) * x; den = (den + ERFC_D[i]) * x; }
    return (num + ERFC_C[7]) / (den + ERFC_D[7]);
  }
  const y = 1 / (x * x);
  let num = ERFC_P[5] * y, den = y;
  for (let i = 0; i < 4; i++) { num = (num + ERFC_P[i]) * y; den = (den + ERFC_Q[i]) * y; }
  return (INV_SQRT_PI - (y * (num + ERFC_P[4])) / (den + ERFC_Q[4])) / x;
}

/** Mills 比率 M(z) = Φ(−z)/φ(z),z ≥ 0;随 z 缓降,不上溢也不下溢 */
function mills(z: number): number {
  return (SQRT_2PI / 2) * erfcx(z / SQRT2);
}

/** 标准正态 CDF Φ(x):NaN 进 NaN 出(绝不能把缺失输入算成概率 1) */
export function Phi(x: number): number {
  if (Number.isNaN(x)) return NaN;
  if (Math.abs(x) <= 0.46875 * SQRT2) return 0.5 + 0.5 * erfSmall(x / SQRT2);
  const z = Math.abs(x);
  const tail = z > 38.5 ? 0 : phi(z) * mills(z);
  return x < 0 ? tail : 1 - tail;
}

/** e^a·Φ(x),指数和尾部合并后再取 exp:a 很大、Φ(x) 极小时不会得到 Infinity·0 = NaN */
export function expPhi(a: number, x: number): number {
  if (Number.isNaN(a) || Number.isNaN(x)) return NaN;
  if (x >= 0) return Math.exp(a) * Phi(x);
  if (x === -Infinity) return 0;
  return (Math.exp(a - 0.5 * x * x) / SQRT_2PI) * mills(-x);
}

/** 逆累积正态 Φ⁻¹(p):Acklam 初值 + 两步 Halley;p > 0.5 用对称性,避免 1−p 之外的精度损失 */
export function PhiInv(p: number): number {
  if (!(p > 0 && p < 1)) return p === 0 ? -Infinity : p === 1 ? Infinity : NaN;
  if (p > 0.5) return -PhiInv(1 - p);
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2,
             1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2,
             6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838,
             -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996,
             3.754408661907416];
  let x: number;
  if (p < 0.02425) {
    const q = Math.sqrt(-2 * Math.log(p));
    x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
        ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  } else {
    const q = p - 0.5, r = q * q;
    x = ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) /
        (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }
  // Halley:u = (Φ(x) − p)/φ(x);x ≤ 0,深尾直接用 Mills 比率算,避免 φ 下溢
  for (let i = 0; i < 2; i++) {
    const u = x < -5 ? mills(-x) - (p * SQRT_2PI) / Math.exp(-0.5 * x * x) : (Phi(x) - p) / phi(x);
    x -= u / (1 + 0.5 * x * u);
  }
  return x;
}
