/**
 * Zero-dependency, 100% offline IRC §409A & IRS Form 709 Valuation Engine.
 * Exact precision mirror of Valuation409ASheet (https://val409a.hanzilla.co).
 *
 * Implements:
 * - Standard Normal PDF / CDF (Abramowitz & Stegun 7.1.26) & Black-Scholes-Merton Call/Put
 * - AICPA Practice Aid OPM Exit Breakpoint Waterfall (Common, Option Pools w/ strike E,
 *   Senior / Pari Passu Preferred, Non-Participating, Participating & Capped Preferred)
 * - Bisection OPM Backsolve Solver (< $0.0001 anchor OIP precision, 100% V0 conservation)
 * - Quantitative Put-Option DLOM Models: Finnerty (2012), Chaffe (1993), Longstaff (1995),
 *   50/50 Finnerty/Chaffe Blend, and Custom override
 * - Multiplicative Combined Discount 1 - (1 - DLOC)(1 - DLOM) with IRS Form 709 naive
 *   additive (DLOC + DLOM) audit-error guardrail
 * - Guideline Public Company (GPC) Market Comps (EV/ARR, EV/EBITDA, haircut, Cash-Debt bridge,
 *   Direct Control NAV override)
 * - Probability-Weighted Expected Return Method (PWERM) deterministic exit waterfalls
 * - Blended weighting reconciliation & 5x5 Volatility x Time-to-Liquidity sensitivity matrix
 */

const SQRT_2PI = Math.sqrt(2 * Math.PI);
const EPS = 1e-9;

// ============================================================================
// CORE NORMAL & BLACK-SCHOLES-MERTON MATH
// ============================================================================

/**
 * Standard Normal PDF: n(x) = exp(-x^2 / 2) / sqrt(2 * pi)
 */
export function normalPdf(x) {
  return Math.exp(-0.5 * x * x) / SQRT_2PI;
}

/**
 * High-precision Standard Normal CDF N(x) (Abramowitz & Stegun 7.1.26 / erf, max error < 1.5e-7).
 */
export function normalCdf(x) {
  if (!Number.isFinite(x)) return x > 0 ? 1 : 0;
  const sign = x < 0 ? -1 : 1;
  const z = Math.abs(x) / Math.SQRT2;
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;
  const t = 1 / (1 + p * z);
  const poly = ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t;
  const erfApprox = 1 - poly * Math.exp(-z * z);
  const val = 0.5 * (1 + sign * erfApprox);
  return Math.min(1, Math.max(0, val));
}

/**
 * Exact Black-Scholes-Merton European Call Option value.
 */
export function blackScholesCall(S, K, T, r, sigma, q = 0) {
  if (S <= 0) return 0;
  const discQ = Math.exp(-q * Math.max(0, T));
  const discR = Math.exp(-r * Math.max(0, T));
  if (K <= 0) return S * discQ;
  if (!Number.isFinite(K)) return 0;
  if (T <= EPS || sigma <= EPS) {
    return Math.max(0, S * discQ - K * discR);
  }
  const sqrtT = Math.sqrt(T);
  const sigmaSqrtT = sigma * sqrtT;
  const d1 = (Math.log(S / K) + (r - q + 0.5 * sigma * sigma) * T) / sigmaSqrtT;
  const d2 = d1 - sigmaSqrtT;
  return Math.max(0, S * discQ * normalCdf(d1) - K * discR * normalCdf(d2));
}

/**
 * Exact Black-Scholes-Merton European Put Option value.
 */
export function blackScholesPut(S, K, T, r, sigma, q = 0) {
  if (K <= 0) return 0;
  const discQ = Math.exp(-q * Math.max(0, T));
  const discR = Math.exp(-r * Math.max(0, T));
  if (S <= 0) return K * discR;
  if (T <= EPS || sigma <= EPS) {
    return Math.max(0, K * discR - S * discQ);
  }
  const sqrtT = Math.sqrt(T);
  const sigmaSqrtT = sigma * sqrtT;
  const d1 = (Math.log(S / K) + (r - q + 0.5 * sigma * sigma) * T) / sigmaSqrtT;
  const d2 = d1 - sigmaSqrtT;
  return Math.max(0, K * discR * normalCdf(-d2) - S * discQ * normalCdf(-d1));
}

// ============================================================================
// QUANTITATIVE PUT-OPTION DLOM MODELS
// ============================================================================

/**
 * 1. Chaffe (1993) Protective Put DLOM Model:
 *    At-the-money European Put (S=1, K=1) / S
 */
export function computeChaffeDlom(sigma, T, r, q = 0) {
  if (sigma <= EPS || T <= EPS) return 0;
  return Math.min(1, Math.max(0, blackScholesPut(1, 1, T, r, sigma, q)));
}

/**
 * 2. Finnerty (2012) Average-Strike Put DLOM Model (Journal of Derivatives, 2012):
 *    D(v, T) = exp(-qT) * [ N(v*sqrt(T)/2) - N(-v*sqrt(T)/2) ]
 *    where v^2 * T = ln( 2 * (exp(sigma^2 * T) - sigma^2 * T - 1) / (sigma^2 * T)^2 )
 *    Naturally bounds DLOM without Chaffe's high-volatility overshoot.
 */
export function computeFinnertyDlom(sigma, T, q = 0) {
  if (sigma <= EPS || T <= EPS) return 0;
  const x = sigma * sigma * T;
  let v2T;
  if (x < 1e-4) {
    // Stable Taylor expansion: ln(1 + x/3 + x^2/12 + ...) ~ x/3 + x^2/36
    v2T = x / 3 + (x * x) / 36;
  } else {
    const ratio = (2 * (Math.exp(x) - x - 1)) / (x * x);
    v2T = Math.log(Math.max(1, ratio));
  }
  const vSqrtT = Math.sqrt(Math.max(0, v2T));
  const raw = Math.exp(-q * T) * (2 * normalCdf(0.5 * vSqrtT) - 1);
  return Math.min(1, Math.max(0, raw));
}

/**
 * 3. Longstaff (1995) Lookback Put Upper Bound DLOM Model:
 *    Raw = (2 + sigma^2*T/2) * N(sqrt(sigma^2*T)/2) + sqrt(sigma^2*T/(2*pi)) * exp(-sigma^2*T/8) - 1
 *    Note: Assumes perfect market-timing foresight; raw upper bound can exceed 100% when sigma*sqrt(T) > ~0.85.
 */
export function computeLongstaffDlom(sigma, T) {
  if (sigma <= EPS || T <= EPS) {
    return { raw: 0, capped: 0, exceeded100: false };
  }
  const x = sigma * sigma * T;
  const s = Math.sqrt(x);
  const raw =
    (2 + x / 2) * normalCdf(s / 2) +
    (s / SQRT_2PI) * Math.exp(-x / 8) -
    1;
  return {
    raw: Math.max(0, raw),
    capped: Math.min(1, Math.max(0, raw)),
    exceeded100: raw > 1,
  };
}

/**
 * Multi-Model DLOM comparison bundle
 */
