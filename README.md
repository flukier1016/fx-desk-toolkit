<div align="center">

# FX Desk Toolkit

**A browser-based toolkit for FX options pricing, market conventions and risk.**

[Tools](#tools) · [Getting started](#getting-started) · [Validation](#validation-and-limitations) · [简体中文](README.zh-CN.md)

![React](https://img.shields.io/badge/React-19-1E2761?style=flat-square)
![TypeScript](https://img.shields.io/badge/TypeScript-6-1E2761?style=flat-square)
![License](https://img.shields.io/badge/license-MIT-0F766E?style=flat-square)
</div>

FX Desk Toolkit collects 19 pricing, market, risk and study tools in a self-contained HTML build. Calculations run locally in the browser, and market parameters can be shared across tools. The interface and study cards are currently in Chinese; the FX clock shows Beijing time.

<p align="center"><img src="docs/images/gk.jpg" alt="Garman–Kohlhagen option pricer" width="100%"></p>

## Tools

| Category | Tool | Purpose |
| --- | --- | --- |
| Pricing | Garman–Kohlhagen pricer | Vanilla option value, Greeks including vanna and volga, and implied volatility. |
| Pricing | Delta / strike | Convert between strike and four FX delta conventions; lists the ATM-forward and both delta-neutral strikes. |
| Pricing | Digital and touch | Cash and asset digitals, one-touch, no-touch and double no-touch. Prices include the smile (skew for digitals, vanna-volga for touches), with the ATM-volatility value alongside. |
| Pricing | Barrier options | Eight knock-in and knock-out types with a vanna-volga smile correction and the three-option hedge behind it; numerical Greeks, discrete monitoring by look-by-look integration (BGK only when looks are very dense) and in/out parity check. |
| Pricing | Strategies | Five multi-leg presets, aggregate Greeks and expiry PnL, with SABR smile volatility by leg. |
| Pricing | Client structures | Zero-cost range forward, participating forward, seagull and knock-out forward; solves the free strike or participation and shows the effective rate at expiry. |
| Market | Volatility smile | Reconstruct a smile from ATM, risk reversal and butterfly quotes (market or smile strangle); calibrate SABR to three points. |
| Market | Volatility term structure | Total-variance interpolation with weekend and event-day weights; broken-date and forward volatility. |
| Market | Swap points and CIP | Forward points, implied rates and cross-currency basis under the documented conventions. |
| Market | Value dates | Spot, forward and option dates from the holiday calendars of both currencies; swap points for broken dates. |
| Market | NDF | Implied yield, offshore/onshore gap, settlement and mark-to-market for CNY, KRW, TWD and INR. |
| Market | Cross rates | Two-way cross prices from two USD legs, triangular check, and cross volatility to correlation. |
| Market | FX clock | Session bands and key market times in Beijing time, with each city's daylight-saving rules. |
| Risk | Scenario matrix | Revalue across spot and volatility shocks; copy results as TSV. |
| Risk | Vega and gamma ladder | The whole position book: vega by tenor pillar under the vol term structure, and PnL, delta, gamma and hedge size across spot moves. |
| Risk | PnL attribution | Delta, gamma, vega, vanna, volga, theta and carry, with a full-revaluation residual in option mode. |
| Risk | Position book | Local positions valued by pair and maturity, with Greeks by expiry bucket. |
| Daily | Practice cards | 34 study cards for desk concepts. |
| Daily | Daily summary | A copyable summary with a market-parameter snapshot. |

Shared spot, rates, volatility, maturity, notional and currency-pair settings are persisted in browser `localStorage` and can be exported to or imported from a JSON file. Selecting a currency pair applies its pip, delta, ATM and butterfly conventions. Starting values are samples, not market data.

<table><tr><td width="50%"><img src="docs/images/smile.jpg" alt="Volatility smile"></td><td width="50%"><img src="docs/images/pnl.jpg" alt="PnL attribution"></td></tr><tr><td><img src="docs/images/structures.jpg" alt="Client structures"></td><td><img src="docs/images/dates.jpg" alt="Value dates and broken-date swap points"></td></tr></table>

## Getting started

Install Node.js (20.19+, 22.12+ or 24+) and npm, then:

```bash
git clone https://github.com/flukier1016/fx-desk-toolkit.git
cd fx-desk-toolkit
npm ci
npm run dev
```

Open the local address printed by Vite. Use `Alt` + left/right arrows to switch tools, or add a tool name such as `#ndf` to the address to open it directly. To create and check the portable build:

```bash
npm test
npm run build
npm run check:offline   # opens the file in headless Chrome with no network
```

Open `dist/index.html` directly or copy that file to another machine. The application performs calculations locally, and a content security policy in the file makes the browser refuse any outgoing request; saved settings, positions and drafts remain in the browser's local storage. Clearing browser storage can remove them, so export a JSON backup when needed.

## Validation and limitations

The TypeScript pricing engine has Vitest checks for parity identities, limiting cases, delta/strike and CIP round trips, numerical Greeks and reference values. The suite has 422 tests; between them they reproduce 471 values printed in published papers, textbooks and the QuantLib test suite. The in-app engine check runs 26 of these checks in the browser. These tests help catch implementation errors; passing them does not prove every input, market convention or model assumption is correct.

The project is for education and independent checks, not investment advice or a substitute for a trading system. Model and convention limitations, including the approximate smile correction for barriers and touches, payout conventions and a holiday table that ends on December 31, 2027, are documented in [ARCHITECTURE.md](ARCHITECTURE.md) (Chinese).

## Development

The stack is Vite, React, TypeScript, Tailwind CSS and Vitest. Pricing functions live in `src/lib`; UI tools live in `src`. Add numerical tests when changing formulas, and check the shared currency conventions in `src/lib/conventions.ts`. See [ARCHITECTURE.md](ARCHITECTURE.md) for the engine layers and extension guide, and [CHANGELOG.md](CHANGELOG.md) for project history.

## License

[MIT](LICENSE).
