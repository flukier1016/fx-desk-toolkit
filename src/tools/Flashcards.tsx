/** 考前速练卡:翻面、标记记住、只练没记住的。← → 切换,空格翻面 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Btn, Card, Check, Note } from "../components/ui";
import { load } from "../state/store";
import { useKept } from "../state/useMarket";
import { useStored } from "../state/useStored";

type FlashCard = { tag: string; q: string; a: string };

const DECK: FlashCard[] = [
  // ── 五条肌肉记忆 ──
  {
    tag: "肌肉记忆",
    q: "∫₀ᵀ W dW = ?",
    a: "½W_T² − ½T\nItô: d(W²) = 2W dW + dt, 永远多半个二阶项",
  },
  {
    tag: "肌肉记忆",
    q: "风险中性测度下漂移怎么搬?",
    a: "Girsanov: dW̃ = dW + θ dt\nFX (Q^d 测度): dS/S = (rd − rf) dt + σ dW̃",
  },
  {
    tag: "肌肉记忆",
    q: "FX 期权定价第一步写什么?",
    a: "GK 公式:\nC = S·e^(−rf·T)·Φ(d1) − K·e^(−rd·T)·Φ(d2)",
  },
  {
    tag: "肌肉记忆",
    q: "Smile 报价怎么拆三件套?",
    a: "ATM = 水平 (level)\nRR = 偏斜 (skew)\nBF = 曲率 (convexity)\n任何 smile 题先拆这三块",
  },
  {
    tag: "肌肉记忆",
    q: "障碍期权第一反应?",
    a: "反射原理:\n障碍价 = 香草 − (B/S)^(2λ−2)·镜像香草\n镜像 = 现价换成 B²/S, λ = (rd − rf + σ²/2)/σ²\nknock-in + knock-out = 香草",
  },
  // ── GK / Greeks ──
  {
    tag: "GK",
    q: "d1、d2 的定义?",
    a: "d1 = [ln(S/K) + (rd − rf + σ²/2)·T] / (σ√T)\nd2 = d1 − σ√T",
  },
  {
    tag: "GK",
    q: "FX put-call parity?",
    a: "C − P = S·e^(−rf·T) − K·e^(−rd·T)\n    = e^(−rd·T)·(F − K)",
  },
  {
    tag: "GK",
    q: "Δ_spot (call) = ?",
    a: "Δ_spot = e^(−rf·T)·Φ(d1)\nput: −e^(−rf·T)·Φ(−d1)\n对冲持有的是外币存款(生息), 故打折 e^(−rf·T)",
  },
  {
    tag: "GK",
    q: "PA delta (premium-adjusted) 公式?",
    a: "Δ_PA = Δ_spot − V/S\n     = e^(−rf·T)·(K/F)·Φ(d2)  (call)\n权利金以外币支付时使用",
  },
  {
    tag: "GK",
    q: "vega = ?",
    a: "vega = S·e^(−rf·T)·φ(d1)·√T\ncall = put 完全相同; ATM 最大, 随 √T 增长",
  },
  {
    tag: "GK",
    q: "Δ_fwd (forward delta) = ?",
    a: "Δ_fwd = Φ(d1)  (call);  −Φ(−d1)  (put)\n与 Δ_spot 差 e^(−rf·T) 因子; G10 长期限惯例用 fwd delta",
  },
  {
    tag: "Greeks",
    q: "θ 与 Γ 的租金关系?",
    a: "delta 对冲组合: θ ≈ −½·Γ·S²·σ²\n多 gamma 付 theta 房租; 空 gamma 收租但担跳空",
  },
  {
    tag: "Greeks",
    q: "GK 里 ρ_d、ρ_f 的符号直觉 (call)?",
    a: "ρ_d = K·T·e^(−rd·T)·Φ(d2) > 0 (贴现K变便宜)\nρ_f = −S·T·e^(−rf·T)·Φ(d1) < 0 (rf↑ 压低远期)",
  },
  {
    tag: "Greeks",
    q: "vanna 和 volga 各是什么? 对冲语言怎么说?",
    a: "vanna = ∂Δ/∂σ = ∂vega/∂S: RR 对冲的语言\n(spot 与 vol 联动的敞口, skew 风险)\nvolga = ∂vega/∂σ: BF 对冲的语言\n(vol 的凸性敞口, smile 曲率风险)\ncall 与 put 的 volga 完全相同",
  },
  // ── Smile ──
  {
    tag: "Smile",
    q: "DNS (delta 中性跨式) 行权价?",
    a: "K_DNS = F·e^(σ²T/2)\nPA 版: K = F·e^(−σ²T/2);  ATMF: K = F",
  },
  {
    tag: "Smile",
    q: "σ_25C、σ_25P 用 ATM/RR/BF 表示?",
    a: "σ25c = ATM + BF25 + RR25/2\nσ25p = ATM + BF25 − RR25/2\nRR = σ25c − σ25p;  BF = (σ25c + σ25p)/2 − ATM",
  },
  {
    tag: "Smile",
    q: "Γ 和 Vega 在哪最大? 期限怎么变?",
    a: "都在 ATM (K ≈ F) 最大\nΓ ∝ φ(d1)/(S·σ·√T): 越临近到期越尖\nVega ∝ √T: 长期限更大",
  },
  {
    tag: "SABR",
    q: "SABR 三参数 (α, ρ, ν) 的直觉?",
    a: "α ≈ ATM vol 水平 (level)\nρ ≈ 偏斜方向 (skew), 与 RR 同号\nν ≈ vol-of-vol, 微笑弯曲程度 (convexity)\n(β 通常固定, FX 惯例 β = 1 对数正态)",
  },
  {
    tag: "隐含vol",
    q: "隐含波动率怎么求? Newton 迭代用什么当斜率?",
    a: "隐含 σ = 用市场价反解 GK 的 σ\nNewton: σ_{n+1} = σ_n − (V(σ_n) − V_mkt)/vega(σ_n)\nvega 就是价格对 σ 的斜率\nvega > 0 ⇒ 价格对 σ 单调, 解唯一",
  },
  {
    tag: "隐含vol",
    q: "深度实值期权为什么反解不出 σ?",
    a: "深 ITM/OTM 处 vega → 0\n价格对 σ 几乎不动 ⇒ σ 不可辨识 (Newton 除以≈0)\n价格才是良态不变量: σ 微动价格几乎不变\n所以报价用 vol 但对冲/结算认价格",
  },
  // ── 障碍 / 随机分析 ──
  {
    tag: "障碍",
    q: "BGK 离散观测障碍调整?",
    a: "B_adj = B·e^(±0.5826·σ·√(T/m))\nup 障碍上移 (+), down 障碍下移 (−)\nm = 观测次数, 0.5826 = −ζ(1/2)/√(2π)\n反向敲出 (障碍处还有赔付) 只移障碍会算贵, 到期赔付仍按原障碍 B 截断",
  },
  {
    tag: "数字/触碰",
    q: "Cash digital 对称关系: C_dig + P_dig = ?",
    a: "C_dig + P_dig = e^(−rd·T)\n(付 1 本币, 到期 S>K 或 S≤K 必有一边付)\ncash digital call = −dC/dK = e^(−rd·T)·Φ(d2) − vega·∂σ/∂K\n没有微笑时只剩第一项",
  },
  {
    tag: "数字/触碰",
    q: "One-touch 与 no-touch 的互补关系?",
    a: "OT + NT = e^(−rd·T)  (到期付 1 本币)\n路径要么碰到 H 要么没碰到, 事件互补\nNT = e^(−rd·T)·(1 − P_hit)",
  },
  {
    tag: "随机分析",
    q: "反射原理公式?",
    a: "P(max_{t≤T} W_t ≥ a) = 2·P(W_T ≥ a)\n              = 2·Φ(−a/√T)   (a > 0)",
  },
  {
    tag: "随机分析",
    q: "Feynman-Kac 三位一体是哪三位?",
    a: "① PDE: ∂V/∂t + ℒV − r·V = 0\n② 风险中性期望: V = E^Q[e^(−rT)·payoff]\n③ 对冲复制组合\n三者等价, 面试可任选一条路走",
  },
  // ── CIP / Carry ──
  {
    tag: "CIP",
    q: "CIP 远期公式 (简单计息)?",
    a: "F = S·(1 + rd·T)/(1 + rf·T)\n连续复利: F = S·e^((rd−rf)·T)",
  },
  {
    tag: "CIP",
    q: "掉期点 (swap points) 怎么算?",
    a: "掉期点 = (F − S) × 10000  (pips; 日元 × 100)\nrd < rf ⇒ F < S 贴水, 掉期点为负 (近年的 USDCNY)",
  },
  {
    tag: "CIP",
    q: "carry 是什么?",
    a: "carry ≈ rd − rf = 远期贴/升水的年化\n持有高息货币赚 carry, 吃 spot 贬值风险\nUIP 系统性失效 = carry trade 存在的理由",
  },
  // ── 市场结构 ──
  {
    tag: "市场结构",
    q: "CNY 与 CNH 的区别?",
    a: "CNY 在岸: CFETS 银行间, 中间价 ±2% 波动区间\nCNH 离岸 (香港): 自由浮动, 无区间\n价差 = 资本管制 + 贬值预期的温度计",
  },
  {
    tag: "市场结构",
    q: "人民币中间价何时、谁发布? 机制?",
    a: "每交易日 9:15, 央行授权 CFETS 发布\n机制: 收盘汇率 + 一篮子货币汇率变化\n必要时加逆周期因子",
  },
  {
    tag: "市场结构",
    q: "在岸 USDCNY 即期市场里有谁?",
    a: "做市商: 外汇局名单上的中外资银行, 每两年评估一次\n会员: 其他银行, 以及拿到结售汇试点资格的少数券商\n企业不进场, 通过银行代客结售汇",
  },
  {
    tag: "市场结构",
    q: "Interbank 做市三环路?",
    a: "① 客盘 client flow (赚 bid-ask)\n② 内部撮合 internalization (对冲成本最低)\n③ 剩余风险抛 interbank\n做市赚价差, 不赌方向",
  },
  // ── 策略 / 情景 ──
  {
    tag: "策略",
    q: "组合策略 (straddle/RR/butterfly...) 定价的可加性?",
    a: "价格与所有 Greeks 对腿线性可加:\nV = Σ qtyᵢ·Vᵢ,  Δ = Σ qtyᵢ·Δᵢ,  vega = Σ qtyᵢ·vegaᵢ\n每条腿用各自 smile vol σᵢ 定价再相加即可",
  },
  {
    tag: "情景",
    q: "情景矩阵 (risk ladder) 横竖轴各读什么?",
    a: "横轴 = spot 冲击 → 沿行读 delta / gamma\n竖轴 = vol 冲击 → 沿列读 vega\nPnL(dS,dσ) ≈ Δ·dS + ½Γ·dS² + vega·dσ (+交叉项 vanna)",
  },
];

const KEY = "fx-quiz-known-v1";
const parse = (r: unknown): string[] | null => (Array.isArray(r) ? r.filter((x): x is string => DECK.some((c) => c.q === x)) : null);

function shuffled<T>(xs: T[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

export default function Flashcards() {
  const [known, setKnown] = useStored<string[]>(KEY, () => load(KEY, parse, [])); // 按题面记,改题序不会错位
  const [onlyNew, setOnlyNew] = useKept("quiz.onlyNew", false);
  const [order, setOrder] = useKept("quiz.order", DECK);
  const [idx, setIdx] = useKept("quiz.idx", 0);
  const [flipped, setFlipped] = useState(false);
  const cardRef = useRef<HTMLButtonElement>(null);

  const cards = onlyNew ? order.filter((c) => !known.includes(c.q)) : order;
  const at = Math.min(idx, Math.max(cards.length - 1, 0)), card = cards[at] as FlashCard | undefined;
  const n = cards.length;

  const go = useCallback((step: number) => { setFlipped(false); if (n) setIdx((at + step + n) % n); }, [at, n, setIdx]);
  const mark = (ok: boolean) => {
    if (!card) return;
    setKnown((k) => (ok ? [...new Set([...k, card.q])] : k.filter((q) => q !== card.q)));
    // “只看没记住的”时,记住的这张会从列表里消失,下一张自动补到同一位置
    if (ok && onlyNew) setFlipped(false); else go(1);
    cardRef.current?.focus(); // 标记按钮随即变灰,焦点不移走会掉到页首
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey) return; // Alt+方向键是切换工具
      if (e.target instanceof Element && e.target.closest("input, select, textarea, button, dialog, [role=region]")) {
        if (e.key === " " || !(e.target instanceof HTMLButtonElement)) return; // 按钮上的空格交给按钮自己
      }
      if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
      else if (e.key === " ") setFlipped((f) => !f);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go]);

  return (
    <Card title="考前速练" actions={<Check checked={onlyNew} onChange={(v) => { setOnlyNew(v); setIdx(0); setFlipped(false); }}>只看没记住的</Check>}>
      <div className="mb-2 flex items-center justify-between text-xs text-slate2">
        <span>{n ? `第 ${at + 1} / ${n} 张` : "没有卡片"} · 已记住 {known.length} / {DECK.length}</span>
        {card && <span className="rounded-full border border-line px-2 py-0.5 text-steel">{card.tag}</span>}
      </div>
      <div className="mb-4 h-1 overflow-hidden rounded-full bg-panel2" role="progressbar" aria-label="已记住的比例" aria-valuenow={known.length} aria-valuemax={DECK.length}>
        <div className="h-full rounded-full bg-gold transition-[width]" style={{ width: `${(known.length / DECK.length) * 100}%` }} />
      </div>

      {card ? (
        <button ref={cardRef} type="button" onClick={() => setFlipped(!flipped)} aria-live="polite"
          className={`flex min-h-72 w-full flex-col items-center justify-center rounded-xl border bg-panel2 p-6 ${flipped ? "border-gold/60" : "border-line"}`}>
          <span className={`mb-3 text-xs ${flipped ? "text-gold" : "text-slate2"}`}>{flipped ? "答案" : "问题"}</span>
          {flipped
            ? <span className="max-w-full whitespace-pre-wrap break-words text-center font-mono text-sm leading-relaxed text-cloud md:text-base">{card.a}</span>
            : <span className="text-center text-xl font-bold leading-relaxed text-cloud md:text-2xl">{card.q}</span>}
        </button>
      ) : <p className="py-24 text-center text-sm text-forest">这一组全部记住了。</p>}

      <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
        <Btn onClick={() => go(-1)} disabled={!n}>← 上一张</Btn>
        <Btn onClick={() => setFlipped(!flipped)} disabled={!n}>翻面(空格)</Btn>
        <Btn onClick={() => go(1)} disabled={!n}>下一张 →</Btn>
        <Btn onClick={() => mark(true)} disabled={!n || !flipped}>记住了</Btn>
        <Btn onClick={() => mark(false)} disabled={!n || !flipped}>还没记住</Btn>
        <Btn onClick={() => { setOrder(shuffled(DECK)); setIdx(0); setFlipped(false); }}>打乱</Btn>
      </div>
      <Note>翻到答案后再标记;记住的进度存在本机。</Note>
    </Card>
  );
}