export function computeDlomModels(inputs) {
  const sigma = Math.max(0.01, inputs.volatility);
  const T = Math.max(
    0.05,
    inputs.syncDlomTermWithOpm
      ? inputs.timeToLiquidityYears
      : inputs.dlomRestrictionYears
  );
  const r = Math.max(0, inputs.riskFreeRate);
  const q = Math.max(0, inputs.dividendYield || 0);

  const chaffeDlom = computeChaffeDlom(sigma, T, r, q);
  const finnertyDlom = computeFinnertyDlom(sigma, T, q);
  const ls = computeLongstaffDlom(sigma, T);
  const blendFinnertyChaffeDlom = 0.5 * (finnertyDlom + chaffeDlom);
  const customDlom = Math.min(0.85, Math.max(0, inputs.customDlomPct));

  let selectedDlom = finnertyDlom;
  switch (inputs.dlomModel) {
    case "finnerty":
      selectedDlom = finnertyDlom;
      break;
    case "chaffe":
      selectedDlom = chaffeDlom;
      break;
    case "longstaff":
      selectedDlom = ls.capped;
      break;
    case "blend_fc":
      selectedDlom = blendFinnertyChaffeDlom;
      break;
    case "custom":
      selectedDlom = customDlom;
      break;
    default:
      selectedDlom = finnertyDlom;
      break;
  }

  return {
    volatility: sigma,
    termYears: T,
    riskFreeRate: r,
    dividendYield: q,
    chaffeDlom,
    finnertyDlom,
    longstaffRawDlom: ls.raw,
    longstaffCappedDlom: ls.capped,
    longstaffExceeded100: ls.exceeded100,
    blendFinnertyChaffeDlom,
    customDlom,
    selectedModel: inputs.dlomModel,
    selectedDlom,
  };
}

// ============================================================================
// MULTIPLICATIVE COMBINED DISCOUNT (DLOC x DLOM) & FORM 709 AUDIT CHECK
// ============================================================================

/**
 * Exact Multiplicative Combined Discount:
 *    D_combined = 1 - (1 - DLOC)(1 - DLOM)
 * Explicitly contrasts with erroneous naive additive (DLOC + DLOM).
 */
export function computeCombinedDiscount(
  dlocPct,
  dlomPct,
  undiscountedTotalEquity,
  giftBlockPct
) {
  const dloc = Math.min(0.85, Math.max(0, dlocPct));
  const dlom = Math.min(0.85, Math.max(0, dlomPct));
  const blockPct = Math.min(1, Math.max(0, giftBlockPct));

  const combinedMultiplicativeDiscount = 1 - (1 - dloc) * (1 - dlom);
  const naiveAdditiveDiscount = Math.min(1, dloc + dlom);
  const additiveOverstatementError = Math.max(
    0,
    dloc + dlom - combinedMultiplicativeDiscount
  );

  const undiscountedBlockValue = undiscountedTotalEquity * blockPct;
  const dlocDollarReduction = undiscountedBlockValue * dloc;
  const postDlocMinorityBlockValue =
    undiscountedBlockValue - dlocDollarReduction;
  const dlomDollarReduction = postDlocMinorityBlockValue * dlom;
  const finalDiscountedBlockFmv =
    postDlocMinorityBlockValue - dlomDollarReduction;
  const totalValuationDiscountDollars =
    undiscountedBlockValue - finalDiscountedBlockFmv;
  const naiveErroneousBlockFmv =
    undiscountedBlockValue * Math.max(0, 1 - (dloc + dlom));
  const irsAuditExposureDollars = Math.max(
    0,
    finalDiscountedBlockFmv - naiveErroneousBlockFmv
  );

  return {
    dlocPct: dloc,
    dlomPct: dlom,
    combinedMultiplicativeDiscount,
    naiveAdditiveDiscount,
    additiveOverstatementError,
    hasAdditiveAuditRisk: dloc > EPS && dlom > EPS,
    giftBlockPct: blockPct,
    undiscountedTotalEquity,
    undiscountedBlockValue,
    dlocDollarReduction,
    postDlocMinorityBlockValue,
    dlomDollarReduction,
    finalDiscountedBlockFmv,
    totalValuationDiscountDollars,
    naiveErroneousBlockFmv,
    irsAuditExposureDollars,
  };
}

// ============================================================================
// AICPA PRACTICE AID OPM BREAKPOINT WATERFALL & BACKSOLVE SOLVER
// ============================================================================

/**
 * Exact AICPA Practice Aid OPM Exit Breakpoint Builder:
 * Handles arbitrary seniority tiers (including pari passu preferred),
 * option exercise thresholds, non-participating preferred conversion points,
 * and participating preferred (both uncapped and capped + eventual conversion).
 * Guarantees continuous piecewise-linear payoffs summing identically to V at every V >= 0.
 */
