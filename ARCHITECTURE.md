# 架构与方法论 · ARCHITECTURE

> 这份文档回答四个问题:**为什么这样设计、分几层、怎么保证算得对、怎么改/怎么加/怎么搬走**。
> 读完你应该能在 30 分钟内加一个新工具,或把定价核心搬进 Python/Excel。

---

## 0. 设计哲学:为什么"没有服务器"是特性不是省事

本工具箱的"后端"是一个**内嵌引擎(embedded engine)**——所有计算在浏览器内完成:

- **合规**:银行环境下,任何数据发往外部服务都是敏感行为。零网络请求 = 零合规风险,单文件 HTML 可过 U 盘进内网。产物里还写了一条内容安全策略(`vite.config.ts` 的 `CSP`),以后就算换了会联网的依赖,请求也由浏览器直接挡住。
- **可用性**:台子机器不能装软件、常无外网。`dist/index.html` 双击即用。
- **可信**:没有"服务器上跑的是什么版本"的疑问——你手里这份文件的行为完全由它自己决定,且可用内置**引擎自检**当场验证。

需要真后端的场景(行情接入、共享持仓、多人协作)不属于本工具的定位;若要扩展,见 §6 迁移路径。

---

## 1. 分层架构

```
L4  UI 工具页       src/tools/*.tsx          一个工具=一个文件,只做展示与交互
L3  状态层          src/state/*                全局市场参数(Context)、localStorage 读写
L2  市场域引擎      src/lib/{conventions,smile,surface,sabr,vannavolga,cip,strategy,structures,ladder,pnl,book,
                             ndf,cross,volterm,ladders,calendar,holidays,dates,clock,marketState,…}.ts
L1  模型层          src/lib/{gk,barrier,digital}.ts
L0  数值原语        src/lib/norm.ts           Φ / φ / Φ⁻¹(高精度)
        ↑ 纯 TypeScript、零 DOM、零依赖 —— 这是可迁移性的根基
共享 UI 原子        src/components/ui.tsx     Card/Field/Select/Row/Table/Note;图表在 chart.tsx
跨切面组件          src/components/{MarketBar,SelfTestPanel,ToolBoundary}.tsx
```

**铁律**:
1. **L0–L2 不许 import 任何 React/DOM/浏览器 API**——纯函数、纯数据。这保证引擎可以被 vitest 测试、被 Node 脚本调用、被翻译成 Python。
2. **市场惯例只住在 `conventions.ts`**(货币对注册表:pip 因子/精度/delta 惯例/计息基准)。工具不许硬编码惯例。
3. **UI 不做数学**。工具页里出现公式 = 违规,应下沉到 lib 并配测试。
4. **全局参数(S/rd/rf/σ/T/名义、RR/BF)全站只有一份**,在 MarketBar 编辑;微笑、掉期点、GK、期限结构、起息日几页也能改其中几项,都走 `useMarket()` 的 `setMkt`,不另存一份。工具特有参数(K、冲击)留在工具页,用 `useKept`、`usePairParam` 记,切走再回来还在,刷新回到默认;刷新后也要在的存进 localStorage,见第 4 节。

---

## 2. 正确性方法论:不变量测试(invariant testing)

金融数值代码最危险的错误是"看起来合理的错数"。本项目**不依赖肉眼核对**,而是给每个模型配三类不变量:

| 类型 | 含义 | 例子 |
|------|------|------|
| **恒等式** | 数学上必须精确成立的关系 | put-call parity;Δ_pa ≡ Δ_spot − V/S;KI+KO=香草(单一波动率和微笑上都成立);数字 C+P=e^{−rd·T};OT+NT=e^{−rd·T};策略=Σ腿 |
| **极限/边界** | 参数推到极端时的已知行为 | 障碍远去→香草;S→B 敲出→0;BGK 观察→∞ 收敛连续 |
| **往返/交叉** | 正反变换复原;与独立算法对拍 | delta→K→delta;CIP 的 F 反推 rd;解析希腊字母 vs 有限差分;rf=0 退化 BS 经典值 10.4506 |

落点在三处:
- **vitest,420 个用例**,CI 和本地都跑:`src/lib/*.test.ts` 做随机参数扫描,核对 471 个公开文献里的印刷值和一批固定数值;`src/state/pages.test.tsx` 把每一页直接渲染出来,换着货币对、极端行情、旧存档和坏掉的存档,不许崩、不许把 NaN 写到屏幕上、不许一打开就报错;
- **`src/lib/selftest.ts` + 引擎自检面板**:26 项同源检查在**用户浏览器里**实时跑(右上角"✓ 引擎自检"),让使用者当场确认"这份文件算得对";
- **规矩**:改任何 lib 函数,必须先跑 `npm test`;新模型没配不变量不许合入。

