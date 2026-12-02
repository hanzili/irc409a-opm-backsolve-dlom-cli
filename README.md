# irc409a-opm-backsolve-dlom-cli

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js >= 18](https://img.shields.io/badge/Node.js-%3E%3D18-339933.svg)](https://nodejs.org/)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-0-brightgreen.svg)](package.json)
[![Tests: 47 Passing](https://img.shields.io/badge/Tests-47%20passing-brightgreen.svg)](test/engine.test.mjs)

A zero-dependency, 100% offline Node.js CLI & ESM library (`val409a`) for startup CFOs, valuation analysts, equity compensation teams, and estate-tax advisors running **IRC §409A / ASC 718 stock-option strike valuations** and **IRS Form 709 minority LLC/S-Corp gift valuations** — with **zero cap tables, financing term sheets, ARR projections, or exit scenarios ever leaving your machine**.

> **Try it Free in Your Browser (100% Local, Zero Upload):** Run AICPA OPM Backsolve Black-Scholes breakpoint waterfalls, Finnerty/Chaffe/Longstaff DLOM comparisons, multiplicative Form 709 DLOC×DLOM schedules, PWERM waterfalls, and 5×5 sensitivity heatmaps completely client-side — zero cap-table OAuth or server uploads. Launch **[Valuation409ASheet (`https://val409a.hanzilla.co`)](https://val409a.hanzilla.co)**

> **Need Excel/PDF workpapers for your team?** This CLI is **100% free & MIT-licensed forever**.
> For teammates wanting browser-local 6-tab 409A / Form 709 `.xlsx` & clean Valuation Support Memo PDFs (0 bytes uploaded): **[Valuation409ASheet Free Demo](https://val409a.hanzilla.co)** · **[Request Free 7-Day Team Key](https://val409a.hanzilla.co/?trial=1)** · **[One-Time Pack ($29, 25 exports, No Subscription)](https://buy.stripe.com/dRm5kF3zP5EhcPyfcTgQE0i)** · **[Firm Annual Unlimited ($299/yr, Stripe PDF Invoice)](https://buy.stripe.com/7sYbJ3fix4Ad02M3ubgQE0j)** · Use code **`FIRM20`** at checkout for **20% off**.

**More Local-First Finance Tools:** [All Tools (`tools.hanzilla.co`)](https://tools.hanzilla.co) · [StatementSheet (Bank PDF → Excel)](https://statements.hanzilla.co) · [BookBridge (CSV → QuickBooks `.qbo`)](https://qboconvert.hanzilla.co) · [SuperbillLocal (Zero-PHI Superbills)](https://superbill.hanzilla.co) · [RentRollSheet](https://rentroll.hanzilla.co) · [ASC842Sheet](https://asc842.hanzilla.co) · [CashFlow13Week](https://cashflow13.hanzilla.co) · [CapSheet](https://capsheet.hanzilla.co) · [CostSegSheet](https://costseg.hanzilla.co)

### What It Computes

1. **AICPA Practice Aid OPM Backsolve Black-Scholes Breakpoint Waterfall:** Dynamically builds exact exit breakpoints across Common Stock, Option Pools (with exercise strike `E`), stacked Senior and Pari Passu Preferred tiers, Non-Participating `1x+` Preferred conversions, and Participating Preferred (both uncapped double-dip and capped + above-cap conversion). Runs bisection convergence to `< $0.0001` anchor preferred Original Issue Price (OIP) precision with exact **100.0000% `V0` conservation** (`$0.00` variance across tranches and share classes).
2. **Quantitative Put-Option DLOM Models:** Side-by-side calculation of **Finnerty (2012) Average-Strike Put**, **Chaffe (1993) Protective Put**, **Longstaff (1995) Lookback Upper Bound** (with explicit `>100%` high-volatility cap alert), **50/50 Finnerty/Chaffe Blend**, and **Custom** empirical override.
3. **Multiplicative Combined Discount `1 - (1 - DLOC)(1 - DLOM)` & Form 709 Guardrail:** Enforces Rev. Rul. 59-60 sequential multiplicative discounting for minority LLC / S-Corp transfers, contrasting against the naive additive (`DLOC + DLOM`) audit trap and quantifying exact basis-point overstatement and IRS undervaluation exposure.
4. **GPC Market Comps (`EV/ARR` & `EV/EBITDA`), PWERM Exit Waterfalls & Blended Weighting:** Supports public-peer EV/ARR and EV/EBITDA blends (automatically shifting to 100% EV/ARR when `EBITDA <= 0`), private-company haircuts, Cash − Debt equity bridges, Direct Control NAV overrides, deterministic PWERM exit waterfalls discounted at cost of equity, and normalized `100%` weighting reconciliation.
5. **5×5 Volatility (`σ`) × Time-to-Liquidity (`T`) Sensitivity Matrix:** Stress-tests `σ` across `±15%` and `T` across `±1.0 yr` in a 25-cell grid reporting implied equity value, DLOM, final 409A common strike, and Common-to-Preferred ratio.
6. **CI / Audit Guardrails:** Exit code `2` triggers for automated valuation & equity pipelines (`--fail-on-high-ratio`, `--fail-on-additive-error`, `--fail-on-unconverged`) with Markdown, `--json`, and `--csv` outputs.

## Quickstart

Requires Node.js `>= 18.0.0` (zero runtime dependencies — no `npm install` needed).

```bash
# 1. Run built-in Series A SaaS Startup demo (Full 409A Valuation Report)
node bin/cli.mjs --demo

# 2. Run any of the 4 built-in presets (series-a | series-b | family-llc | pre-ipo)
node bin/cli.mjs --preset series-b
node bin/cli.mjs --preset family-llc
node bin/cli.mjs --preset pre-ipo --json

# 3. Run focused subcommands & volatility / term / DLOM model overrides
node bin/cli.mjs opm --preset series-b
node bin/cli.mjs dlom --demo --dlom chaffe --vol 65 --term 3.0
node bin/cli.mjs dloc --preset family-llc --csv -o out/form709.csv
node bin/cli.mjs sensitivity --input samples/series-a-saas.json --csv

# 4. Run CI / audit guardrails (exit code 2 on trigger)
node bin/cli.mjs --preset pre-ipo --fail-on-high-ratio
node bin/cli.mjs --preset family-llc --fail-on-additive-error
node bin/cli.mjs --preset series-a --fail-on-unconverged

# 5. Export a starter model JSON template
node bin/cli.mjs sample --preset series-b > my-409a-model.json

# 6. Show all subcommands and flags
node bin/cli.mjs --help
```

## Included Synthetic Sample Models (`samples/`)

| File | Preset Alias | Scenario & Key Valuation Outcome |
| --- | :---: | --- |
| [`samples/series-a-saas.json`](samples/series-a-saas.json) | `series-a` | Series A SaaS (`$4.00` OIP, `1x` Non-Part, `65%` OPM / `35%` GPC) — **`$1.4785/sh` (`36.96%` of Pref)**, Finnerty DLOM `23.77%` |
| [`samples/series-b-participating.json`](samples/series-b-participating.json) | `series-b` | Series B Participating (`$8.00` OIP, `1x` Part + `3.0x` Cap, 7 OPM tranches) — **`$1.7376/sh` (`21.72%` of Pref)**, `V0 = $49.28M` vs `$106.0M` post-money |
| [`samples/family-llc-form709.json`](samples/family-llc-form709.json) | `family-llc` | IRS Form 709 `20%` Minority LLC Gift (`$10.0M` NAV) — **`15%` DLOC × `25%` DLOM = `36.25%` (`$1,275,000.00` FMV)** vs naive `40%` (`$75,000` IRS audit risk) |
| [`samples/pre-ipo-pwerm.json`](samples/pre-ipo-pwerm.json) | `pre-ipo` | Late-Stage Pre-IPO Hybrid (`60%` PWERM / `25%` GPC / `15%` OPM) — **`$8.7004/sh` (`69.60%` of `$12.50` Series C Pref)**, `late_pre_ipo` band |

## Verified Example Outputs

### 1. Series B Participating Preferred (`1x` + `3.0x` Cap) OPM Backsolve (`val409a opm --preset series-b`)

```markdown
# AICPA OPM Backsolve & Black-Scholes Breakpoint Waterfall — Vectra Robotics Corp.

- **Valuation Date:** `2026-09-30` | **Term (T):** `2.75 yrs` | **Volatility (σ):** `62.00%` | **Risk-Free Rate (r):** `4.30%`
- **Anchor Preferred:** Series B Preferred (1x Part, 3x Cap) @ **$8.0000** | **Solved Price:** **$8.0000** (Error: `6.76e-8` | Converged: **YES** in 26 iters)
- **Implied Total Equity Value (V₀):** **$49,284,415.98** vs. Headline Post-Money $106,000,000.00 | **Pre-DLOM Common/Sh:** **$2.2970**
- **100% V₀ Value Conservation:** Tranches = $49,284,415.98 | Classes = $49,284,415.98 | Variance = **$0.00**

| Tranche | Trigger / Event | Strike From | Strike To | Tranche Value |
| :---: | --- | ---: | ---: | ---: |
| K1 | Series B Preferred (1x Part, 3x Cap) Liquidation Preference (Seniority 2) | $0 | $25,000,000 | $18,255,727.01 |
| K2 | Series A Preferred (1x Non-Part) Liquidation Preference (Seniority 1) | $25,000,000 | $35,000,000 | $4,753,480.74 |
| K3 | Residual Until Employee Option Pool Exercises ($1.10/sh) | $35,000,000 | $44,487,500 | $3,589,286.83 |
| K4 | Residual Until Series A Preferred (1x Non-Part) Converts to Common ($3.20/sh) | $44,487,500 | $65,750,000 | $5,836,436.76 |
| K5 | Residual Until Series B Preferred (1x Part, 3x Cap) Hits 3.0x Cap ($24.00/sh) | $65,750,000 | $235,350,000 | $13,406,314.87 |
| K6 | Residual Until Series B Preferred (1x Part, 3x Cap) Converts Above Cap ($24.00/sh) | $235,350,000 | $316,350,000 | $1,405,551.04 |
| K7 | Full Pro-Rata Upside (All Classes Converted / Active) | $316,350,000 | ∞ | $2,037,618.72 |
| **TOTAL** | **Exact 100% V₀ Conservation** | — | — | **$49,284,415.98** |
```

### 2. IRS Form 709 Multiplicative `DLOC × DLOM` Guardrail (`val409a dloc --preset family-llc`)

```markdown
- **DLOC:** `15.00%` | **DLOM:** `25.00%` | **Exact Multiplicative Combined Discount:** **36.25%**
- **Naive Additive Trap (`DLOC + DLOM`):** `40.00%` | **Additive Overstatement Error:** **+375 bps** | **IRS Additive Audit Risk Flag:** **ACTIVE (Use Multiplicative Formula!)**

| Waterfall Step | Rate / Basis | Amount | Audit Notes |
| --- | :---: | ---: | --- |
| Undiscounted Control Total Equity (100%) | 100.00% | $10,000,000.00 | Blended total equity / Control NAV |
| Pro-Rata Transfer / Gift Block | 20.00% | $2,000,000.00 | Undiscounted minority block value |
| Less: Discount for Lack of Control (DLOC) | -15.00% | ($300,000.00) | Applied first to control value |
| Minority Marketable Block Value (Post-DLOC) | — | $1,700,000.00 | Base for sequential DLOM application |
| Less: Discount for Lack of Marketability (DLOM) | -25.00% | ($425,000.00) | Applied to post-DLOC value (multiplicative) |
| **Final Discounted Minority Block FMV (Form 709)** | **-36.25%** | **$1,275,000.00** | **Exact `1 - (1 - DLOC)(1 - DLOM)`** |
| *Erroneous Naive Additive Block FMV (Audit Trap)* | *-40.00%* | *$1,200,000.00* | *IRS undervaluation exposure: $75,000.00* |
```

## Programmatic ESM Library API

```js
import fs from "node:fs";
import {
  computeVal409aModel,
  normalizeModelInput,
} from "./src/engine.mjs";

const raw = JSON.parse(
  fs.readFileSync("samples/series-b-participating.json", "utf8")
);
const result = computeVal409aModel(normalizeModelInput(raw));

console.log({
  opmConverged: result.opm.converged,                         // true
  anchorPriceError: result.opm.anchorPriceError,              // < 0.0001
  impliedEquityUsd: Number(result.opm.impliedTotalEquityValue.toFixed(2)), // 49284415.98
  conservationVarianceUsd: result.opm.conservationVariance,   // 0
  finnertyDlomPct: Number((result.dlom.finnertyDlom * 100).toFixed(2)),    // 24.35
  final409aStrikeUsd: Number(result.final409aStrikePerShare.toFixed(4)),   // 1.7376
  commonToPrefPct: Number((result.commonToPreferredRatio * 100).toFixed(2)), // 21.72
});
```

## Important Non-Appraiser & IRC §409A Safe-Harbor Disclaimer

`irc409a-opm-backsolve-dlom-cli` is an **offline mathematical calculation and financial modeling utility** — it is **not** an independent accredited valuation appraiser (ASA / CFA / AICPA ABV / CVA), tax advisor, legal counsel, or an IRC §409A safe-harbor presumption-of-reasonableness opinion.

- To qualify for the **IRC §409A safe-harbor presumption of reasonableness** (shifting the burden of proof to the IRS) or to substantiate **IRS Form 709** gift/estate tax transfers under **Rev. Rul. 59-60**, engage a qualified independent third-party valuation firm prior to granting stock options or filing returns.
- All records in `samples/` and built-in presets are 100% synthetic fictional test data.

## Running Tests

```bash
npm test
# or
node --test
```

## Related Tools

- **[Valuation409ASheet Web Workbench (`https://val409a.hanzilla.co`)](https://val409a.hanzilla.co)** — Interactive 100% browser-local IRC §409A & Form 709 valuation workbench with live OPM breakpoint waterfalls, Finnerty/Chaffe/Longstaff DLOM comparison, multiplicative Form 709 DLOC×DLOM schedules, PWERM + GPC Market Comps blending, 5×5 sensitivity heatmaps, Excel (`.xlsx`), and PDF valuation memos.
- **[Hanzilla Offline Finance & Dev Tools (`https://tools.hanzilla.co`)](https://tools.hanzilla.co)** — Full directory of zero-upload local financial & engineering utilities.

## License

MIT — see [LICENSE](LICENSE).