export function buildOpmBreakpointSkeletons(shareClasses) {
  const valid = shareClasses.filter((c) => c.shares > 0);
  if (valid.length === 0) return [];

  const skeletons = [];
  const makeZeroMap = () => {
    const m = {};
    for (const c of valid) m[c.id] = 0;
    return m;
  };

  let currentV = 0;

  // Phase 1: Liquidation Preferences by Seniority Descending
  const prefClasses = valid.filter(
    (c) =>
      c.kind === "preferred" && c.issuePrice * c.liquidationMultiple > EPS
  );
  const seniorityLevels = Array.from(
    new Set(prefClasses.map((c) => c.seniority))
  ).sort((a, b) => b - a);

  for (const sen of seniorityLevels) {
    const tierClasses = prefClasses.filter((c) => c.seniority === sen);
    const tierTotalPref = tierClasses.reduce(
      (sum, c) => sum + c.shares * c.issuePrice * c.liquidationMultiple,
      0
    );
    if (tierTotalPref <= EPS) continue;

    const alloc = makeZeroMap();
    for (const c of tierClasses) {
      alloc[c.id] =
        (c.shares * c.issuePrice * c.liquidationMultiple) / tierTotalPref;
    }

    const nextV = currentV + tierTotalPref;
    const names = tierClasses.map((c) => c.name).join(" + ");
    skeletons.push({
      label: `K${skeletons.length + 1}`,
      triggerDescription: `${names} Liquidation Preference (${
        tierClasses.length > 1 ? "Pari Passu " : ""
      }Seniority ${sen})`,
      strikeStart: currentV,
      strikeEnd: nextV,
      allocationPctByClass: alloc,
    });
    currentV = nextV;
  }

  // Phase 2: Residual Participation, Option Exercise, Participation Caps, & Conversions
  const stateMap = {};
  const perShareMap = {};
  const prefPerShareMap = {};
  const capPerShareMap = {};

  for (const c of valid) {
    if (c.kind === "common") {
      stateMap[c.id] = "active";
      perShareMap[c.id] = 0;
    } else if (c.kind === "options") {
      stateMap[c.id] = c.issuePrice <= EPS ? "active" : "waiting_exercise";
      perShareMap[c.id] = 0;
    } else {
      const liqPerShare = Math.max(0, c.issuePrice * c.liquidationMultiple);
      prefPerShareMap[c.id] = liqPerShare;
      perShareMap[c.id] = liqPerShare;

      if (liqPerShare <= EPS) {
        stateMap[c.id] = "active";
      } else if (!c.participating) {
        stateMap[c.id] = "waiting_convert";
      } else if (
        c.participationCapMultiple !== null &&
        c.participationCapMultiple !== undefined &&
        c.participationCapMultiple > 0
      ) {
        const capPS = c.issuePrice * c.participationCapMultiple;
        capPerShareMap[c.id] = capPS;
        if (capPS <= liqPerShare + EPS) {
          // Cap is at or below liquidation pref -> effectively non-participating
          stateMap[c.id] = "waiting_convert";
        } else {
          stateMap[c.id] = "active_capped";
        }
      } else {
        // Uncapped participating preferred: stays active forever alongside common
        stateMap[c.id] = "active";
      }
    }
  }

  let pCommon = 0;
  const maxSteps = valid.length * 4 + 4;

  for (let step = 0; step < maxSteps; step++) {
    // Immediate transitions at zero deltaP
    for (const c of valid) {
      const st = stateMap[c.id];
      if (st === "waiting_exercise" && c.issuePrice <= pCommon + EPS) {
        stateMap[c.id] = "active";
      } else if (
        st === "waiting_convert" &&
        prefPerShareMap[c.id] <= pCommon + EPS
      ) {
        stateMap[c.id] = "active";
      } else if (
        st === "active_capped" &&
        perShareMap[c.id] >= capPerShareMap[c.id] - EPS
      ) {
        stateMap[c.id] = "capped_waiting_convert";
      } else if (
        st === "capped_waiting_convert" &&
        capPerShareMap[c.id] <= pCommon + EPS
      ) {
        stateMap[c.id] = "active";
      }
    }

    const activeClasses = valid.filter(
      (c) => stateMap[c.id] === "active" || stateMap[c.id] === "active_capped"
    );
    const activeShares = activeClasses.reduce((s, c) => s + c.shares, 0);

    // Fallback if no common shares exist at all (e.g., preferred-only cap table)
    if (activeShares <= EPS) {
      const allShares = valid.reduce((s, c) => s + c.shares, 0);
      const alloc = makeZeroMap();
      for (const c of valid) alloc[c.id] = c.shares / allShares;
      skeletons.push({
        label: `K${skeletons.length + 1}`,
        triggerDescription: "Pro-Rata Residual Equity Participation",
        strikeStart: currentV,
        strikeEnd: null,
        allocationPctByClass: alloc,
      });
      break;
    }

    // Find next positive deltaP event
    let minDeltaP = Infinity;
    const eventsAtMin = [];

    const consider = (deltaP, cls, eventText, nextState) => {
      if (deltaP <= EPS) return;
      if (deltaP < minDeltaP - 1e-7) {
        minDeltaP = deltaP;
        eventsAtMin.length = 0;
        eventsAtMin.push({ cls, eventText, nextState });
      } else if (Math.abs(deltaP - minDeltaP) <= 1e-7) {
        eventsAtMin.push({ cls, eventText, nextState });
      }
    };

    for (const c of valid) {
      const st = stateMap[c.id];
      if (st === "waiting_exercise") {
        consider(
          c.issuePrice - pCommon,
          c,
          `${c.name} Exercises ($${c.issuePrice.toFixed(2)}/sh)`,
          "active"
        );
      } else if (st === "waiting_convert") {
        consider(
          prefPerShareMap[c.id] - pCommon,
          c,
          `${c.name} Converts to Common ($${prefPerShareMap[c.id].toFixed(2)}/sh)`,
          "active"
        );
      } else if (st === "active_capped") {
        consider(
          capPerShareMap[c.id] - perShareMap[c.id],
          c,
          `${c.name} Hits ${c.participationCapMultiple?.toFixed(1)}x Cap ($${capPerShareMap[c.id].toFixed(2)}/sh)`,
          "capped_waiting_convert"
        );
      } else if (st === "capped_waiting_convert") {
        consider(
          capPerShareMap[c.id] - pCommon,
          c,
          `${c.name} Converts Above Cap ($${capPerShareMap[c.id].toFixed(2)}/sh)`,
          "active"
        );
      }
    }

    const alloc = makeZeroMap();
    for (const c of activeClasses) {
      alloc[c.id] = c.shares / activeShares;
    }

    if (!Number.isFinite(minDeltaP)) {
      const activeLabel =
        activeClasses.length === valid.length
          ? "Full Pro-Rata Upside (All Classes Converted / Active)"
          : `Residual Pro-Rata (${activeClasses.map((c) => c.name).join(" + ")})`;
      skeletons.push({
        label: `K${skeletons.length + 1}`,
        triggerDescription: activeLabel,
        strikeStart: currentV,
        strikeEnd: null,
        allocationPctByClass: alloc,
      });
      break;
    }

    const deltaV = minDeltaP * activeShares;
    const nextV = currentV + deltaV;
    const triggerDesc = eventsAtMin.map((e) => e.eventText).join(" & ");

    skeletons.push({
      label: `K${skeletons.length + 1}`,
      triggerDescription: `Residual Until ${triggerDesc}`,
      strikeStart: currentV,
      strikeEnd: nextV,
      allocationPctByClass: alloc,
    });

    pCommon += minDeltaP;
    for (const c of activeClasses) {
      perShareMap[c.id] += minDeltaP;
    }
    for (const ev of eventsAtMin) {
      stateMap[ev.cls.id] = ev.nextState;
    }
    currentV = nextV;
  }

  return skeletons;
}

/**
 * Evaluate exact Black-Scholes OPM allocation at a given Total Equity Value V0.
 */
export function evaluateOpmAtEquityValue(
  shareClasses,
  skeletons,
  equityValueV0,
  T,
  r,
  sigma,
  q = 0
) {
  const valid = shareClasses.filter((c) => c.shares > 0);
  const totalShares = valid.reduce((s, c) => s + c.shares, 0);
  const valueByClassId = {};
  for (const c of valid) valueByClassId[c.id] = 0;

  const breakpoints = skeletons.map((sk, idx) => {
    const callAtStart = blackScholesCall(
      equityValueV0,
      sk.strikeStart,
      T,
      r,
      sigma,
      q
    );
    const callAtEnd =
      sk.strikeEnd === null
        ? 0
        : blackScholesCall(equityValueV0, sk.strikeEnd, T, r, sigma, q);
    const trancheValue = Math.max(0, callAtStart - callAtEnd);

    const allocationValByClass = {};
    for (const c of valid) {
      const pct = sk.allocationPctByClass[c.id] || 0;
      const val = trancheValue * pct;
      allocationValByClass[c.id] = val;
      valueByClassId[c.id] += val;
    }

    return {
      index: idx + 1,
      label: sk.label,
      triggerDescription: sk.triggerDescription,
      strikeStart: sk.strikeStart,
      strikeEnd: sk.strikeEnd,
      callAtStart,
      callAtEnd,
      trancheValue,
      allocationPctByClass: sk.allocationPctByClass,
      allocationValByClass,
    };
  });

  const perShareByClassId = {};
  const classAllocations = valid.map((c) => {
    const allocatedTotalValue = valueByClassId[c.id] || 0;
    const valuePerShare = c.shares > 0 ? allocatedTotalValue / c.shares : 0;
    perShareByClassId[c.id] = valuePerShare;
    return {
      classId: c.id,
      name: c.name,
      kind: c.kind,
      shares: c.shares,
      ownershipPct: totalShares > 0 ? c.shares / totalShares : 0,
      issuePrice: c.issuePrice,
      liquidationPrefTotal:
        c.kind === "preferred"
          ? c.shares * c.issuePrice * c.liquidationMultiple
          : 0,
      allocatedTotalValue,
      valuePerShare,
      isBacksolveAnchor: Boolean(c.isBacksolveAnchor),
    };
  });

  const commonClasses = valid.filter((c) => c.kind === "common");
  const commonShares = commonClasses.reduce((s, c) => s + c.shares, 0);
  const commonTotalVal = commonClasses.reduce(
    (s, c) => s + (valueByClassId[c.id] || 0),
    0
  );
  const commonPerShare =
    commonShares > 0
      ? commonTotalVal / commonShares
      : totalShares > 0
      ? equityValueV0 / totalShares
      : 0;

  const trancheTotalValue = breakpoints.reduce(
    (s, b) => s + b.trancheValue,
    0
  );
  const allocatedTotalValueSum = classAllocations.reduce(
    (s, c) => s + c.allocatedTotalValue,
    0
  );
  const conservationVariance = Math.abs(allocatedTotalValueSum - equityValueV0);

  return {
    breakpoints,
    classAllocations,
    commonPerShare,
    valueByClassId,
    perShareByClassId,
    trancheTotalValue,
    allocatedTotalValueSum,
    conservationVariance,
  };
}

/**
 * Evaluate exact deterministic exit waterfall payout (T = 0, sigma = 0) for PWERM exit scenarios.
 */