> 不变量覆盖整个参数空间,但拦不住“整体反号”“漏乘名义”这类错误:审查时植入 31 个这样的错误,只靠不变量放过了 26 个。所以另配公开文献的印刷值和固定数值断言(`published.test.ts`、`golden.test.ts`)。

---

## 3. 如何加一个新工具(六步配方,约 30 分钟)

以"想加一个 DV01 计算器"为例:

1. **引擎先行**:在 `src/lib/` 新建或扩展模块,写纯函数(输入输出都是 number/plain object)。
2. **配不变量**:在同目录 `*.test.ts` 加恒等式/极限/往返 ≥3 条,`npm test` 全绿。
3. **(可选)接入自检**:把最核心的 1 条不变量加进 `selftest.ts`(浏览器面板会自动多一行)。
4. **写工具页**:`src/tools/Dv01Calc.tsx`,默认导出组件;市场参数用 `useMarket()`,惯例用 `pairConv(mkt.pair)`,UI 用 `components/ui.tsx` 原子;图表手写 SVG。
5. **注册**:在 `src/App.tsx` 的 `tools` 数组加一行(id/名称/分组/组件),导航、`#id` 网址、键盘切换自动生效。
6. **登记文档**:README 工具表加一行。

**调整一个市场惯例**(如新增货币对):只改 `conventions.ts` 的 `PAIRS` 一行,全部工具自动生效。

---

## 4. 状态与持久化

| Key | 内容 | 谁写 |
|-----|------|------|
| `eod-draft` | 当日小结草稿 | EODSummary |
| `fx-barrier-v2` | 旧版障碍参数,只读方向和监控方式 | BarrierPricer |
| `fx-barrier-v3` | 障碍合约参数,没动过的价位不存 | BarrierPricer |
| `fx-book-v1` | 头寸簿 | PositionBook(RiskLadder 只读) |
| `fx-cur-tool` | 当前工具页 | App |
| `fx-cross-v1` | 交叉汇率的报价、直接价、相关系数 | CrossRates |
| `fx-dates-v1` | 手填的掉期点,按货币对 | ValueDates |
| `fx-market-pairs-v1` | 各货币对上次用的参数 | market |
| `fx-market-v1` | 全局市场参数 | market |
| `fx-ndf-v1` | 各币种的 NDF 输入 | NdfCalc |
| `fx-quiz-known-v1` | 速练卡掌握情况 | Flashcards |
| `fx-risk-ladder-v1` | 风险阶梯设置 | RiskLadder |
| `fx-scenario-ladder-v1` | 旧版矩阵设置,只在第一次读 | ScenarioLadder |
| `fx-scenario-ladder-v2` | 矩阵设置 | ScenarioLadder |
| `fx-strategy-legs-v1` | 旧版策略腿,只在第一次读 | StrategyBuilder |
| `fx-strategy-v2` | 策略腿,按货币对 | StrategyBuilder |
| `fx-structures-v1` | 客户结构和改过的价位,按货币对和方向 | Structures |
| `fx-theme` | 深/浅主题(没选过就跟随系统) | App |
| `fx-volterm-v1` | ATM 期限结构、周末权重、事件日 | VolTerm(RiskLadder 只读) |

原则:**只用 localStorage、只存用户自己输入的东西**;"重置/清空"按钮必须提供;导出、导入都是本机的 JSON 文件,复制走剪贴板,都不走网络。清除全部痕迹 = 浏览器清站点数据。

同时开几个标签页:使用者记下的内容(头寸、期限结构、手填的掉期点、小结草稿、速练卡)用 `useStored`、`useOtherTab` 互相跟着更新,否则后保存的会盖掉先保存的;市场参数和各页的设置各用各的,刷新时以最后保存的为准。

---

## 5. UI 体系与可调整性

- **设计令牌**:全部颜色/字体在 `src/index.css` 的 `@theme` 块(ink/gold/steel/forest/crimson/plum/cloud/slate2)。换一套品牌色 = 改这一个块;浅色主题即 `[data-theme="light"]` 的令牌覆写,是"可调整性"的样板。
- **UI 原子**:输入/下拉/结果行/卡片/提示全走 `components/ui.tsx`,改一处全站生效。
- **图表**:全部手写 SVG(零图表库)——好处是零依赖、样式完全受令牌控制、单文件体积小;代价是没有交互缩放,这对速查工具是正确取舍。
- **键盘**:Alt+←/→ 切换工具;各工具内部快捷键在其文件内实现并注明。

