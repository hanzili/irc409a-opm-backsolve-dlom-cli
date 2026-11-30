import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  VAL409A_PRESETS,
  blackScholesCall,
  blackScholesPut,
  buildOpmBreakpointSkeletons,
  computeChaffeDlom,
  computeCombinedDiscount,
  computeDlomModels,
  computeFinnertyDlom,
  computeLongstaffDlom,
  computeVal409aModel,
  evaluateDeterministicWaterfall,
  evaluateOpmAtEquityValue,
  getPresetById,
  normalCdf,
  normalPdf,
  normalizeModelInput,
  resolvePresetId,
  solveOpmBacksolve,
} from "../src/engine.mjs";
import {
  formatDlocCsv,
  formatDlocMarkdown,
  formatDlomCsv,
  formatDlomMarkdown,
  formatFullReportMarkdown,
  formatOpmCsv,
  formatOpmMarkdown,
  formatReportCsv,
  formatSensitivityCsv,
  formatSensitivityMarkdown,
} from "../src/formatters.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CLI = path.join(ROOT, "bin", "cli.mjs");

function assertClose(actual, expected, tol = 1e-4, msg = "") {
  assert.ok(
    Number.isFinite(actual),
    `${msg ? `${msg}: ` : ""}expected finite number, got ${actual}`
  );
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${msg ? `${msg}: ` : ""}expected ${actual} to be within ${tol} of ${expected} (diff=${Math.abs(actual - expected)})`
  );
}

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    encoding: "utf8",
  });
}

// ============================================================================
// 1. NORMAL DISTRIBUTION & BLACK-SCHOLES-MERTON CORE MATH
// ============================================================================

describe("Normal Distribution & Black-Scholes-Merton Core Math", () => {
  it("1. normalCdf is exact at 0, symmetric, and bounded in [0, 1]", () => {
    assertClose(normalCdf(0), 0.5, 1e-7);
    assertClose(normalCdf(1.96), 0.9750021, 1e-5);
    assertClose(normalCdf(-1.96) + normalCdf(1.96), 1.0, 1e-7);
    assert.equal(normalCdf(Infinity), 1);
    assert.equal(normalCdf(-Infinity), 0);
    assertClose(normalPdf(0), 1 / Math.sqrt(2 * Math.PI), 1e-7);
  });

  it("2. enforces exact Black-Scholes Put-Call Parity across strikes & maturities", () => {
    const cases = [
      { S: 100, K: 100, T: 1.0, r: 0.045, sigma: 0.5, q: 0 },
      { S: 35_000_000, K: 15_000_000, T: 3.0, r: 0.0425, sigma: 0.6, q: 0 },
      { S: 25_000_000, K: 48_000_000, T: 2.5, r: 0.04, sigma: 0.72, q: 0.02 },
      { S: 10_000_000, K: 10_000_000, T: 4.0, r: 0.035, sigma: 0.35, q: 0.03 },
    ];
    for (const c of cases) {
      const call = blackScholesCall(c.S, c.K, c.T, c.r, c.sigma, c.q);
      const put = blackScholesPut(c.S, c.K, c.T, c.r, c.sigma, c.q);
      const rhs = c.S * Math.exp(-c.q * c.T) - c.K * Math.exp(-c.r * c.T);
      assertClose(call - put, rhs, 1e-2, "Put-Call parity");
    }
  });

  it("3. handles BSM boundary conditions (K=0, K=Infinity, T=0, sigma=0, S=0)", () => {
    assertClose(blackScholesCall(50, 0, 2, 0.04, 0.5), 50, 1e-6);
    assert.equal(blackScholesCall(50, Infinity, 2, 0.04, 0.5), 0);
    assertClose(blackScholesCall(50, 40, 0, 0.04, 0.5), 10, 1e-6);
    assertClose(blackScholesPut(50, 60, 0, 0.04, 0.5), 10, 1e-6);
    assert.equal(blackScholesPut(50, 0, 2, 0.04, 0.5), 0);
    assert.equal(blackScholesCall(0, 10, 2, 0.04, 0.5), 0);
    assertClose(blackScholesPut(0, 10, 2, 0.04, 0.5), 10 * Math.exp(-0.08), 1e-6);
  });
});

// ============================================================================
// 2. AICPA OPM EXIT BREAKPOINTS & VALUE CONSERVATION
// ============================================================================

describe("AICPA OPM Exit Breakpoints & Value Conservation", () => {
  it("4. constructs single open tranche for 1-class Family LLC", () => {
    const preset = getPresetById("family_llc_form709");
    const sk = buildOpmBreakpointSkeletons(preset.inputs.shareClasses);
    assert.equal(sk.length, 1);
    assert.equal(sk[0].strikeStart, 0);
    assert.equal(sk[0].strikeEnd, null);
    assertClose(sk[0].allocationPctByClass.llc_units, 1, 1e-8);
  });

  it("5. constructs stacked seniority tiers, option exercise, and preferred conversions", () => {
    const preset = getPresetById("series_a_saas");
    const sk = buildOpmBreakpointSkeletons(preset.inputs.shareClasses);
    assert.equal(sk.length, 6);
    assert.equal(sk[0].strikeStart, 0);
    assertClose(sk[0].strikeEnd, 12_000_000, 0.01);
    assertClose(sk[1].strikeEnd, 17_000_000, 0.01);
    assert.equal(sk[sk.length - 1].strikeEnd, null);
  });

  it("6. combines pari passu preferred rounds into a single shared preference tranche", () => {
    const classes = [
      {
        id: "c",
        name: "Common",
        kind: "common",
        shares: 5_000_000,
        issuePrice: 0,
        liquidationMultiple: 0,
        seniority: 0,
        participating: false,
        participationCapMultiple: null,
        isBacksolveAnchor: false,
      },
      {
        id: "s",
        name: "Seed",
        kind: "preferred",
        shares: 2_000_000,
        issuePrice: 2.0,
        liquidationMultiple: 1.0,
        seniority: 1,
        participating: false,
        participationCapMultiple: null,
        isBacksolveAnchor: false,
      },
      {
        id: "a",
        name: "Series A",
        kind: "preferred",
        shares: 3_000_000,
        issuePrice: 4.0,
        liquidationMultiple: 1.0,
        seniority: 1,
        participating: false,
        participationCapMultiple: null,
        isBacksolveAnchor: true,
      },
    ];
    const sk = buildOpmBreakpointSkeletons(classes);
    assertClose(sk[0].strikeEnd, 16_000_000, 0.01);
    assertClose(sk[0].allocationPctByClass.s, 0.25, 1e-6);
    assertClose(sk[0].allocationPctByClass.a, 0.75, 1e-6);
  });

  it("7. builds both Cap-Hit and Above-Cap Conversion breakpoints for Capped Participating Preferred", () => {
    const preset = getPresetById("series_b_participating");
    const sk = buildOpmBreakpointSkeletons(preset.inputs.shareClasses);
    assert.equal(
      sk.some((b) => b.triggerDescription.includes("Hits 3.0x Cap")),
      true
    );
    assert.equal(
      sk.some((b) => b.triggerDescription.includes("Converts Above Cap")),
      true
    );
  });

  it("8. uncapped participating preferred remains active in final infinity tranche", () => {
    const classes = [
      {
        id: "c",
        name: "Common",
        kind: "common",
        shares: 6_000_000,
        issuePrice: 0,
        liquidationMultiple: 0,
        seniority: 0,
        participating: false,
        participationCapMultiple: null,
        isBacksolveAnchor: false,
      },
      {
        id: "p",
        name: "Series A Uncapped Part",
        kind: "preferred",
        shares: 4_000_000,
        issuePrice: 2.5,
        liquidationMultiple: 1.0,
        seniority: 1,
        participating: true,
        participationCapMultiple: null,
        isBacksolveAnchor: true,
      },
    ];
    const sk = buildOpmBreakpointSkeletons(classes);
    assert.equal(sk.length, 2);
    assertClose(sk[0].strikeEnd, 10_000_000, 0.01);
    assert.equal(sk[1].strikeEnd, null);
    assertClose(sk[1].allocationPctByClass.c, 0.6, 1e-6);
    assertClose(sk[1].allocationPctByClass.p, 0.4, 1e-6);
  });

  it("9. conserves 100.0000% of equity value V0 across OPM tranches and classes", () => {
    const preset = getPresetById("series_b_participating");
    const sk = buildOpmBreakpointSkeletons(preset.inputs.shareClasses);
    const V0 = 75_000_000;
    const ev = evaluateOpmAtEquityValue(
      preset.inputs.shareClasses,
      sk,
      V0,
      2.75,
      0.043,
      0.62
    );
    assertClose(ev.trancheTotalValue, V0, 0.01);
    assertClose(ev.allocatedTotalValueSum, V0, 0.01);
    assert.ok(ev.conservationVariance < 1e-4);
  });

  it("10. deterministic exit waterfall conserves exact equity value V at every exit level", () => {
    const preset = getPresetById("series_b_participating");
    const sk = buildOpmBreakpointSkeletons(preset.inputs.shareClasses);
    for (const V of [5_000_000, 25_000_000, 60_000_000, 220_000_000, 500_000_000]) {
      const wf = evaluateDeterministicWaterfall(preset.inputs.shareClasses, sk, V);
      const sum = Object.values(wf.valueByClassId).reduce((a, b) => a + b, 0);
      assertClose(sum, V, 0.01);
    }
  });
});

// ============================================================================
// 3. OPM BACKSOLVE SOLVER CONVERGENCE & COMPARATIVE STATICS
// ============================================================================

describe("OPM Backsolve Solver Convergence & Comparative Statics", () => {
  it("11. reconciles Series A $4.00 anchor preferred price to < $0.0001 precision", () => {
    const preset = getPresetById("series_a_saas");
    const opm = solveOpmBacksolve(
      preset.inputs.shareClasses,
      preset.inputs.timeToLiquidityYears,
      preset.inputs.riskFreeRate,
      preset.inputs.volatility
    );
    assert.equal(opm.converged, true);
    assert.ok(opm.anchorPriceError < 0.0001);
    assertClose(opm.anchorSolvedPrice, 4.0, 1e-4);
    assert.ok(opm.impliedTotalEquityValue < opm.postMoneyHeadlineValue);
  });

  it("12. reconciles Series B Participating $8.00 anchor preferred to < $0.0001 precision", () => {
    const preset = getPresetById("series_b_participating");
    const opm = solveOpmBacksolve(
      preset.inputs.shareClasses,
      preset.inputs.timeToLiquidityYears,
      preset.inputs.riskFreeRate,
      preset.inputs.volatility
    );
    assert.equal(opm.converged, true);
    assert.ok(opm.anchorPriceError < 0.0001);
    assertClose(opm.anchorSolvedPrice, 8.0, 1e-4);
  });

  it("13. participating preferred yields lower common FMV than identical non-participating preferred", () => {
    const preset = getPresetById("series_b_participating");
    const partOpm = solveOpmBacksolve(
      preset.inputs.shareClasses,
      preset.inputs.timeToLiquidityYears,
      preset.inputs.riskFreeRate,
      preset.inputs.volatility
    );
    const nonPartClasses = preset.inputs.shareClasses.map((c) =>
      c.id === "series_b"
        ? { ...c, participating: false, participationCapMultiple: null }
        : c
    );
    const nonPartOpm = solveOpmBacksolve(
      nonPartClasses,
      preset.inputs.timeToLiquidityYears,
      preset.inputs.riskFreeRate,
      preset.inputs.volatility
    );
    assert.ok(partOpm.preDlomCommonPerShare < nonPartOpm.preDlomCommonPerShare);
    assert.ok(partOpm.impliedTotalEquityValue < nonPartOpm.impliedTotalEquityValue);
  });

  it("14. increasing liquidation preference from 1x to 2x reduces common FMV", () => {
    const preset = getPresetById("series_a_saas");
    const opm1x = solveOpmBacksolve(preset.inputs.shareClasses, 3.0, 0.0425, 0.58);
    const classes2x = preset.inputs.shareClasses.map((c) =>
      c.id === "series_a" ? { ...c, liquidationMultiple: 2.0 } : c
    );
    const opm2x = solveOpmBacksolve(classes2x, 3.0, 0.0425, 0.58);
    assert.ok(opm2x.preDlomCommonPerShare < opm1x.preDlomCommonPerShare);
  });

  it("15. senior stacked Series A yields lower common FMV than pari passu Series A", () => {
    const preset = getPresetById("series_a_saas");
    const seniorOpm = solveOpmBacksolve(preset.inputs.shareClasses, 3.0, 0.0425, 0.58);
    const pariClasses = preset.inputs.shareClasses.map((c) =>
      c.id === "series_a" ? { ...c, seniority: 1 } : c
    );
    const pariOpm = solveOpmBacksolve(pariClasses, 3.0, 0.0425, 0.58);
    assert.ok(seniorOpm.preDlomCommonPerShare < pariOpm.preDlomCommonPerShare);
  });

  it("16. reproduces exact published 8M Common / 2M Series A ($2.50) Non-Part vs Part benchmark", () => {
    const baseClasses = [
      {
        id: "common",
        name: "Common",
        kind: "common",
        shares: 8_000_000,
        issuePrice: 0,
        liquidationMultiple: 0,
        seniority: 0,
        participating: false,
        participationCapMultiple: null,
        isBacksolveAnchor: false,
      },
      {
        id: "pref",
        name: "Series A",
        kind: "preferred",
        shares: 2_000_000,
        issuePrice: 2.5,
        liquidationMultiple: 1.0,
        seniority: 1,
        participating: false,
        participationCapMultiple: null,
        isBacksolveAnchor: true,
      },
    ];
    const nonPart = solveOpmBacksolve(baseClasses, 3.0, 0.0425, 0.65);
    assertClose(nonPart.impliedTotalEquityValue, 16_320_844.77, 1.0);
    assertClose(nonPart.preDlomCommonPerShare, 1.4151, 1e-4);

    const partClasses = baseClasses.map((c) =>
      c.id === "pref" ? { ...c, participating: true } : c
    );
    const part = solveOpmBacksolve(partClasses, 3.0, 0.0425, 0.65);
    assertClose(part.impliedTotalEquityValue, 10_809_293.96, 1.0);
    assertClose(part.preDlomCommonPerShare, 0.7262, 1e-4);
  });
});

// ============================================================================
// 4. MULTI-MODEL DLOM (CHAFFE 1993, FINNERTY 2012, LONGSTAFF 1995)
// ============================================================================

describe("Multi-Model DLOM (Chaffe 1993, Finnerty 2012, Longstaff 1995)", () => {
  it("17. reproduces published Finnerty (2012) Table 1 benchmark values", () => {
    assertClose(computeFinnertyDlom(0.3, 1.0, 0), 0.0693, 1e-3);
    assertClose(computeFinnertyDlom(0.6, 2.0, 0), 0.1993, 1e-3);
    assertClose(computeFinnertyDlom(0.6, 3.0, 0), 0.2463, 1e-3);
    assertClose(computeFinnertyDlom(0.65, 3.0, 0), 0.2681, 1e-3);
  });

  it("18. reproduces published Longstaff (1995) lookback upper bound", () => {
    const l1 = computeLongstaffDlom(0.3, 1.0);
    assertClose(l1.raw, 0.2628, 1e-3);
    assert.equal(l1.exceeded100, false);
    assertClose(l1.capped, 0.2628, 1e-3);
  });

  it("19. enforces Finnerty <= Chaffe <= Longstaff across standard 409A parameters", () => {
    const grid = [
      { sigma: 0.35, T: 2.0, r: 0.04 },
      { sigma: 0.5, T: 2.5, r: 0.0425 },
      { sigma: 0.6, T: 3.0, r: 0.0425 },
      { sigma: 0.75, T: 3.0, r: 0.045 },
      { sigma: 0.85, T: 2.0, r: 0.04 },
    ];
    for (const g of grid) {
      const f = computeFinnertyDlom(g.sigma, g.T, 0);
      const c = computeChaffeDlom(g.sigma, g.T, g.r, 0);
      const l = computeLongstaffDlom(g.sigma, g.T).capped;
      assert.ok(f <= c, `Finnerty ${f} <= Chaffe ${c}`);
      assert.ok(c <= l, `Chaffe ${c} <= Longstaff ${l}`);
    }
  });

  it("20. caps Longstaff at 100% and sets exceeded100 flag at high volatility", () => {
    const ls = computeLongstaffDlom(0.65, 3.0);
    assert.ok(ls.raw > 1.25);
    assert.equal(ls.capped, 1.0);
    assert.equal(ls.exceeded100, true);
  });

  it("21. positive dividend yield q reduces Finnerty DLOM", () => {
    const f0 = computeFinnertyDlom(0.45, 3.0, 0);
    const f3 = computeFinnertyDlom(0.45, 3.0, 0.03);
    assert.ok(f3 < f0);
  });

  it("22. DLOM model selector switches active rate across all 5 modes", () => {
    const base = {
      volatility: 0.58,
      timeToLiquidityYears: 3.0,
      dlomRestrictionYears: 3.0,
      syncDlomTermWithOpm: true,
      riskFreeRate: 0.0425,
      dividendYield: 0,
      customDlomPct: 0.27,
    };
    const mF = computeDlomModels({ ...base, dlomModel: "finnerty" });
    const mC = computeDlomModels({ ...base, dlomModel: "chaffe" });
    const mL = computeDlomModels({ ...base, dlomModel: "longstaff" });
    const mB = computeDlomModels({ ...base, dlomModel: "blend_fc" });
    const mX = computeDlomModels({ ...base, dlomModel: "custom" });

    assertClose(mF.selectedDlom, mF.finnertyDlom, 1e-6);
    assertClose(mC.selectedDlom, mC.chaffeDlom, 1e-6);
    assertClose(mL.selectedDlom, mL.longstaffCappedDlom, 1e-6);
    assertClose(mB.selectedDlom, 0.5 * (mF.finnertyDlom + mC.chaffeDlom), 1e-6);
    assertClose(mX.selectedDlom, 0.27, 1e-6);
  });

  it("23. handles zero volatility / zero term / tiny x Taylor branch safely", () => {
    assert.equal(computeFinnertyDlom(0, 3), 0);
    assert.equal(computeChaffeDlom(0.5, 0, 0.04), 0);
    assert.equal(computeLongstaffDlom(0, 2).capped, 0);
    const tiny = computeFinnertyDlom(0.005, 1.0, 0);
    assert.ok(tiny > 0 && tiny < 0.01);
  });
});

// ============================================================================
// 5. MULTIPLICATIVE DLOC x DLOM & FORM 709 AUDIT CHECK
// ============================================================================

describe("Multiplicative DLOC x DLOM & Form 709 Audit Check", () => {
  it("24. computes exact 1 - (1 - 0.15)(1 - 0.25) = 36.25% (NOT naive 40.00%)", () => {
    const res = computeCombinedDiscount(0.15, 0.25, 10_000_000, 0.2);
    assertClose(res.combinedMultiplicativeDiscount, 0.3625, 1e-6);
    assertClose(res.naiveAdditiveDiscount, 0.4, 1e-6);
    assertClose(res.additiveOverstatementError, 0.0375, 1e-6);
    assert.equal(res.hasAdditiveAuditRisk, true);
  });

  it("25. computes exact Family LLC 20% gift block dollar waterfall ($1,275,000 FMV)", () => {
    const res = computeCombinedDiscount(0.15, 0.25, 10_000_000, 0.2);
    assertClose(res.undiscountedBlockValue, 2_000_000, 0.01);
    assertClose(res.dlocDollarReduction, 300_000, 0.01);
    assertClose(res.postDlocMinorityBlockValue, 1_700_000, 0.01);
    assertClose(res.dlomDollarReduction, 425_000, 0.01);
    assertClose(res.finalDiscountedBlockFmv, 1_275_000, 0.01);
    assertClose(res.totalValuationDiscountDollars, 725_000, 0.01);
    assertClose(res.naiveErroneousBlockFmv, 1_200_000, 0.01);
    assertClose(res.irsAuditExposureDollars, 75_000, 0.01);
  });

  it("26. sets hasAdditiveAuditRisk = false when DLOC = 0%", () => {
    const res = computeCombinedDiscount(0, 0.24, 30_000_000, 0.1);
    assert.equal(res.hasAdditiveAuditRisk, false);
    assertClose(res.combinedMultiplicativeDiscount, 0.24, 1e-6);
    assert.equal(res.additiveOverstatementError, 0);
    assert.equal(res.irsAuditExposureDollars, 0);
  });
});

// ============================================================================
// 6. GPC MARKET COMPS, PWERM & METHOD BLENDING
// ============================================================================

describe("GPC Market Comps, PWERM & Method Blending", () => {
  it("27. forces 100% EV/ARR weight automatically when EBITDA <= 0", () => {
    const preset = getPresetById("series_a_saas");
    const res = computeVal409aModel({
      ...preset.inputs,
      gpc: { ...preset.inputs.gpc, ebitda: -5_000_000, arrMultipleWeight: 0.4 },
    });
    assert.equal(res.gpc.effectiveArrWeight, 1);
    assert.equal(res.gpc.effectiveEbitdaWeight, 0);
  });

  it("28. blends EV/ARR and EV/EBITDA with haircut and Cash - Debt bridge", () => {
    const preset = getPresetById("pre_ipo_pwerm");
    const res = computeVal409aModel(preset.inputs);
    assertClose(res.gpc.rawEnterpriseValue, 320_400_000, 1);
    assertClose(res.gpc.adjustedEnterpriseValue, 272_340_000, 1);
    assertClose(res.gpc.impliedTotalEquityValue, 309_340_000, 1);
  });

  it("29. respects Direct Control NAV Override for Family LLC preset", () => {
    const preset = getPresetById("family_llc_form709");
    const res = computeVal409aModel(preset.inputs);
    assert.equal(res.gpc.usedDirectNav, true);
    assert.equal(res.gpc.impliedTotalEquityValue, 10_000_000);
    assertClose(res.final409aStrikePerShare, 6.375, 1e-4);
  });

  it("30. validates PWERM probability sum = 100% and computes discounted payouts", () => {
    const preset = getPresetById("pre_ipo_pwerm");
    const res = computeVal409aModel(preset.inputs);
    assert.equal(res.pwerm.probabilityValid, true);
    assertClose(res.pwerm.probabilitySum, 1.0, 1e-6);
    assert.ok(res.pwerm.weightedPreDlomCommonPerShare > 5);
    assert.ok(
      res.pwerm.scenarios[0].presentValueCommonPerShare <
        res.pwerm.scenarios[0].futureCommonPerShare
    );
  });

  it("31. flags invalid PWERM probability sum when probabilities != 100%", () => {
    const preset = getPresetById("pre_ipo_pwerm");
    const res = computeVal409aModel({
      ...preset.inputs,
      pwermScenarios: preset.inputs.pwermScenarios.map((s) => ({
        ...s,
        probability: 0.2,
      })),
    });
    assert.equal(res.pwerm.probabilityValid, false);
    assertClose(res.pwerm.probabilitySum, 0.6, 1e-6);
  });

  it("32. normalizes method blend weights and flags when sum != 100%", () => {
    const preset = getPresetById("series_a_saas");
    const res = computeVal409aModel({
      ...preset.inputs,
      weightOpmBacksolve: 0.5,
      weightGpcComps: 0.25,
      weightPwerm: 0,
    });
    assert.equal(res.weightValid, false);
    assertClose(
      res.normWeightOpm + res.normWeightGpc + res.normWeightPwerm,
      1.0,
      1e-6
    );
  });
});

// ============================================================================
// 7. 5x5 SENSITIVITY MATRIX, PRESETS, SAMPLES & NORMALIZATION
// ============================================================================

describe("5x5 Sensitivity Matrix, Presets, Samples & Normalization", () => {
  it("33. generates exact 5x5 sensitivity grid with center cell matching base strike", () => {
    const preset = getPresetById("series_a_saas");
    const res = computeVal409aModel(preset.inputs);
    assert.equal(res.sensitivity.volatilities.length, 5);
    assert.equal(res.sensitivity.terms.length, 5);
    assert.equal(res.sensitivity.rows.length, 5);
    assert.equal(res.sensitivity.rows[2][2].isBase, true);
    assertClose(
      res.sensitivity.rows[2][2].finalCommonStrike,
      res.final409aStrikePerShare,
      1e-4
    );
  });

  it("34. resolves all 4 preset aliases and computes valid results across all 4 presets", () => {
    assert.equal(resolvePresetId("series-a"), "series_a_saas");
    assert.equal(resolvePresetId("series-b"), "series_b_participating");
    assert.equal(resolvePresetId("family-llc"), "family_llc_form709");
    assert.equal(resolvePresetId("pre-ipo"), "pre_ipo_pwerm");
    assert.equal(resolvePresetId("unknown-preset"), null);

    assert.equal(VAL409A_PRESETS.length, 4);
    const rA = computeVal409aModel(getPresetById("series-a").inputs);
    const rB = computeVal409aModel(getPresetById("series-b").inputs);
    const rL = computeVal409aModel(getPresetById("family-llc").inputs);
    const rP = computeVal409aModel(getPresetById("pre-ipo").inputs);

    assert.equal(rA.opm.converged, true);
    assert.ok(rA.commonToPreferredRatio > 0.25 && rA.commonToPreferredRatio < 0.45);
    assert.equal(rB.opm.converged, true);
    assert.ok(rB.commonToPreferredRatio > 0.15 && rB.commonToPreferredRatio < 0.4);
    assertClose(rL.dlocDlom.combinedMultiplicativeDiscount, 0.3625, 1e-6);
    assertClose(rL.dlocDlom.finalDiscountedBlockFmv, 1_275_000, 1);
    assert.equal(rP.opm.converged, true);
    assert.ok(rP.commonToPreferredRatio > 0.55);
    assert.equal(rP.ratioBenchmarkStatus, "late_pre_ipo");
  });

  it("35. loads and computes all 4 JSON files in samples/ cleanly", () => {
    const sampleFiles = [
      "series-a-saas.json",
      "series-b-participating.json",
      "family-llc-form709.json",
      "pre-ipo-pwerm.json",
    ];
    for (const file of sampleFiles) {
      const abs = path.join(ROOT, "samples", file);
      assert.equal(fs.existsSync(abs), true, `Missing sample: ${file}`);
      const raw = JSON.parse(fs.readFileSync(abs, "utf8"));
      const res = computeVal409aModel(normalizeModelInput(raw));
      assert.ok(res.final409aStrikePerShare > 0);
      assert.equal(res.opm.converged, true);
    }
  });

  it("36. normalizeModelInput handles partial inputs & blend alias safely", () => {
    const norm = normalizeModelInput({
      companyName: "Partial Co",
      dlomModel: "blend",
      volatility: 0.7,
    });
    assert.equal(norm.companyName, "Partial Co");
    assert.equal(norm.dlomModel, "blend_fc");
    assert.equal(norm.volatility, 0.7);
    assert.ok(norm.shareClasses.length > 0);
  });
});

// ============================================================================
// 8. MARKDOWN & CSV FORMATTERS
// ============================================================================

describe("Markdown & CSV Formatters", () => {
  it("37. formats Markdown sections cleanly for full report, opm, dlom, dloc, sensitivity", () => {
    const res = computeVal409aModel(getPresetById("series-b").inputs);
    assert.ok(formatFullReportMarkdown(res).includes("Valuation Method Blending"));
    assert.ok(formatOpmMarkdown(res).includes("Black-Scholes Breakpoint Tranches"));
    assert.ok(formatDlomMarkdown(res).includes("Finnerty (2012) Average-Strike Put"));
    assert.ok(formatDlocMarkdown(res).includes("Minority Gift Block Waterfall"));
    assert.ok(formatSensitivityMarkdown(res).includes("5×5 Volatility"));
  });

  it("38. formats valid CSV tables for report, opm, dlom, dloc, and 25-row sensitivity", () => {
    const res = computeVal409aModel(getPresetById("series-a").inputs);
    assert.ok(formatReportCsv(res).startsWith("section,metric,value,unit\n"));
    assert.ok(formatOpmCsv(res).startsWith("tranche_index,label,trigger_description"));
    assert.equal(formatDlomCsv(res).trim().split("\n").length, 6);
    assert.ok(formatDlocCsv(res).includes("combined_multiplicative_discount_pct"));
    assert.equal(formatSensitivityCsv(res).trim().split("\n").length, 26); // 1 header + 25 cells
  });
});

// ============================================================================
// 9. CLI END-TO-END SUBPROCESS & CI GUARDRAIL TESTS
// ============================================================================

describe("CLI End-to-End Subprocess & CI Guardrails", () => {
  it("39. --help and --version print expected output and exit 0", () => {
    const h = runCli(["--help"]);
    assert.equal(h.status, 0);
    assert.ok(h.stdout.includes("val409a v1.0.0"));
    assert.ok(h.stdout.includes("https://val409a.hanzilla.co"));

    const v = runCli(["--version"]);
    assert.equal(v.status, 0);
    assert.equal(v.stdout.trim(), "1.0.0");
  });

  it("40. --demo runs Series A preset and outputs full Markdown report", () => {
    const res = runCli(["--demo"]);
    assert.equal(res.status, 0);
    assert.ok(res.stdout.includes("CloudLedger Analytics, Inc."));
    assert.ok(res.stdout.includes("100% V₀ Value Conservation"));
  });

  it("41. --preset, --dlom, --vol (pct & decimal), and --term overrides work cleanly", () => {
    const rPct = runCli([
      "dlom",
      "--preset",
      "series-a",
      "--dlom",
      "chaffe",
      "--vol",
      "65",
      "--term",
      "3",
      "--json",
    ]);
    assert.equal(rPct.status, 0);
    const jPct = JSON.parse(rPct.stdout);
    assert.equal(jPct.dlom.selectedModel, "chaffe");
    assertClose(jPct.dlom.volatility, 0.65, 1e-6);
    assertClose(jPct.dlom.termYears, 3.0, 1e-6);
    assertClose(jPct.dlom.selectedDlom, jPct.dlom.chaffeDlom, 1e-6);

    const rDec = runCli([
      "dlom",
      "--preset",
      "series-a",
      "--dlom",
      "blend",
      "--vol",
      "0.65",
      "--term",
      "3.0",
      "--json",
    ]);
    assert.equal(rDec.status, 0);
    const jDec = JSON.parse(rDec.stdout);
    assert.equal(jDec.dlom.selectedModel, "blend_fc");
    assertClose(jDec.dlom.volatility, 0.65, 1e-6);
    assertClose(
      jDec.dlom.selectedDlom,
      0.5 * (jDec.dlom.finnertyDlom + jDec.dlom.chaffeDlom),
      1e-6
    );
  });

  it("42. all subcommands (report, opm, dlom, dloc, sensitivity, sample) execute cleanly", () => {
    for (const cmd of ["report", "opm", "dlom", "dloc", "sensitivity"]) {
      const r = runCli([cmd, "--preset", "series-b", "--json"]);
      assert.equal(r.status, 0, `${cmd} failed: ${r.stderr}`);
      const parsed = JSON.parse(r.stdout);
      assert.equal(typeof parsed, "object");
    }
    const sampleRes = runCli(["sample", "--preset", "family-llc"]);
    assert.equal(sampleRes.status, 0);
    const sampleJson = JSON.parse(sampleRes.stdout);
    assert.equal(sampleJson.companyName, "Meridian Family Holdings, LLC");
  });

  it("43. --input and -o/--output write CSV cleanly to disk", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "val409a-test-"));
    const outFile = path.join(tmpDir, "sens.csv");
    try {
      const r = runCli([
        "sensitivity",
        "--input",
        "samples/series-a-saas.json",
        "--csv",
        "-o",
        outFile,
      ]);
      assert.equal(r.status, 0);
      const csv = fs.readFileSync(outFile, "utf8");
      assert.equal(csv.trim().split("\n").length, 26);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("44. CI guardrail --fail-on-high-ratio exits 2 on Pre-IPO (>55%) and 0 on Series A", () => {
    const preIpo = runCli(["--preset", "pre-ipo", "--fail-on-high-ratio"]);
    assert.equal(preIpo.status, 2);

    const seriesA = runCli(["--preset", "series-a", "--fail-on-high-ratio"]);
    assert.equal(seriesA.status, 0);

    const seriesACustom = runCli([
      "--preset",
      "series-a",
      "--fail-on-high-ratio",
      "--max-ratio",
      "30",
    ]);
    assert.equal(seriesACustom.status, 2);
  });

  it("45. CI guardrail --fail-on-additive-error exits 2 on Family LLC (DLOC>0 & DLOM>0) and 0 on Series A", () => {
    const llc = runCli(["--preset", "family-llc", "--fail-on-additive-error"]);
    assert.equal(llc.status, 2);

    const seriesA = runCli(["--preset", "series-a", "--fail-on-additive-error"]);
    assert.equal(seriesA.status, 0);
  });

  it("46. CI guardrail --fail-on-unconverged exits 0 when converged and 2 when anchor fails convergence", () => {
    const ok = runCli(["--preset", "series-b", "--fail-on-unconverged"]);
    assert.equal(ok.status, 0);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "val409a-unconv-"));
    const badFile = path.join(tmpDir, "unconverged.json");
    try {
      const badModel = getPresetById("series-a").inputs;
      badModel.shareClasses = badModel.shareClasses.map((c) =>
        c.id === "series_a" ? { ...c, issuePrice: 1e305 } : c
      );
      fs.writeFileSync(badFile, JSON.stringify(badModel, null, 2), "utf8");
      const fail = runCli(["--input", badFile, "--fail-on-unconverged"]);
      assert.equal(fail.status, 2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("47. invalid CLI flags and missing files exit cleanly with code 1", () => {
    const badPreset = runCli(["--preset", "does-not-exist"]);
    assert.equal(badPreset.status, 1);
    assert.ok(badPreset.stderr.includes("Unknown --preset"));

    const badDlom = runCli(["--demo", "--dlom", "invalid-model"]);
    assert.equal(badDlom.status, 1);
    assert.ok(badDlom.stderr.includes("Invalid --dlom"));

    const missingFile = runCli(["--input", "samples/no-such-file.json"]);
    assert.equal(missingFile.status, 1);
    assert.ok(missingFile.stderr.includes("Input file not found"));
  });
});