export function evaluateDeterministicWaterfall(
  shareClasses,
  skeletons,
  exitEquityValue
) {
  const valid = shareClasses.filter((c) => c.shares > 0);
  const valueByClassId = {};
  for (const c of valid) valueByClassId[c.id] = 0;

  const V = Math.max(0, exitEquityValue);
  for (const sk of skeletons) {
    if (V <= sk.strikeStart) break;
    const upper = sk.strikeEnd === null ? V : Math.min(V, sk.strikeEnd);
    const slice = Math.max(0, upper - sk.strikeStart);
    for (const c of valid) {
      valueByClassId[c.id] += slice * (sk.allocationPctByClass[c.id] || 0);
    }
  }

  const commonClasses = valid.filter((c) => c.kind === "common");
  const commonShares = commonClasses.reduce((s, c) => s + c.shares, 0);
  const totalShares = valid.reduce((s, c) => s + c.shares, 0);
  const commonTotalVal = commonClasses.reduce(
    (s, c) => s + (valueByClassId[c.id] || 0),
    0
  );
  const commonPerShare =
    commonShares > 0
      ? commonTotalVal / commonShares
      : totalShares > 0
      ? V / totalShares
      : 0;

  return { commonPerShare, valueByClassId };
}

/**
 * AICPA OPM Backsolve Solver:
 * Solves Implied Total Equity Value (V0) via bisection so the Anchor Preferred Class
 * price per share matches its Original Issue Price (OIP) to < $0.0001 precision.
 */
