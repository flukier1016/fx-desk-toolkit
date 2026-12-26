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
const ERF_A = [3.1611237438705655, 113.86415415105016, 377.485237685302, 3209.3775891384694, 0.18577770618460315];
const ERF_B = [23.601290952344122, 244.02463793444417, 1282.6165260773723, 2844.236833439171];
const ERFC_C = [0.5641884969886701, 8.883149794388377, 66.11919063714163, 298.6351381974001, 881.952221241769,
  1712.0476126340707, 2051.0783778260716, 1230.3393547979972, 2.1531153547440383e-8];
const ERFC_D = [15.744926110709835, 117.6939508913125, 537.1811018620099, 1621.3895745666903, 3290.7992357334597,
  4362.619090143247, 3439.3676741437216, 1230.3393548037495];
const ERFC_P = [0.30532663496123236, 0.36034489994980445, 0.12578172611122926, 0.016083785148742275, 0.0006587491615298378,
  0.016315387137302097];
const ERFC_Q = [2.568520192289822, 1.8729528499234604, 0.5279051029514285, 0.06051834131244132, 0.0023352049762686918];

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

const rules = new Map<number, [Float64Array, Float64Array]>();
/** [0, 1] 上 n 点高斯–勒让德求积的节点和权重 */
export function gauss(n: number): [Float64Array, Float64Array] {
  const old = rules.get(n);
  if (old) return old;
  const x = new Float64Array(n), w = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let z = Math.cos((Math.PI * (i + 0.75)) / (n + 0.5)), slope = 1;
    for (let k = 0; k < 20; k++) { // 牛顿法求勒让德多项式的根,三四步就到机器精度
      let p = 1, q = 0;
      for (let j = 0; j < n; j++) [p, q] = [((2 * j + 1) * z * p - j * q) / (j + 1), p];
      slope = (n * (z * p - q)) / (z * z - 1);
      const dz = p / slope;
      z -= dz;
      if (Math.abs(dz) < 1e-15) break;
    }
    x[i] = (1 - z) / 2; w[i] = 1 / ((1 - z * z) * slope * slope);
  }
  rules.set(n, [x, w]);
  return [x, w];
}