---

## 6. 可迁移性:把引擎搬去别处

因为 L0–L2 是零依赖纯 TS,迁移是机械工作:

| 目标 | 路径 |
|------|------|
| **Node 脚本/CLI** | 直接 `import` `src/lib/*`(无需改动),tsx/ts-node 运行 |
| **Python** | 逐函数翻译:`norm.ts`(Python 里直接用 `scipy.stats.norm`)→ `gk.ts` → 其余;然后**把 `*.test.ts` 的断言翻成 pytest**,不变量过了,翻译就对了 |
| **Excel/VBA** | 公式在各文件头注释 + 《随机分析与FX定价·完整版》对应章节;不变量做成核对单元格 |
| **真后端服务** | lib 原样打包为 npm 包 → Node API 服务;UI 换数据源;此时才需要鉴权/审计等真后端关切 |
| **另一套 UI** | 引擎不动;`tools/` 与 `components/` 重写即可(约定:工具页只依赖 lib+state+ui 三个入口) |

**对照锚点**:每个公式在《随机分析与FX定价·完整版》有章节号(gk→§10-11,smile→§13,barrier→§14,digital→§14,cip→掉期点专题),迁移时以书为准绳、以不变量为验收。

---

## 7. 边界与已知取舍

- 期权模型为 **GK 闭式解 + SABR(Hagan 近似,β=1)微笑**;未实现美式/局部波动率/SABR 精确 PDE。深度实值处 vega→0,σ 不可辨识——**价格才是良态不变量**(方法论教训,见 engine3.test.ts)。
- 障碍、触碰、双边不触碰和敲出远期用 **vanna-volga** 计入微笑,是交易台常用的近似,不是模型价;希腊字母仍按 ATM 波动率算。拿 Heston 和局部波动率两个完整模型的中点当参照(12 个市场、1,068 个价格,`vannavolga.test.ts`),平均误差如下,括号里是最大的;两个模型自己也有分歧,一并列出:

  | | 只用 ATM 波动率 | 计入微笑 | 两个模型差的一半 |
  |---|---|---|---|
  | 不触碰(占赔付) | 3.0% | 1.4%(7.2%) | 1.3% |
  | 双边不触碰(占赔付) | 4.3% | 2.1%(9.5%) | 3.3% |
  | 普通敲出(占名义) | 11 bp | 2.6 bp(23 bp) | 2.7 bp |
  | 反向敲出(占名义) | 27 bp | 8.3 bp(103 bp) | 5.1 bp |
  | 敲出远期的执行价(占现价) | 52 bp | 22 bp(149 bp) | 24 bp |

  表里是远期离现价不到 1 个标准差的 10 个市场。另外 2 个超过 1 个标准差(美元港币、美元里拉这类利差比波动率大得多的),不触碰平均差约 2%、普通敲出 4.4 bp,页面会提示只作参考;这类行情下多看几次,离散监控的敲出价偶尔反而会贵一点,最多约 10 bp。
- 远期背着障碍走时,vanna-volga 那一部分只留 1/(1+c²),c 是远期离现价几个标准差。全额照搬会修过头:利差大时,障碍更远的触碰反而更贵。双边不触碰另外夹在两个单边给出的上下限之间;微笑相对 ATM 太陡时(RR 超过 ATM 的一半,或 BF 超过 ATM 的 15%),区间放宽反而会变便宜,页面提示只作参考。这条线以内个别区间仍可能倒挂,最多约赔付的 3.5%;默认行情 2 年以内没有。付外币的不触碰也按本币测度下没碰到的概率加权,把货币对倒过来报会略有出入,默认行情下多在 0.02 个百分点左右,最多约 0.4 个。
- 触碰期权的赔付可选到期付或触碰当时付;障碍期权的返还金,敲出类在碰到时付,敲入类在到期付。
- 微笑的 BF 可按市场宽跨或两翼均值报。10Δ 不参与校准,只用来对照 SABR 的外推;按市场宽跨换算时,25Δ 到 10Δ 之间按 ln K 线性补齐报价与 SABR 的差,常见报价下换一种插值多在 1 bp 以内,最多约 3 bp。
- 时钟用浏览器自带的时区数据换算,夏令时自动切换。
- 期限 T 用年化数字 + 速选;起息日页按假日表推算,到 2027-12-31 为止,`holidays.ts` 每年要更新。表里有 10 个币种,其中 CHF、CAD、SGD 还没有可选的货币对。
- 所有输出**教育与自查用途**,非投资建议,以台子系统为准。