export function solveOpmBacksolve(
  shareClasses,
  T,
  r,
  sigma,
  q = 0,
  fallbackEquityValue = 10_000_000
) {
  const valid = shareClasses.filter((c) => c.shares > 0);
  const skeletons = buildOpmBreakpointSkeletons(valid);
  const totalShares = valid.reduce((s, c) => s + c.shares, 0);
  const commonShares = valid
    .filter((c) => c.kind === "common")
    .reduce((s, c) => s + c.shares, 0);
  const totalLiquidationPreference = valid
    .filter((c) => c.kind === "preferred")
    .reduce((s, c) => s + c.shares * c.issuePrice * c.liquidationMultiple, 0);

  const anchor =
    valid.find(
      (c) => c.kind === "preferred" && c.isBacksolveAnchor && c.issuePrice > 0
    ) ||
    valid.find((c) => c.kind === "preferred" && c.issuePrice > 0) ||
    null;

  if (!anchor) {
    // Simple 1-class / LLC structure without preferred stock: evaluate at fallback NAV/GPC equity value
    const evalRes = evaluateOpmAtEquityValue(
      valid,
      skeletons,
      fallbackEquityValue,
      T,
      r,
      sigma,
      q
    );
    return {
      hasBacksolveAnchor: false,
      anchorClassId: null,
      anchorClassName: null,
      anchorTargetPrice: 0,
      anchorSolvedPrice: 0,
      anchorPriceError: 0,
      converged: true,
      iterations: 0,
      impliedTotalEquityValue: fallbackEquityValue,
      postMoneyHeadlineValue: fallbackEquityValue,
      totalLiquidationPreference,
      totalShares,
      commonShares,
      preDlomCommonPerShare: evalRes.commonPerShare,
      trancheTotalValue: evalRes.trancheTotalValue,
      allocatedTotalValueSum: evalRes.allocatedTotalValueSum,
      conservationVariance: evalRes.conservationVariance,
      breakpoints: evalRes.breakpoints,
      classAllocations: evalRes.classAllocations,
    };
  }

  const targetPrice = anchor.issuePrice;
  const postMoneyHeadlineValue = totalShares * targetPrice;

  const anchorPriceAt = (v) => {
    const ev = evaluateOpmAtEquityValue(valid, skeletons, v, T, r, sigma, q);
    return ev.perShareByClassId[anchor.id] || 0;
  };

  let lo = 0;
  let hi = Math.max(
    postMoneyHeadlineValue * 1.5,
    totalLiquidationPreference * 2.5,
    1_000_000
  );
  let guard = 0;
  while (anchorPriceAt(hi) < targetPrice && guard < 40) {
    hi *= 2;
    guard++;
  }

  let mid = 0.5 * (lo + hi);
  let solvedPrice = anchorPriceAt(mid);
  let iterations = 0;

  for (let i = 1; i <= 100; i++) {
    iterations = i;
    mid = 0.5 * (lo + hi);
    solvedPrice = anchorPriceAt(mid);
    const diff = solvedPrice - targetPrice;
    if (Math.abs(diff) < 1e-7 || hi - lo < 1e-4) {
      break;
    }
    if (diff < 0) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const finalEval = evaluateOpmAtEquityValue(
    valid,
    skeletons,
    mid,
    T,
    r,
    sigma,
    q
  );
  const finalAnchorPrice = finalEval.perShareByClassId[anchor.id] || 0;
  const anchorPriceError = Math.abs(finalAnchorPrice - targetPrice);

  return {
    hasBacksolveAnchor: true,
    anchorClassId: anchor.id,
    anchorClassName: anchor.name,
    anchorTargetPrice: targetPrice,
    anchorSolvedPrice: finalAnchorPrice,
    anchorPriceError,
    converged: anchorPriceError <= 0.0001,
    iterations,
    impliedTotalEquityValue: mid,
    postMoneyHeadlineValue,
    totalLiquidationPreference,
    totalShares,
    commonShares,
    preDlomCommonPerShare: finalEval.commonPerShare,
    trancheTotalValue: finalEval.trancheTotalValue,
    allocatedTotalValueSum: finalEval.allocatedTotalValueSum,
    conservationVariance: finalEval.conservationVariance,
    breakpoints: finalEval.breakpoints,
    classAllocations: finalEval.classAllocations,
  };
}

// ============================================================================
// GUIDELINE PUBLIC COMPANY (GPC) MARKET COMPS & PWERM
// ============================================================================

/**
 * Guideline Public Company (GPC) Market Comps Valuation
 */
export function computeGpcComps(inputs, skeletons) {
  const g = inputs.gpc;
  const usedDirectNav = g.directNavOverride !== null && g.directNavOverride !== undefined && g.directNavOverride > 0;

  const impliedEvFromArr =
    Math.max(0, g.revenueOrArr) * Math.max(0, g.peerEvArrMultiple);
  const impliedEvFromEbitda =
    g.ebitda > 0 ? g.ebitda * Math.max(0, g.peerEvEbitdaMultiple) : 0;

  let effectiveArrWeight = Math.min(1, Math.max(0, g.arrMultipleWeight));
  let effectiveEbitdaWeight = 1 - effectiveArrWeight;
  if (g.ebitda <= 0) {
    effectiveArrWeight = 1;
    effectiveEbitdaWeight = 0;
  }

  const rawEnterpriseValue =
    effectiveArrWeight * impliedEvFromArr +
    effectiveEbitdaWeight * impliedEvFromEbitda;
  const haircut = Math.min(0.75, Math.max(0, g.privateCompanyHaircutPct));
  const haircutDollars = rawEnterpriseValue * haircut;
  const adjustedEnterpriseValue = Math.max(
    0,
    rawEnterpriseValue - haircutDollars
  );

  const impliedTotalEquityValue = usedDirectNav
    ? Math.max(0, g.directNavOverride)
    : Math.max(
        0,
        adjustedEnterpriseValue +
          Math.max(0, g.cashAndEquivalents) -
          Math.max(0, g.totalDebt)
      );

  const evalRes = evaluateOpmAtEquityValue(
    inputs.shareClasses,
    skeletons,
    impliedTotalEquityValue,
    inputs.timeToLiquidityYears,
    inputs.riskFreeRate,
    inputs.volatility,
    0
  );

  return {
    usedDirectNav,
    impliedEvFromArr,
    impliedEvFromEbitda,
    effectiveArrWeight,
    effectiveEbitdaWeight,
    rawEnterpriseValue,
    haircutDollars,
    adjustedEnterpriseValue,
    impliedTotalEquityValue,
    preDlomCommonPerShare: evalRes.commonPerShare,
  };
}

/**
 * PWERM (Probability-Weighted Expected Return Method)
 */
export function computePwerm(inputs, skeletons) {
  const k = Math.max(0, inputs.pwermDiscountRate);
  const probabilitySum = inputs.pwermScenarios.reduce(
    (s, sc) => s + Math.max(0, sc.probability),
    0
  );
  const probabilityValid = Math.abs(probabilitySum - 1) <= 0.001;
  const normFactor = probabilitySum > EPS ? 1 / probabilitySum : 0;

  let weightedPreDlomCommonPerShare = 0;
  let weightedPvTotalEquity = 0;

  const scenarios = inputs.pwermScenarios.map((sc) => {
    const pRaw = Math.max(0, sc.probability);
    const pNorm = pRaw * normFactor;
    const t = Math.max(0, sc.timeToExitYears);
    const disc = Math.pow(1 + k, t);
    const wf = evaluateDeterministicWaterfall(
      inputs.shareClasses,
      skeletons,
      Math.max(0, sc.exitEquityValue)
    );
    const presentValueCommonPerShare =
      disc > EPS ? wf.commonPerShare / disc : wf.commonPerShare;
    const weightedPvCommonPerShare = pNorm * presentValueCommonPerShare;
    const presentValueTotalEquity =
      disc > EPS
        ? Math.max(0, sc.exitEquityValue) / disc
        : Math.max(0, sc.exitEquityValue);

    weightedPreDlomCommonPerShare += weightedPvCommonPerShare;
    weightedPvTotalEquity += pNorm * presentValueTotalEquity;

    return {
      id: sc.id,
      name: sc.name,
      probability: pRaw,
      exitEquityValue: Math.max(0, sc.exitEquityValue),
      timeToExitYears: t,
      futureCommonPerShare: wf.commonPerShare,
      presentValueCommonPerShare,
      weightedPvCommonPerShare,
      presentValueTotalEquity,
    };
  });

  return {
    discountRate: k,
    probabilitySum,
    probabilityValid,
    scenarios,
    weightedPreDlomCommonPerShare,
    weightedPvTotalEquity,
  };
}

// ============================================================================
// 5x5 VOLATILITY x TIME-TO-LIQUIDITY SENSITIVITY MATRIX
// ============================================================================

/**
 * 5x5 Volatility x Time-to-Liquidity Sensitivity Matrix
 */
export function buildVolatilityTermSensitivityMatrix(
  inputs,
  skeletons,
  pwermCommonPerShare,
  gpcEquityValue,
  normWeights,
  anchorPreferredPrice
) {
  const volDeltas = [-0.15, -0.075, 0, 0.075, 0.15];
  const termDeltas = [-1.0, -0.5, 0, 0.5, 1.0];

  const volatilities = volDeltas.map((d) =>
    Math.min(1.5, Math.max(0.1, Number((inputs.volatility + d).toFixed(4))))
  );
  const terms = termDeltas.map((d) =>
    Math.min(
      10,
      Math.max(0.25, Number((inputs.timeToLiquidityYears + d).toFixed(2)))
    )
  );

  const rows = volatilities.map((vol, rIdx) =>
    terms.map((term, cIdx) => {
      const opmCell = solveOpmBacksolve(
        inputs.shareClasses,
        term,
        inputs.riskFreeRate,
        vol,
        0,
        gpcEquityValue
      );
      const gpcEval = evaluateOpmAtEquityValue(
        inputs.shareClasses,
        skeletons,
        gpcEquityValue,
        term,
        inputs.riskFreeRate,
        vol,
        0
      );
      const dlomCell = computeDlomModels({
        ...inputs,
        volatility: vol,
        timeToLiquidityYears: term,
        dlomRestrictionYears: inputs.syncDlomTermWithOpm
          ? term
          : inputs.dlomRestrictionYears,
      });

      const blendedPre =
        normWeights.opm * opmCell.preDlomCommonPerShare +
        normWeights.gpc * gpcEval.commonPerShare +
        normWeights.pwerm * pwermCommonPerShare;

      const combinedDisc =
        1 - (1 - Math.max(0, inputs.dlocPct)) * (1 - dlomCell.selectedDlom);
      const finalCommonStrike = blendedPre * (1 - combinedDisc);
      const ratio =
        anchorPreferredPrice > EPS
          ? finalCommonStrike / anchorPreferredPrice
          : 0;

      return {
        volatility: vol,
        termYears: term,
        impliedEquityValue: opmCell.impliedTotalEquityValue,
        dlomPct: dlomCell.selectedDlom,
        finalCommonStrike,
        commonToPreferredRatio: ratio,
        isBase: rIdx === 2 && cIdx === 2,
      };
    })
  );

  return { volatilities, terms, rows };
}

// ============================================================================
// MASTER IRC §409A & FORM 709 VALUATION ENGINE
// ============================================================================

/**
 * Master Offline IRC 409A & Form 709 Valuation Engine
 */
export function computeVal409aModel(rawInputs) {
  const inputs = normalizeModelInput(rawInputs);
  const skeletons = buildOpmBreakpointSkeletons(inputs.shareClasses);
  const gpc = computeGpcComps(inputs, skeletons);
  const opm = solveOpmBacksolve(
    inputs.shareClasses,
    inputs.timeToLiquidityYears,
    inputs.riskFreeRate,
    inputs.volatility,
    0,
    gpc.impliedTotalEquityValue
  );
  const pwerm = computePwerm(inputs, skeletons);
  const dlom = computeDlomModels(inputs);

  const wOpmRaw = Math.max(0, inputs.weightOpmBacksolve);
  const wGpcRaw = Math.max(0, inputs.weightGpcComps);
  const wPwermRaw = Math.max(0, inputs.weightPwerm);
  const weightSum = wOpmRaw + wGpcRaw + wPwermRaw;
  const weightValid = Math.abs(weightSum - 1) <= 0.001;
  const normWeightOpm = weightSum > EPS ? wOpmRaw / weightSum : 1;
  const normWeightGpc = weightSum > EPS ? wGpcRaw / weightSum : 0;
  const normWeightPwerm = weightSum > EPS ? wPwermRaw / weightSum : 0;

  const blendedTotalEquityValue =
    normWeightOpm * opm.impliedTotalEquityValue +
    normWeightGpc * gpc.impliedTotalEquityValue +
    normWeightPwerm * pwerm.weightedPvTotalEquity;

  const blendedPreDlomCommonPerShare =
    normWeightOpm * opm.preDlomCommonPerShare +
    normWeightGpc * gpc.preDlomCommonPerShare +
    normWeightPwerm * pwerm.weightedPreDlomCommonPerShare;

  const dlocDlom = computeCombinedDiscount(
    inputs.dlocPct,
    dlom.selectedDlom,
    blendedTotalEquityValue,
    inputs.giftBlockPct
  );

  const postDlocCommonPerShare =
    blendedPreDlomCommonPerShare * (1 - dlocDlom.dlocPct);
  const final409aStrikePerShare =
    blendedPreDlomCommonPerShare *
    (1 - dlocDlom.combinedMultiplicativeDiscount);

  const anchorPreferredPrice = opm.hasBacksolveAnchor
    ? opm.anchorTargetPrice
    : 0;
  const commonToPreferredRatio =
    anchorPreferredPrice > EPS
      ? final409aStrikePerShare / anchorPreferredPrice
      : 0;

  let ratioBenchmarkStatus = "not_applicable";
  let ratioBenchmarkNote =
    "Single-class / LLC structure (no senior preferred round anchor).";

  if (anchorPreferredPrice > EPS) {
    if (commonToPreferredRatio < 0.15) {
      ratioBenchmarkStatus = "low_audit_flag";
      ratioBenchmarkNote =
        "Below 15% of Preferred OIP — high IRS/auditor cheap-stock scrutiny unless heavy liquidation overhang or distress exists.";
    } else if (commonToPreferredRatio <= 0.35) {
      ratioBenchmarkStatus = "typical_early";
      ratioBenchmarkNote =
        "Within typical 20%–35% early/Series A-B 409A Common-to-Preferred benchmark band.";
    } else if (commonToPreferredRatio <= 0.55) {
      ratioBenchmarkStatus = "typical_growth";
      ratioBenchmarkNote =
        "Consistent with growth-stage (Series B/C) companies with strong common upside or blended market comps.";
    } else {
      ratioBenchmarkStatus = "late_pre_ipo";
      ratioBenchmarkNote =
        "Late-stage / Pre-IPO convergence band (>55% of Preferred) — typical as IPO probability approaches 50%+ under PWERM.";
    }
  }

  const sensitivity = buildVolatilityTermSensitivityMatrix(
    inputs,
    skeletons,
    pwerm.weightedPreDlomCommonPerShare,
    gpc.impliedTotalEquityValue,
    { opm: normWeightOpm, gpc: normWeightGpc, pwerm: normWeightPwerm },
    anchorPreferredPrice
  );

  return {
    inputs,
    opm,
    dlom,
    gpc,
    pwerm,
    weightSum,
    weightValid,
    normWeightOpm,
    normWeightGpc,
    normWeightPwerm,
    blendedTotalEquityValue,
    blendedPreDlomCommonPerShare,
    postDlocCommonPerShare,
    final409aStrikePerShare,
    anchorPreferredPrice,
    commonToPreferredRatio,
    ratioBenchmarkStatus,
    ratioBenchmarkNote,
    dlocDlom,
    sensitivity,
  };
}

// ============================================================================
// BUILT-IN SYNTHETIC PRESETS & INPUT NORMALIZATION
// ============================================================================

export const VAL409A_PRESETS = [
  {
    id: "series_a_saas",
    alias: "series-a",
    name: "Series A SaaS Startup ($12M @ $4.00/sh)",
    shortLabel: "Series A SaaS ($4.00 Pref)",
    badge: "OPM Backsolve + Finnerty",
    summary:
      "Classic Venture-backed Series A ($12M raised at $4.00/sh, 1x Non-Participating) blended 65% OPM Backsolve / 35% GPC EV/ARR Comps with Finnerty (2012) ~24% DLOM.",
    inputs: {
      companyName: "CloudLedger Analytics, Inc.",
      valuationDate: "2026-09-30",
      purpose: "irc_409a",
      timeToLiquidityYears: 3.0,
      volatility: 0.58,
      riskFreeRate: 0.0425,
      dividendYield: 0.0,
      shareClasses: [
        {
          id: "common",
          name: "Common Stock",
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
          id: "options",
          name: "2024 EIP Option Pool",
          kind: "options",
          shares: 1_500_000,
          issuePrice: 0.55,
          liquidationMultiple: 0,
          seniority: 0,
          participating: false,
          participationCapMultiple: null,
          isBacksolveAnchor: false,
        },
        {
          id: "seed",
          name: "Series Seed Preferred",
          kind: "preferred",
          shares: 2_500_000,
          issuePrice: 2.0,
          liquidationMultiple: 1.0,
          seniority: 1,
          participating: false,
          participationCapMultiple: null,
          isBacksolveAnchor: false,
        },
        {
          id: "series_a",
          name: "Series A Preferred",
          kind: "preferred",
          shares: 3_000_000,
          issuePrice: 4.0,
          liquidationMultiple: 1.0,
          seniority: 2,
          participating: false,
          participationCapMultiple: null,
          isBacksolveAnchor: true,
        },
      ],
      dlomModel: "finnerty",
      customDlomPct: 0.24,
      dlomRestrictionYears: 3.0,
      syncDlomTermWithOpm: true,
      dlocPct: 0.0,
      giftBlockPct: 0.1,
      weightOpmBacksolve: 0.65,
      weightGpcComps: 0.35,
      weightPwerm: 0.0,
      gpc: {
        revenueOrArr: 2_400_000,
        ebitda: -3_200_000,
        peerEvArrMultiple: 6.5,
        peerEvEbitdaMultiple: 18.0,
        arrMultipleWeight: 1.0,
        privateCompanyHaircutPct: 0.2,
        cashAndEquivalents: 9_800_000,
        totalDebt: 0,
        directNavOverride: null,
      },
      pwermDiscountRate: 0.22,
      pwermScenarios: [
        {
          id: "ipo",
          name: "IPO / High-Growth Exit",
          probability: 0.2,
          exitEquityValue: 180_000_000,
          timeToExitYears: 3.5,
        },
        {
          id: "ma",
          name: "Strategic M&A",
          probability: 0.5,
          exitEquityValue: 65_000_000,
          timeToExitYears: 3.0,
        },
        {
          id: "stay_private",
          name: "Stay Private / Flat Exit",
          probability: 0.3,
          exitEquityValue: 22_000_000,
          timeToExitYears: 3.5,
        },
      ],
    },
  },
  {
    id: "series_b_participating",
    alias: "series-b",
    name: "Series B Participating Preferred (1x + 3x Cap)",
    shortLabel: "Series B Participating (Cap)",
    badge: "Double-Dip + Cap Breakpoints",
    summary:
      "Series B ($25M at $8.00/sh) with 1x Participating Preferred & 3.0x Cap senior to Non-Participating Series A — illustrates participation cap and as-converted OPM breakpoints.",
    inputs: {
      companyName: "Vectra Robotics Corp.",
      valuationDate: "2026-09-30",
      purpose: "irc_409a",
      timeToLiquidityYears: 2.75,
      volatility: 0.62,
      riskFreeRate: 0.043,
      dividendYield: 0.0,
      shareClasses: [
        {
          id: "common",
          name: "Common Stock",
          kind: "common",
          shares: 5_500_000,
          issuePrice: 0,
          liquidationMultiple: 0,
          seniority: 0,
          participating: false,
          participationCapMultiple: null,
          isBacksolveAnchor: false,
        },
        {
          id: "options",
          name: "Employee Option Pool",
          kind: "options",
          shares: 1_500_000,
          issuePrice: 1.1,
          liquidationMultiple: 0,
          seniority: 0,
          participating: false,
          participationCapMultiple: null,
          isBacksolveAnchor: false,
        },
        {
          id: "series_a",
          name: "Series A Preferred (1x Non-Part)",
          kind: "preferred",
          shares: 3_125_000,
          issuePrice: 3.2,
          liquidationMultiple: 1.0,
          seniority: 1,
          participating: false,
          participationCapMultiple: null,
          isBacksolveAnchor: false,
        },
        {
          id: "series_b",
          name: "Series B Preferred (1x Part, 3x Cap)",
          kind: "preferred",
          shares: 3_125_000,
          issuePrice: 8.0,
          liquidationMultiple: 1.0,
          seniority: 2,
          participating: true,
          participationCapMultiple: 3.0,
          isBacksolveAnchor: true,
        },
      ],
      dlomModel: "finnerty",
      customDlomPct: 0.25,
      dlomRestrictionYears: 2.75,
      syncDlomTermWithOpm: true,
      dlocPct: 0.0,
      giftBlockPct: 0.1,
      weightOpmBacksolve: 1.0,
      weightGpcComps: 0.0,
      weightPwerm: 0.0,
      gpc: {
        revenueOrArr: 14_000_000,
        ebitda: -2_000_000,
        peerEvArrMultiple: 5.5,
        peerEvEbitdaMultiple: 16.0,
        arrMultipleWeight: 1.0,
        privateCompanyHaircutPct: 0.2,
        cashAndEquivalents: 21_000_000,
        totalDebt: 3_000_000,
        directNavOverride: null,
      },
      pwermDiscountRate: 0.2,
      pwermScenarios: [
        {
          id: "ipo",
          name: "IPO Exit",
          probability: 0.25,
          exitEquityValue: 260_000_000,
          timeToExitYears: 2.5,
        },
        {
          id: "ma",
          name: "Strategic Acquisition",
          probability: 0.5,
          exitEquityValue: 115_000_000,
          timeToExitYears: 2.75,
        },
        {
          id: "stay_private",
          name: "Downside / Flat",
          probability: 0.25,
          exitEquityValue: 42_000_000,
          timeToExitYears: 3.0,
        },
      ],
    },
  },
  {
    id: "family_llc_form709",
    alias: "family-llc",
    name: "Family LLC 20% Minority Gift (IRS Form 709)",
    shortLabel: "Family LLC Gift (Form 709)",
    badge: "15% DLOC × 25% DLOM = 36.25%",
    summary:
      "Minority 20% non-voting LLC transfer for IRS Form 709 Gift Tax: $10.0M control NAV with exact multiplicative 15% DLOC × 25% DLOM = 36.25% combined discount (flagging naive 40% error).",
    inputs: {
      companyName: "Meridian Family Holdings, LLC",
      valuationDate: "2026-09-30",
      purpose: "form_709_estate",
      timeToLiquidityYears: 4.0,
      volatility: 0.38,
      riskFreeRate: 0.042,
      dividendYield: 0.02,
      shareClasses: [
        {
          id: "llc_units",
          name: "Class B Non-Voting LLC Units",
          kind: "common",
          shares: 1_000_000,
          issuePrice: 0,
          liquidationMultiple: 0,
          seniority: 0,
          participating: false,
          participationCapMultiple: null,
          isBacksolveAnchor: false,
        },
      ],
      dlomModel: "custom",
      customDlomPct: 0.25,
      dlomRestrictionYears: 4.0,
      syncDlomTermWithOpm: true,
      dlocPct: 0.15,
      giftBlockPct: 0.2,
      weightOpmBacksolve: 0.0,
      weightGpcComps: 1.0,
      weightPwerm: 0.0,
      gpc: {
        revenueOrArr: 4_800_000,
        ebitda: 1_250_000,
        peerEvArrMultiple: 2.5,
        peerEvEbitdaMultiple: 9.5,
        arrMultipleWeight: 0.0,
        privateCompanyHaircutPct: 0.15,
        cashAndEquivalents: 1_400_000,
        totalDebt: 1_493_750,
        directNavOverride: 10_000_000,
      },
      pwermDiscountRate: 0.14,
      pwermScenarios: [
        {
          id: "sale",
          name: "Third-Party Asset Sale",
          probability: 0.4,
          exitEquityValue: 12_500_000,
          timeToExitYears: 4.0,
        },
        {
          id: "hold",
          name: "Long-Term Hold / Distribution",
          probability: 0.6,
          exitEquityValue: 9_800_000,
          timeToExitYears: 5.0,
        },
      ],
    },
  },
  {
    id: "pre_ipo_pwerm",
    alias: "pre-ipo",
    name: "Pre-IPO PWERM + Market Comps Hybrid (50/30/20)",
    shortLabel: "Pre-IPO PWERM Hybrid",
    badge: "50% IPO / 30% M&A / 20% Private",
    summary:
      "Late-stage SaaS within 15 months of S-1 filing: 60% PWERM (50% IPO / 30% M&A / 20% Stay Private) + 25% GPC Market Comps + 15% OPM Backsolve with short-term Finnerty DLOM.",
    inputs: {
      companyName: "StrataCloud Infrastructure, Inc.",
      valuationDate: "2026-09-30",
      purpose: "irc_409a",
      timeToLiquidityYears: 1.5,
      volatility: 0.52,
      riskFreeRate: 0.044,
      dividendYield: 0.0,
      shareClasses: [
        {
          id: "common",
          name: "Common Stock",
          kind: "common",
          shares: 12_000_000,
          issuePrice: 0,
          liquidationMultiple: 0,
          seniority: 0,
          participating: false,
          participationCapMultiple: null,
          isBacksolveAnchor: false,
        },
        {
          id: "options",
          name: "Vested & Unvested Options",
          kind: "options",
          shares: 3_000_000,
          issuePrice: 3.4,
          liquidationMultiple: 0,
          seniority: 0,
          participating: false,
          participationCapMultiple: null,
          isBacksolveAnchor: false,
        },
        {
          id: "series_ab",
          name: "Series A/B Preferred (1x Non-Part)",
          kind: "preferred",
          shares: 6_000_000,
          issuePrice: 5.0,
          liquidationMultiple: 1.0,
          seniority: 1,
          participating: false,
          participationCapMultiple: null,
          isBacksolveAnchor: false,
        },
        {
          id: "series_c",
          name: "Series C Preferred (1x Non-Part)",
          kind: "preferred",
          shares: 4_000_000,
          issuePrice: 12.5,
          liquidationMultiple: 1.0,
          seniority: 2,
          participating: false,
          participationCapMultiple: null,
          isBacksolveAnchor: true,
        },
      ],
      dlomModel: "finnerty",
      customDlomPct: 0.14,
      dlomRestrictionYears: 1.5,
      syncDlomTermWithOpm: true,
      dlocPct: 0.0,
      giftBlockPct: 0.1,
      weightOpmBacksolve: 0.15,
      weightGpcComps: 0.25,
      weightPwerm: 0.6,
      gpc: {
        revenueOrArr: 48_000_000,
        ebitda: 7_200_000,
        peerEvArrMultiple: 7.5,
        peerEvEbitdaMultiple: 28.0,
        arrMultipleWeight: 0.75,
        privateCompanyHaircutPct: 0.15,
        cashAndEquivalents: 42_000_000,
        totalDebt: 5_000_000,
        directNavOverride: null,
      },
      pwermDiscountRate: 0.18,
      pwermScenarios: [
        {
          id: "ipo",
          name: "NASDAQ / NYSE IPO",
          probability: 0.5,
          exitEquityValue: 440_000_000,
          timeToExitYears: 1.25,
        },
        {
          id: "ma",
          name: "Strategic M&A",
          probability: 0.3,
          exitEquityValue: 270_000_000,
          timeToExitYears: 1.75,
        },
        {
          id: "stay_private",
          name: "Stay Private / Growth Hold",
          probability: 0.2,
          exitEquityValue: 135_000_000,
          timeToExitYears: 3.0,
        },
      ],
    },
  },
];

const PRESET_ALIAS_MAP = {
  "series-a": "series_a_saas",
  series_a: "series_a_saas",
  series_a_saas: "series_a_saas",
  saas: "series_a_saas",
  "series-b": "series_b_participating",
  series_b: "series_b_participating",
  series_b_participating: "series_b_participating",
  participating: "series_b_participating",
  "family-llc": "family_llc_form709",
  family_llc: "family_llc_form709",
  family_llc_form709: "family_llc_form709",
  llc: "family_llc_form709",
  "form-709": "family_llc_form709",
  form709: "family_llc_form709",
  "pre-ipo": "pre_ipo_pwerm",
  pre_ipo: "pre_ipo_pwerm",
  pre_ipo_pwerm: "pre_ipo_pwerm",
  pwerm: "pre_ipo_pwerm",
  ipo: "pre_ipo_pwerm",
};

export function resolvePresetId(input) {
  if (!input) return null;
  const key = String(input).trim().toLowerCase();
  return PRESET_ALIAS_MAP[key] || null;
}

export function getPresetById(id) {
  const resolved = resolvePresetId(id) || id;
  const found =
    VAL409A_PRESETS.find((p) => p.id === resolved) || VAL409A_PRESETS[0];
  return structuredClone(found);
}

function finiteOr(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Normalize and defensively validate partial or raw JSON valuation model inputs.
 */
export function normalizeModelInput(raw) {
  const base = structuredClone(VAL409A_PRESETS[0].inputs);
  if (!raw || typeof raw !== "object") {
    return base;
  }

  const dlomRaw = String(raw.dlomModel || base.dlomModel).toLowerCase();
  const validDlomModels = new Set([
    "finnerty",
    "chaffe",
    "longstaff",
    "blend_fc",
    "custom",
  ]);
  const dlomModel =
    dlomRaw === "blend"
      ? "blend_fc"
      : validDlomModels.has(dlomRaw)
      ? dlomRaw
      : base.dlomModel;

  const shareClasses =
    Array.isArray(raw.shareClasses) && raw.shareClasses.length > 0
      ? raw.shareClasses.map((c, idx) => ({
          id: String(c.id || `class_${idx + 1}`),
          name: String(c.name || `Share Class ${idx + 1}`),
          kind: ["common", "options", "preferred"].includes(c.kind)
            ? c.kind
            : "common",
          shares: Math.max(0, finiteOr(c.shares, 0)),
          issuePrice: Math.max(0, finiteOr(c.issuePrice, 0)),
          liquidationMultiple: Math.max(0, finiteOr(c.liquidationMultiple, 0)),
          seniority: Math.max(0, finiteOr(c.seniority, 0)),
          participating: Boolean(c.participating),
          participationCapMultiple:
            c.participationCapMultiple === null ||
            c.participationCapMultiple === undefined
              ? null
              : finiteOr(c.participationCapMultiple, null),
          isBacksolveAnchor: Boolean(c.isBacksolveAnchor),
        }))
      : base.shareClasses;

  const gpcRaw = raw.gpc && typeof raw.gpc === "object" ? raw.gpc : {};
  const gpc = {
    revenueOrArr: Math.max(0, finiteOr(gpcRaw.revenueOrArr, base.gpc.revenueOrArr)),
    ebitda: finiteOr(gpcRaw.ebitda, base.gpc.ebitda),
    peerEvArrMultiple: Math.max(
      0,
      finiteOr(gpcRaw.peerEvArrMultiple, base.gpc.peerEvArrMultiple)
    ),
    peerEvEbitdaMultiple: Math.max(
      0,
      finiteOr(gpcRaw.peerEvEbitdaMultiple, base.gpc.peerEvEbitdaMultiple)
    ),
    arrMultipleWeight: Math.min(
      1,
      Math.max(0, finiteOr(gpcRaw.arrMultipleWeight, base.gpc.arrMultipleWeight))
    ),
    privateCompanyHaircutPct: Math.min(
      0.75,
      Math.max(
        0,
        finiteOr(
          gpcRaw.privateCompanyHaircutPct,
          base.gpc.privateCompanyHaircutPct
        )
      )
    ),
    cashAndEquivalents: Math.max(
      0,
      finiteOr(gpcRaw.cashAndEquivalents, base.gpc.cashAndEquivalents)
    ),
    totalDebt: Math.max(0, finiteOr(gpcRaw.totalDebt, base.gpc.totalDebt)),
    directNavOverride:
      gpcRaw.directNavOverride === null ||
      gpcRaw.directNavOverride === undefined
        ? null
        : Math.max(0, finiteOr(gpcRaw.directNavOverride, 0)),
  };

  const pwermScenarios =
    Array.isArray(raw.pwermScenarios) && raw.pwermScenarios.length > 0
      ? raw.pwermScenarios.map((sc, idx) => ({
          id: String(sc.id || `scenario_${idx + 1}`),
          name: String(sc.name || `Exit Scenario ${idx + 1}`),
          probability: Math.max(0, finiteOr(sc.probability, 0)),
          exitEquityValue: Math.max(0, finiteOr(sc.exitEquityValue, 0)),
          timeToExitYears: Math.max(0, finiteOr(sc.timeToExitYears, 0)),
        }))
      : base.pwermScenarios;

  const timeToLiquidityYears = Math.max(
    0.05,
    finiteOr(raw.timeToLiquidityYears, base.timeToLiquidityYears)
  );
  const syncDlomTermWithOpm =
    raw.syncDlomTermWithOpm === undefined
      ? base.syncDlomTermWithOpm
      : Boolean(raw.syncDlomTermWithOpm);

  return {
    companyName: String(raw.companyName || base.companyName),
    valuationDate: String(raw.valuationDate || base.valuationDate),
    purpose:
      raw.purpose === "form_709_estate" ? "form_709_estate" : "irc_409a",
    timeToLiquidityYears,
    volatility: Math.max(0.01, finiteOr(raw.volatility, base.volatility)),
    riskFreeRate: Math.max(0, finiteOr(raw.riskFreeRate, base.riskFreeRate)),
    dividendYield: Math.max(0, finiteOr(raw.dividendYield, base.dividendYield)),
    shareClasses,
    dlomModel,
    customDlomPct: Math.min(
      0.85,
      Math.max(0, finiteOr(raw.customDlomPct, base.customDlomPct))
    ),
    dlomRestrictionYears: Math.max(
      0.05,
      finiteOr(
        raw.dlomRestrictionYears,
        syncDlomTermWithOpm ? timeToLiquidityYears : base.dlomRestrictionYears
      )
    ),
    syncDlomTermWithOpm,
    dlocPct: Math.min(0.85, Math.max(0, finiteOr(raw.dlocPct, base.dlocPct))),
    giftBlockPct: Math.min(
      1,
      Math.max(0, finiteOr(raw.giftBlockPct, base.giftBlockPct))
    ),
    weightOpmBacksolve: Math.max(
      0,
      finiteOr(raw.weightOpmBacksolve, base.weightOpmBacksolve)
    ),
    weightGpcComps: Math.max(
      0,
      finiteOr(raw.weightGpcComps, base.weightGpcComps)
    ),
    weightPwerm: Math.max(0, finiteOr(raw.weightPwerm, base.weightPwerm)),
    gpc,
    pwermDiscountRate: Math.max(
      0,
      finiteOr(raw.pwermDiscountRate, base.pwermDiscountRate)
    ),
    pwermScenarios,
  };
}

// ============================================================================
// FORMATTING HELPERS
// ============================================================================

export function formatCurrency(value, decimals = 0) {
  const safe = Number.isFinite(value) ? value : 0;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(safe);
}

export function formatPerShare(value, decimals = 2) {
  const safe = Number.isFinite(value) ? value : 0;
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(safe);
}

export function formatCompactUsd(value) {
  const safe = Number.isFinite(value) ? value : 0;
  const abs = Math.abs(safe);
  const sign = safe < 0 ? "-" : "";
  if (abs >= 1_000_000_000) return `${sign}$${(abs / 1_000_000_000).toFixed(2)}B`;
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(1)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

export function formatPct(value, decimals = 2) {
  const safe = Number.isFinite(value) ? value : 0;
  return `${(safe * 100).toFixed(decimals)}%`;
}

export function formatShares(value) {
  const safe = Number.isFinite(value) ? value : 0;
  return Math.round(safe).toLocaleString("en-US");
}
