/** L2 · 全局市场参数的类型、默认值与清洗(纯函数,供 state/market.tsx 使用) */
import { PAIRS, initRate, pairConv } from "./conventions";

export interface MarketState {
  pair: string;   // 货币对(取约定注册表)
  S: number;      // 即期
  rd: number;     // 本币利率(小数,连续复利)
  rf: number;     // 外币利率(小数,连续复利)
  sigma: number;  // ATM 波动率(小数)
  T: number;      // 期限(年,ACT/365)
  notional: number; // 默认名义(外币)
  rr25: number; bf25: number; // 微笑报价(小数),与 sigma 同一期限;在微笑页编辑,全站共用
  rr10: number; bf10: number;
}

/** 随货币对走的字段:切换货币对时一起换,否则会拿人民币利率给美元用 */
const PAIR_FIELDS = ["S", "rd", "rf", "sigma", "rr25", "bf25", "rr10", "bf10"] as const;
type PairParams = Pick<MarketState, (typeof PAIR_FIELDS)[number]>;
export type PairMemory = Record<string, PairParams>;

export function pairDefaults(symbol: string): PairParams {
  const c = pairConv(symbol), i = c.init;
  return {
    S: i.S, rd: initRate(c.quote), rf: initRate(c.base), sigma: i.atm / 100,
    rr25: i.rr25 / 100, bf25: i.bf25 / 100, rr10: i.rr10 / 100, bf10: i.bf10 / 100,
  };
}

export const defaultMarket = (pair: string): MarketState => ({ pair, ...pairDefaults(pair), T: 0.25, notional: 1_000_000 });
export const DEFAULT_MARKET: MarketState = defaultMarket("USDCNY");

const FIELDS = [...PAIR_FIELDS, "T", "notional"] as const;
const POSITIVE = new Set<string>(["S", "sigma", "T", "notional"]);
const MAX: Record<string, number> = { T: 100, sigma: 5 }; // 期限 100 年、波动率 500%:再大就是单位填错了
const valid = (k: string, v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && (!POSITIVE.has(k) || v > 0) && !(v > MAX[k]);
/** 本工具收录了这个货币对 */
export const isPair = (x: unknown): x is string => typeof x === "string" && PAIRS.some((p) => p.symbol === x);

/** 读回存档或导入文件:逐字段校验,坏字段换回该货币对的默认值并列出名字。
 *  输入框清空时状态是 NaN,存成 JSON 会变 null;原样读回会让 mkt.S.toFixed 之类直接崩页。 */
export function sanitizeMarket(raw: unknown): { state: MarketState; fixed: string[] } {
  const src = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const fixed: string[] = [];
  if (src.pair !== undefined && !isPair(src.pair)) fixed.push("pair");
  const state = defaultMarket(isPair(src.pair) ? src.pair : DEFAULT_MARKET.pair);
  for (const k of FIELDS) {
    const v = src[k];
    if (valid(k, v)) state[k] = v;
    else if (v !== undefined) fixed.push(k);
  }
  return { state, fixed };
}

const LABEL: Record<string, string> = {
  S: "即期 S", rd: "本币利率 rd", rf: "外币利率 rf", sigma: "波动率 σ", T: "期限 T", notional: "名义",
  rr25: "25Δ RR", bf25: "25Δ BF", rr10: "10Δ RR", bf10: "10Δ BF",
};
/** 期权定价要用的五个参数 */
export const PRICING = ["S", "rd", "rf", "sigma", "T"] as const;
/** 列出不能用的全局参数;keys 是这一页真正用到的,用不到的空着也不拦 */
export function marketErrors(m: MarketState, keys: readonly (keyof MarketState)[] = [...PRICING, "notional"]): string[] {
  const limit: Record<string, string> = { T: `,单位是年,不超过 ${MAX.T}`, sigma: `,不超过 ${MAX.sigma * 100}%` };
  return keys.filter((k) => !valid(k, m[k])).map((k) => `${LABEL[k]} 要填${POSITIVE.has(k) ? "正数" : "数字"}${limit[k] ?? ""}`);
}

/** 切换货币对:有记忆就恢复上次的一套参数,没有就用初值;期限和名义保留 */
export function switchPair(m: MarketState, pair: string, memory: PairMemory): MarketState {
  return { ...sanitizeMarket({ ...memory[pair], pair }).state, T: m.T, notional: m.notional };
}
export function remember(memory: PairMemory, m: MarketState): PairMemory {
  const own = Object.fromEntries(PAIR_FIELDS.map((k) => [k, m[k]])) as PairParams;
  return { ...memory, [m.pair]: own };
}
export interface MarketBox { mkt: MarketState; memory: PairMemory }
/** 改几个参数。换货币对时先记住现在这一套,切回来能恢复;没收录的货币对不切:没有它的行情,名字换了数还是别人的 */
export function patchMarket({ mkt, memory }: MarketBox, { pair, ...patch }: Partial<MarketState>): MarketBox {
  if (!isPair(pair) || pair === mkt.pair) return { mkt: { ...mkt, ...patch }, memory };
  const kept = remember(memory, mkt);
  return { mkt: { ...switchPair(mkt, pair, kept), ...patch }, memory: kept };
}

/** 导入 JSON:接受“导出”的市场参数,也接受头寸簿导出文件里的 market 段。没有任何可用字段时返回 null */
export function parseMarketJson(text: string): { state: MarketState; fixed: string[] } | null {
  try {
    const d: unknown = JSON.parse(text);
    if (!d || typeof d !== "object") return null;
    const body = "market" in d && d.market && typeof d.market === "object" ? d.market : d;
    if (typeof (body as Record<string, unknown>).S !== "number") return null;
    return sanitizeMarket(body);
  } catch { return null; }
}
