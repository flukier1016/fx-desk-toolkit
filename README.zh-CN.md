> [English](README.md) | 简体中文

<div align="center">

# FX 交易台工具箱 · fx-desk-toolkit

**外汇期权定价、市场与风险的随身工具箱：纯本地计算，一个 HTML 文件双击即用。**

19 个工具覆盖定价、市场、风险和日常四组；每个公式都有不变量测试兜底，<br>
右上角“引擎自检”在你的浏览器里实时验算，全绿才说明这份文件算得对。

[十九个工具](#十九个工具) &nbsp;·&nbsp; [正确性](#正确性不变量方法论) &nbsp;·&nbsp; [使用](#使用) &nbsp;·&nbsp; [隐私](#隐私与边界)

![React 19](https://img.shields.io/badge/React-19-1E2761?style=flat-square)
![TypeScript](https://img.shields.io/badge/TypeScript-6-1E2761?style=flat-square)
![Tailwind 4](https://img.shields.io/badge/Tailwind-4-1E2761?style=flat-square)
![tests](https://img.shields.io/badge/tests-422%20passed-0F766E?style=flat-square)
![offline](https://img.shields.io/badge/%E6%95%B0%E6%8D%AE-%E4%B8%8D%E5%87%BA%E6%B5%8F%E8%A7%88%E5%99%A8-B7791F?style=flat-square)
![license](https://img.shields.io/badge/license-MIT-0F766E?style=flat-square)

</div>

<p align="center"><img src="docs/images/gk.jpg" alt="GK 定价器：期权价、全套希腊字母与隐含波动率反推" width="100%"></p>

## 为什么做

交易台上经常要快速核一个数：这个 delta 用的是哪种约定、远期点该是多少、今天的 PnL 有多少来自 gamma。
现成的系统要么太重，要么不方便把参数随手拿出来算。这个工具箱把常用的计算做成**一个可以拷到任何机器、双击就能用的文件**：
不联网、不安装、不外发任何数据；同时用不变量测试保证公式没有算错。

## 看一眼

<table>
<tr>
<td width="50%"><img src="docs/images/strategy.jpg" alt="组合策略"><br><sub><b>组合策略</b>：跨式、宽跨、风险逆转、蝶式、海鸥一键构建，净希腊字母加到期损益图</sub></td>
<td width="50%"><img src="docs/images/smile.jpg" alt="微笑曲线"><br><sub><b>微笑曲线</b>：ATM、RR、BF 重建波动率微笑，SABR 三点校准</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/images/pnl.jpg" alt="PnL 归因"><br><sub><b>PnL 归因</b>：Delta、Gamma、Vega、Theta、Carry 瀑布，期权模式全重估给出残差</sub></td>
<td width="50%"><img src="docs/images/ladder.jpg" alt="情景矩阵"><br><sub><b>情景矩阵</b>：即期 × 波动率冲击热力网格，逐格重估，一键复制进 Excel</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/images/structures.jpg" alt="客户结构"><br><sub><b>客户结构</b>：区间远期、参与远期、海鸥、敲出远期，反解零成本的另一头</sub></td>
<td width="50%"><img src="docs/images/dates.jpg" alt="起息日"><br><sub><b>起息日</b>：按假日表推算交割日和期权到期日，零散日期插值掉期点</sub></td>
</tr>
</table>

<p align="center">
<img src="docs/images/quiz.jpg" alt="考前速练" width="70%">&nbsp;
<img src="docs/images/mobile.jpg" alt="手机" width="20%"><br>
<sub>34 张翻面速练卡；手机上也能用</sub>
</p>

## 十九个工具

| 组 | 工具 | 干什么 |
|----|------|--------|
| 定价 | **GK 定价器** | GK 期权价 + 全套希腊字母(含 vanna/volga)+ **隐含σ反推** |
| 定价 | **Delta⇄行权价** | 四种 delta 约定互算 K;并列 ATMF / DNS(pips) / DNS(pa) 三种 ATM 行权价 |
| 定价 | **数字·触碰** ★ | 现金/资产数字、one-touch/no-touch、双边不触碰；价格计入微笑，并列出只用 ATM 波动率的理论价 |
| 定价 | **障碍期权** | 8 种敲入敲出：vanna-volga 计入微笑并列出三只对冲香草 + 离散监控逐次积分（观察很密才用 BGK）+ in–out 平价自检 |
| 定价 | **组合策略** ★ | 多腿构建(5 预设),净希腊字母 + 损益图 + **各腿取微笑σ(SABR)** |
| 定价 | **客户结构** | 区间远期、参与远期、海鸥、敲出远期：反解零成本的另一头，画出到期实际汇率 |
| 市场 | **微笑曲线** | ATM·RR·BF(市场宽跨或两翼均值)重建 σ(Δ) + **SABR 三点校准**(α/ρ/ν + 行权价空间曲线) |
| 市场 | **期限结构** | 总方差插值，周末和事件日可加权；零散到期日 σ 与远期 σ |
| 市场 | **掉期点·CIP** | 理论远期两口径;市场价反推隐含利率与交叉货币基差 |
| 市场 | **起息日** | 按两边币种的假日表推算即期日、远期日、期权到期日；零散日期掉期点插值 |
| 市场 | **NDF** | CNY、KRW、TWD、INR 的隐含收益率、境内外价差、结算额与估值 |
| 市场 | **交叉汇率** | 两组美元双边价合成交叉盘，三角套利检查，波动率与相关性互算 |
| 市场 | **外汇时钟** | 北京时间 session 带(各地夏令时自动换算) + 9:15 中间价等关键时点倒计时 |
| 风险 | **情景矩阵** ★ | spot×vol 冲击热力网格(逐格重估)+ **复制 TSV 进 Excel** |
| 风险 | **风险阶梯** | 整本头寸按标准期限拆 vega（按期限结构插值分配），按即期情景重估损益、delta、gamma 和对冲量 |
| 风险 | **PnL 归因** | Δ/Γ/vega/vanna/volga/θ/carry 瀑布;期权模式全重估出 residual |
| 风险 | **头寸簿** ★ | 本地记账 + 全局参数实时重估,按到期分桶汇总希腊字母 |
| 日常 | **考前速练** | 34 张翻面卡(速查卡/考前 28 题精华) |
| 日常 | **当日小结** | 每日小结生成器,自动带行情快照,一键复制 |

★ = v2 新增。**全局市场参数条**:S/rd/rf/σ/T/名义/货币对在顶部一处编辑,所有工具联动(localStorage 持久化,可导出/导入 JSON);货币对切换自动带出 pip 因子与 delta 惯例(约定注册表)。

## 正确性：不变量方法论

- 引擎（L0 到 L2 层纯 TypeScript，零依赖、不碰 DOM）配 vitest 用例，目前共 422 个，核对了 471 个公开文献里的印刷值：恒等式（平价关系、Δ_pa ≡ Δ_spot − V/S、敲入加敲出等于香草、数字期权 C + P = e^(−rd·T)、一触即付与不触碰互补、策略等于各腿之和）、
  极限（障碍远去趋于香草、离散监控观察加密后趋于连续）、往返（delta 与行权价互算、CIP 反解）、交叉对拍（数值希腊字母、BS 经典值 10.4506）。
- 右上角 **“✓ 引擎自检”**：同源的 26 项检查在你的浏览器里实时跑，全绿才说明这份文件算得对。
- 方法论详见 [ARCHITECTURE.md §2](ARCHITECTURE.md)。

## 使用

```bash
npm ci           # 需要 Node 20.19、22.12 或 24 以上
npm run dev      # 开发（Alt + ←/→ 切换工具；右上角切换深浅主题）
npm test         # 422 个用例（不变量、公开文献印刷值、固定数值）
npm run build    # → dist/index.html，单文件自包含
```

**在交易台上用**：把 `dist/index.html` 这一个文件拷走，任何浏览器双击即用，无网络、无安装、无数据外发。

<details>
<summary><b>扩展与迁移（30 分钟配方）</b></summary>

- **加工具**：lib 纯函数 → 配不变量 → （可选）挂自检 → 写 `tools/*.tsx` → `App.tsx` 注册一行 → README 登记。
- **加货币对或改惯例**：只改 `src/lib/conventions.ts` 一行。
- **换品牌色或主题**：只改 `src/index.css` 的 `@theme` 令牌。
- **搬去 Python、Node、Excel 或真后端**：引擎零依赖可以直接搬，验收标准是把测试断言翻译过去跑通。详见 [ARCHITECTURE.md §6](ARCHITECTURE.md)。

</details>

## 隐私与边界

- **数据不出浏览器**：没有任何网络请求，文件里还带一条内容安全策略，由浏览器挡住一切对外请求；市场参数、头寸簿和小结草稿只存在本机浏览器的 localStorage，可导出、导入 JSON。
- **用途边界**：教育与自查用途，非投资建议，以交易台系统与市场惯例为准。已知取舍（障碍和触碰的微笑修正是近似、触碰的支付口径、假日表到 2027-12-31 为止）见 [ARCHITECTURE.md §7](ARCHITECTURE.md)。

## 技术

Vite · React 19 · TypeScript · Tailwind 4 · 手写 SVG（零图表库）· vite-plugin-singlefile · vitest

## 许可

[MIT](LICENSE)
