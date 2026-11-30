import {
  formatCompactUsd,
  formatCurrency,
  formatPct,
  formatPerShare,
  formatShares,
} from "./engine.mjs";

function csvEscape(val) {
  const s = val === null || val === undefined ? "" : String(val);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function toCsv(headers, rows) {
  const lines = [headers.map(csvEscape).join(",")];
  for (const row of rows) {
    lines.push(row.map(csvEscape).join(","));
  }
  return lines.join("\n");
}

function purposeLabel(purpose) {
  return purpose === "form_709_estate"
    ? "IRS Form 709 Gift & Estate Valuation (Rev. Rul. 59-60)"
    : "IRC §409A / ASC 718 Stock Option Strike Valuation";
}

function dlomModelLabel(id) {
  switch (id) {
    case "finnerty":
      return "Finnerty (2012) Average-Strike Put";
    case "chaffe":
      return "Chaffe (1993) Protective Put";
    case "longstaff":
      return "Longstaff (1995) Lookback Upper Bound";
    case "blend_fc":
      return "50/50 Finnerty / Chaffe Blend";
    case "custom":
      return "Custom DLOM Override";
    default:
      return String(id);
  }
}

function ratioStatusLabel(status) {
  switch (status) {
    case "low_audit_flag":
      return "LOW_AUDIT_FLAG (<15% of Pref)";
    case "typical_early":
      return "TYPICAL_EARLY (15%–35% of Pref)";
    case "typical_growth":
      return "TYPICAL_GROWTH (35%–55% of Pref)";
    case "late_pre_ipo":
      return "LATE_PRE_IPO (>55% of Pref)";
    default:
      return "NOT_APPLICABLE (Single-Class / LLC)";
  }
}

// ============================================================================
// MARKDOWN FORMATTERS
// ============================================================================

export function formatOpmMarkdown(result) {
  const { inputs, opm } = result;
  const lines = [];

  lines.push(`# AICPA OPM Backsolve & Black-Scholes Breakpoint Waterfall — ${inputs.companyName}`);
  lines.push("");
  lines.push(
    `- **Valuation Date:** \`${inputs.valuationDate}\` | **Term (T):** \`${inputs.timeToLiquidityYears.toFixed(2)} yrs\` | **Volatility (σ):** \`${formatPct(inputs.volatility, 2)}\` | **Risk-Free Rate (r):** \`${formatPct(inputs.riskFreeRate, 2)}\``
  );
  if (opm.hasBacksolveAnchor) {
    lines.push(
      `- **Anchor Preferred:** ${opm.anchorClassName} @ **${formatPerShare(opm.anchorTargetPrice, 4)}** | **Solved Price:** **${formatPerShare(opm.anchorSolvedPrice, 4)}** (Error: \`${opm.anchorPriceError.toExponential(2)}\` | Converged: **${opm.converged ? "YES" : "NO"}** in ${opm.iterations} iters)`
    );
    lines.push(
      `- **Implied Total Equity Value (V₀):** **${formatCurrency(opm.impliedTotalEquityValue, 2)}** vs. Headline Post-Money ${formatCurrency(opm.postMoneyHeadlineValue, 2)} | **Pre-DLOM Common/Sh:** **${formatPerShare(opm.preDlomCommonPerShare, 4)}**`
    );
  } else {
    lines.push(
      `- **Structure:** Single-Class / LLC (No Senior Preferred Anchor) | **Evaluated Equity Value (V₀):** **${formatCurrency(opm.impliedTotalEquityValue, 2)}** | **Pre-DLOM Common/Sh:** **${formatPerShare(opm.preDlomCommonPerShare, 4)}**`
    );
  }
  lines.push(
    `- **100% V₀ Value Conservation:** Tranches = ${formatCurrency(opm.trancheTotalValue, 2)} | Classes = ${formatCurrency(opm.allocatedTotalValueSum, 2)} | Variance = **${formatCurrency(opm.conservationVariance, 2)}**`
  );
  lines.push("");

  lines.push("## Black-Scholes Breakpoint Tranches");
  lines.push("");
  lines.push("| Tranche | Trigger / Event | Strike From | Strike To | Call(K_start) | Call(K_end) | Tranche Value |");
  lines.push("| :---: | --- | ---: | ---: | ---: | ---: | ---: |");
  for (const b of opm.breakpoints) {
    lines.push(
      `| ${b.label} | ${b.triggerDescription} | ${formatCurrency(b.strikeStart, 0)} | ${b.strikeEnd === null ? "∞" : formatCurrency(b.strikeEnd, 0)} | ${formatCurrency(b.callAtStart, 2)} | ${formatCurrency(b.callAtEnd, 2)} | ${formatCurrency(b.trancheValue, 2)} |`
    );
  }
  lines.push(
    `| **TOTAL** | **Exact 100% V₀ Conservation** | — | — | — | — | **${formatCurrency(opm.trancheTotalValue, 2)}** |`
  );
  lines.push("");

  lines.push("## Share Class OPM Value Allocations");
  lines.push("");
  lines.push("| Share Class | Kind | Shares | Ownership | OIP / Strike | Liq. Pref | Allocated Value | OPM Value / Sh | Anchor |");
  lines.push("| --- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | :---: |");
  for (const c of opm.classAllocations) {
    lines.push(
      `| ${c.name} | ${c.kind} | ${formatShares(c.shares)} | ${formatPct(c.ownershipPct, 2)} | ${formatPerShare(c.issuePrice, 4)} | ${formatCurrency(c.liquidationPrefTotal, 0)} | ${formatCurrency(c.allocatedTotalValue, 2)} | ${formatPerShare(c.valuePerShare, 4)} | ${c.isBacksolveAnchor ? "ANCHOR" : ""} |`
    );
  }
  lines.push(
    `| **TOTAL** | — | **${formatShares(opm.totalShares)}** | **100.00%** | — | **${formatCurrency(opm.totalLiquidationPreference, 0)}** | **${formatCurrency(opm.allocatedTotalValueSum, 2)}** | — | — |`
  );

  return lines.join("\n");
}

export function formatDlomMarkdown(result) {
  const { inputs, dlom } = result;
  const lines = [];

  lines.push(`# Quantitative Put-Option DLOM Comparison — ${inputs.companyName}`);
  lines.push("");
  lines.push(
    `- **Selected Model:** **${dlomModelLabel(dlom.selectedModel)}** -> **${formatPct(dlom.selectedDlom, 2)}**`
  );
  lines.push(
    `- **Parameters:** Volatility \`σ = ${formatPct(dlom.volatility, 2)}\` | Restriction Term \`T = ${dlom.termYears.toFixed(2)} yrs\` | Risk-Free \`r = ${formatPct(dlom.riskFreeRate, 2)}\` | Dividend Yield \`q = ${formatPct(dlom.dividendYield || 0, 2)}\``
  );
  lines.push("");
  lines.push("| DLOM Model | Indicated DLOM | Active | Technical Notes |");
  lines.push("| --- | ---: | :---: | --- |");
  lines.push(
    `| Finnerty (2012) Average-Strike Put | ${formatPct(dlom.finnertyDlom, 2)} | ${dlom.selectedModel === "finnerty" ? "ACTIVE" : ""} | AICPA-favored realistic bound; no market-timing bias |`
  );
  lines.push(
    `| Chaffe (1993) Protective Put | ${formatPct(dlom.chaffeDlom, 2)} | ${dlom.selectedModel === "chaffe" ? "ACTIVE" : ""} | ATM European put; deeper discount than Finnerty at high σ |`
  );
  lines.push(
    `| 50/50 Finnerty / Chaffe Blend | ${formatPct(dlom.blendFinnertyChaffeDlom, 2)} | ${dlom.selectedModel === "blend_fc" ? "ACTIVE" : ""} | Midpoint of Finnerty (2012) and Chaffe (1993) |`
  );
  lines.push(
    `| Longstaff (1995) Lookback Upper Bound | ${formatPct(dlom.longstaffCappedDlom, 2)}${dlom.longstaffExceeded100 ? ` (Raw ${formatPct(dlom.longstaffRawDlom, 2)} > 100%!)` : ""} | ${dlom.selectedModel === "longstaff" ? "ACTIVE" : ""} | Assumes perfect foresight; breaks >100% at high σ√T |`
  );
  lines.push(
    `| Custom DLOM Override | ${formatPct(dlom.customDlom, 2)} | ${dlom.selectedModel === "custom" ? "ACTIVE" : ""} | User-specified empirical / restricted-stock study rate |`
  );

  return lines.join("\n");
}

export function formatDlocMarkdown(result) {
  const { inputs, dlocDlom } = result;
  const lines = [];

  lines.push(`# Multiplicative DLOC × DLOM & IRS Form 709 Guardrail — ${inputs.companyName}`);
  lines.push("");
  lines.push(
    `- **DLOC:** \`${formatPct(dlocDlom.dlocPct, 2)}\` | **DLOM:** \`${formatPct(dlocDlom.dlomPct, 2)}\` | **Exact Multiplicative Combined Discount:** **${formatPct(dlocDlom.combinedMultiplicativeDiscount, 2)}**`
  );
  lines.push(
    `- **Naive Additive Trap (\`DLOC + DLOM\`):** \`${formatPct(dlocDlom.naiveAdditiveDiscount, 2)}\` | **Additive Overstatement Error:** **+${Math.round(dlocDlom.additiveOverstatementError * 10000)} bps** | **IRS Additive Audit Risk Flag:** **${dlocDlom.hasAdditiveAuditRisk ? "ACTIVE (Use Multiplicative Formula!)" : "NONE (DLOC = 0%)"}**`
  );
  lines.push("");
  lines.push("## Minority Gift Block Waterfall (Rev. Rul. 59-60 / IRS Form 709)");
  lines.push("");
  lines.push("| Waterfall Step | Rate / Basis | Amount | Audit Notes |");
  lines.push("| --- | :---: | ---: | --- |");
  lines.push(
    `| Undiscounted Control Total Equity (100%) | 100.00% | ${formatCurrency(dlocDlom.undiscountedTotalEquity, 2)} | Blended total equity / Control NAV |`
  );
  lines.push(
    `| Pro-Rata Transfer / Gift Block | ${formatPct(dlocDlom.giftBlockPct, 2)} | ${formatCurrency(dlocDlom.undiscountedBlockValue, 2)} | Undiscounted minority block value |`
  );
  lines.push(
    `| Less: Discount for Lack of Control (DLOC) | -${formatPct(dlocDlom.dlocPct, 2)} | (${formatCurrency(dlocDlom.dlocDollarReduction, 2)}) | Applied first to control value |`
  );
  lines.push(
    `| Minority Marketable Block Value (Post-DLOC) | — | ${formatCurrency(dlocDlom.postDlocMinorityBlockValue, 2)} | Base for sequential DLOM application |`
  );
  lines.push(
    `| Less: Discount for Lack of Marketability (DLOM) | -${formatPct(dlocDlom.dlomPct, 2)} | (${formatCurrency(dlocDlom.dlomDollarReduction, 2)}) | Applied to post-DLOC value (multiplicative) |`
  );
  lines.push(
    `| **Final Discounted Minority Block FMV (Form 709)** | **-${formatPct(dlocDlom.combinedMultiplicativeDiscount, 2)}** | **${formatCurrency(dlocDlom.finalDiscountedBlockFmv, 2)}** | **Exact \`1 - (1 - DLOC)(1 - DLOM)\`** |`
  );
  lines.push(
    `| *Erroneous Naive Additive Block FMV (Audit Trap)* | *-${formatPct(dlocDlom.naiveAdditiveDiscount, 2)}* | *${formatCurrency(dlocDlom.naiveErroneousBlockFmv, 2)}* | *IRS undervaluation exposure: ${formatCurrency(dlocDlom.irsAuditExposureDollars, 2)}* |`
  );

  return lines.join("\n");
}

export function formatSensitivityMarkdown(result) {
  const { inputs, sensitivity } = result;
  const lines = [];

  lines.push(`# 5×5 Volatility (σ) × Time-to-Liquidity (T) Sensitivity Matrix — ${inputs.companyName}`);
  lines.push("");
  lines.push(
    `- **Base Parameters:** \`σ = ${formatPct(inputs.volatility, 2)}\`, \`T = ${inputs.timeToLiquidityYears.toFixed(2)} yrs\`, **Base Final 409A Strike:** **${formatPerShare(result.final409aStrikePerShare, 4)}**`
  );
  lines.push("");

  const headerCols = sensitivity.terms.map((t, idx) =>
    idx === 2 ? `**T = ${t.toFixed(2)}y (Base)**` : `T = ${t.toFixed(2)}y`
  );
  lines.push(`| Volatility (σ) | ${headerCols.join(" | ")} |`);
  lines.push(`| --- | ${sensitivity.terms.map(() => "---:").join(" | ")} |`);

  for (let r = 0; r < sensitivity.rows.length; r++) {
    const vol = sensitivity.volatilities[r];
    const rowLabel =
      r === 2 ? `**σ = ${formatPct(vol, 1)} (Base)**` : `σ = ${formatPct(vol, 1)}`;
    const cells = sensitivity.rows[r].map((cell) => {
      const strike = formatPerShare(cell.finalCommonStrike, 2);
      const ratioStr =
        result.anchorPreferredPrice > 0
          ? ` (${formatPct(cell.commonToPreferredRatio, 1)})`
          : "";
      return cell.isBase ? `**${strike}${ratioStr}**` : `${strike}${ratioStr}`;
    });
    lines.push(`| ${rowLabel} | ${cells.join(" | ")} |`);
  }

  return lines.join("\n");
}

export function formatFullReportMarkdown(result) {
  const { inputs, opm, dlom, gpc, pwerm, dlocDlom } = result;
  const lines = [];

  lines.push(`# IRC §409A & Form 709 Equity Valuation Report — ${inputs.companyName}`);
  lines.push("");
  lines.push(
    `- **Purpose:** ${purposeLabel(inputs.purpose)} | **Valuation Date:** \`${inputs.valuationDate}\``
  );
  lines.push(
    `- **Concluded Common FMV / 409A Strike:** **${formatPerShare(result.final409aStrikePerShare, 4)}** (Rounded: **${formatPerShare(result.final409aStrikePerShare, 2)}**) | **Blended Equity Value:** **${formatCurrency(result.blendedTotalEquityValue, 2)}**`
  );
  if (result.anchorPreferredPrice > 0) {
    lines.push(
      `- **Common-to-Preferred Ratio:** **${formatPct(result.commonToPreferredRatio, 2)}** (vs. ${opm.anchorClassName} OIP ${formatPerShare(result.anchorPreferredPrice, 2)}) | **Benchmark Band:** **${ratioStatusLabel(result.ratioBenchmarkStatus)}**`
    );
  }
  lines.push(
    `- **Active Discounts:** DLOC \`${formatPct(dlocDlom.dlocPct, 2)}\` × DLOM \`${formatPct(dlom.selectedDlom, 2)}\` (${dlomModelLabel(dlom.selectedModel)}) = **${formatPct(dlocDlom.combinedMultiplicativeDiscount, 2)} Combined Multiplicative**`
  );
  lines.push("");

  lines.push("## Valuation Method Blending & Reconciliation");
  lines.push("");
  lines.push("| Valuation Approach | Raw Weight | Normalized Weight | Indicated Equity Value | Pre-Discount Common/Sh | Weighted Pre-Discount |");
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: |");
  lines.push(
    `| AICPA OPM Backsolve | ${formatPct(inputs.weightOpmBacksolve, 1)} | ${formatPct(result.normWeightOpm, 1)} | ${formatCurrency(opm.impliedTotalEquityValue, 2)} | ${formatPerShare(opm.preDlomCommonPerShare, 4)} | ${formatPerShare(result.normWeightOpm * opm.preDlomCommonPerShare, 4)} |`
  );
  lines.push(
    `| GPC Market Comps (${gpc.usedDirectNav ? "Direct Control NAV" : "EV/ARR & EV/EBITDA"}) | ${formatPct(inputs.weightGpcComps, 1)} | ${formatPct(result.normWeightGpc, 1)} | ${formatCurrency(gpc.impliedTotalEquityValue, 2)} | ${formatPerShare(gpc.preDlomCommonPerShare, 4)} | ${formatPerShare(result.normWeightGpc * gpc.preDlomCommonPerShare, 4)} |`
  );
  lines.push(
    `| PWERM (${pwerm.scenarios.length} Scenarios @ ${formatPct(pwerm.discountRate, 1)}) | ${formatPct(inputs.weightPwerm, 1)} | ${formatPct(result.normWeightPwerm, 1)} | ${formatCurrency(pwerm.weightedPvTotalEquity, 2)} | ${formatPerShare(pwerm.weightedPreDlomCommonPerShare, 4)} | ${formatPerShare(result.normWeightPwerm * pwerm.weightedPreDlomCommonPerShare, 4)} |`
  );
  lines.push(
    `| **Blended Pre-Discount Total** | **${formatPct(result.weightSum, 1)}**${result.weightValid ? "" : " (Normalized)"} | **100.0%** | **${formatCurrency(result.blendedTotalEquityValue, 2)}** | **${formatPerShare(result.blendedPreDlomCommonPerShare, 4)}** | **${formatPerShare(result.blendedPreDlomCommonPerShare, 4)}** |`
  );
  lines.push(
    `| Less: Combined Multiplicative Discount | — | -${formatPct(dlocDlom.combinedMultiplicativeDiscount, 2)} | — | — | **(${formatPerShare(result.blendedPreDlomCommonPerShare - result.final409aStrikePerShare, 4)})** |`
  );
  lines.push(
    `| **Concluded Non-Marketable Common FMV** | — | — | — | — | **${formatPerShare(result.final409aStrikePerShare, 4)}** |`
  );
  lines.push("");

  // GPC & PWERM details
  lines.push("## GPC Market Comps & PWERM Breakdown");
  lines.push("");
  if (gpc.usedDirectNav) {
    lines.push(
      `- **GPC / Control NAV Override:** Direct Net Asset Value = **${formatCurrency(gpc.impliedTotalEquityValue, 2)}** -> Pre-Discount Common/Sh = **${formatPerShare(gpc.preDlomCommonPerShare, 4)}**`
    );
  } else {
    lines.push(
      `- **GPC Market Comps:** ARR EV ${formatCompactUsd(gpc.impliedEvFromArr)} (${formatPct(gpc.effectiveArrWeight, 0)}) + EBITDA EV ${formatCompactUsd(gpc.impliedEvFromEbitda)} (${formatPct(gpc.effectiveEbitdaWeight, 0)}) = Raw EV ${formatCompactUsd(gpc.rawEnterpriseValue)} − Haircut ${formatCompactUsd(gpc.haircutDollars)} = Adj. EV ${formatCompactUsd(gpc.adjustedEnterpriseValue)} + Cash ${formatCompactUsd(inputs.gpc.cashAndEquivalents)} − Debt ${formatCompactUsd(inputs.gpc.totalDebt)} = **Implied Equity ${formatCurrency(gpc.impliedTotalEquityValue, 2)}**`
    );
  }
  lines.push(
    `- **PWERM:** Discount Rate \`${formatPct(pwerm.discountRate, 2)}\` | Probability Sum \`${formatPct(pwerm.probabilitySum, 1)}\` (${pwerm.probabilityValid ? "Valid 100%" : "Normalized"}) | Weighted PV Common/Sh = **${formatPerShare(pwerm.weightedPreDlomCommonPerShare, 4)}**`
  );
  lines.push("");
  lines.push("| PWERM Scenario | Probability | Exit Equity Value | Time (Yrs) | Future Common/Sh | PV Common/Sh | Weighted PV |");
  lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: |");
  for (const sc of pwerm.scenarios) {
    lines.push(
      `| ${sc.name} | ${formatPct(sc.probability, 1)} | ${formatCurrency(sc.exitEquityValue, 0)} | ${sc.timeToExitYears.toFixed(2)} | ${formatPerShare(sc.futureCommonPerShare, 4)} | ${formatPerShare(sc.presentValueCommonPerShare, 4)} | ${formatPerShare(sc.weightedPvCommonPerShare, 4)} |`
    );
  }
  lines.push("");

  // Append focused sub-reports cleanly
  lines.push("---");
  lines.push("");
  lines.push(formatOpmMarkdown(result));
  lines.push("");
  lines.push("---");
  lines.push("");
  lines.push(formatDlomMarkdown(result));
  lines.push("");
  lines.push("---");
  lines.push("");
  lines.push(formatDlocMarkdown(result));
  lines.push("");
  lines.push("---");
  lines.push("");
  lines.push(formatSensitivityMarkdown(result));
  lines.push("");
  lines.push(`> *Audit Note: ${result.ratioBenchmarkNote}*`);

  return lines.join("\n");
}

// ============================================================================
// CSV FORMATTERS
// ============================================================================

export function formatOpmCsv(result) {
  const headers = [
    "tranche_index",
    "label",
    "trigger_description",
    "strike_start_usd",
    "strike_end_usd",
    "call_at_start_usd",
    "call_at_end_usd",
    "tranche_value_usd",
  ];
  const rows = result.opm.breakpoints.map((b) => [
    b.index,
    b.label,
    b.triggerDescription,
    b.strikeStart.toFixed(2),
    b.strikeEnd === null ? "Infinity" : b.strikeEnd.toFixed(2),
    b.callAtStart.toFixed(2),
    b.callAtEnd.toFixed(2),
    b.trancheValue.toFixed(2),
  ]);
  return toCsv(headers, rows);
}

export function formatDlomCsv(result) {
  const { dlom } = result;
  const headers = ["model_id", "model_name", "dlom_pct", "is_selected", "notes"];
  const rows = [
    [
      "finnerty",
      "Finnerty (2012) Average-Strike Put",
      (dlom.finnertyDlom * 100).toFixed(4),
      dlom.selectedModel === "finnerty" ? "true" : "false",
      "AICPA-preferred average-strike put",
    ],
    [
      "chaffe",
      "Chaffe (1993) Protective Put",
      (dlom.chaffeDlom * 100).toFixed(4),
      dlom.selectedModel === "chaffe" ? "true" : "false",
      "ATM European protective put",
    ],
    [
      "blend_fc",
      "50/50 Finnerty / Chaffe Blend",
      (dlom.blendFinnertyChaffeDlom * 100).toFixed(4),
      dlom.selectedModel === "blend_fc" ? "true" : "false",
      "Midpoint of Finnerty and Chaffe",
    ],
    [
      "longstaff",
      "Longstaff (1995) Lookback Upper Bound",
      (dlom.longstaffCappedDlom * 100).toFixed(4),
      dlom.selectedModel === "longstaff" ? "true" : "false",
      dlom.longstaffExceeded100
        ? `Raw ${(dlom.longstaffRawDlom * 100).toFixed(2)}% exceeded 100% cap`
        : "Lookback put upper bound",
    ],
    [
      "custom",
      "Custom DLOM Override",
      (dlom.customDlom * 100).toFixed(4),
      dlom.selectedModel === "custom" ? "true" : "false",
      "User-specified rate",
    ],
  ];
  return toCsv(headers, rows);
}

export function formatDlocCsv(result) {
  const d = result.dlocDlom;
  const headers = ["metric", "value", "unit"];
  const rows = [
    ["dloc_pct", (d.dlocPct * 100).toFixed(4), "percent"],
    ["dlom_pct", (d.dlomPct * 100).toFixed(4), "percent"],
    [
      "combined_multiplicative_discount_pct",
      (d.combinedMultiplicativeDiscount * 100).toFixed(4),
      "percent",
    ],
    [
      "naive_additive_discount_pct",
      (d.naiveAdditiveDiscount * 100).toFixed(4),
      "percent",
    ],
    [
      "additive_overstatement_error_bps",
      Math.round(d.additiveOverstatementError * 10000),
      "bps",
    ],
    ["has_additive_audit_risk", String(d.hasAdditiveAuditRisk), "boolean"],
    ["gift_block_pct", (d.giftBlockPct * 100).toFixed(4), "percent"],
    ["undiscounted_total_equity_usd", d.undiscountedTotalEquity.toFixed(2), "usd"],
    ["undiscounted_block_value_usd", d.undiscountedBlockValue.toFixed(2), "usd"],
    ["dloc_dollar_reduction_usd", d.dlocDollarReduction.toFixed(2), "usd"],
    [
      "post_dloc_minority_block_value_usd",
      d.postDlocMinorityBlockValue.toFixed(2),
      "usd",
    ],
    ["dlom_dollar_reduction_usd", d.dlomDollarReduction.toFixed(2), "usd"],
    ["final_discounted_block_fmv_usd", d.finalDiscountedBlockFmv.toFixed(2), "usd"],
    ["naive_erroneous_block_fmv_usd", d.naiveErroneousBlockFmv.toFixed(2), "usd"],
    ["irs_audit_exposure_usd", d.irsAuditExposureDollars.toFixed(2), "usd"],
  ];
  return toCsv(headers, rows);
}

export function formatSensitivityCsv(result) {
  const { sensitivity } = result;
  const headers = [
    "volatility_pct",
    "term_years",
    "implied_equity_value_usd",
    "dlom_pct",
    "final_common_strike_usd",
    "common_to_preferred_ratio_pct",
    "is_base",
  ];
  const rows = [];
  for (const row of sensitivity.rows) {
    for (const cell of row) {
      rows.push([
        (cell.volatility * 100).toFixed(2),
        cell.termYears.toFixed(2),
        cell.impliedEquityValue.toFixed(2),
        (cell.dlomPct * 100).toFixed(4),
        cell.finalCommonStrike.toFixed(4),
        (cell.commonToPreferredRatio * 100).toFixed(2),
        cell.isBase ? "true" : "false",
      ]);
    }
  }
  return toCsv(headers, rows);
}

export function formatReportCsv(result) {
  const headers = ["section", "metric", "value", "unit"];
  const rows = [
    ["summary", "company_name", result.inputs.companyName, "text"],
    ["summary", "valuation_date", result.inputs.valuationDate, "date"],
    ["summary", "purpose", result.inputs.purpose, "text"],
    [
      "summary",
      "final_409a_strike_per_share_usd",
      result.final409aStrikePerShare.toFixed(4),
      "usd",
    ],
    [
      "summary",
      "blended_pre_dlom_common_per_share_usd",
      result.blendedPreDlomCommonPerShare.toFixed(4),
      "usd",
    ],
    [
      "summary",
      "blended_total_equity_value_usd",
      result.blendedTotalEquityValue.toFixed(2),
      "usd",
    ],
    [
      "summary",
      "anchor_preferred_price_usd",
      result.anchorPreferredPrice.toFixed(4),
      "usd",
    ],
    [
      "summary",
      "common_to_preferred_ratio_pct",
      (result.commonToPreferredRatio * 100).toFixed(2),
      "percent",
    ],
    ["summary", "ratio_benchmark_status", result.ratioBenchmarkStatus, "text"],
    [
      "opm",
      "opm_implied_total_equity_value_usd",
      result.opm.impliedTotalEquityValue.toFixed(2),
      "usd",
    ],
    ["opm", "opm_converged", String(result.opm.converged), "boolean"],
    [
      "opm",
      "opm_anchor_price_error_usd",
      result.opm.anchorPriceError.toFixed(8),
      "usd",
    ],
    [
      "opm",
      "opm_conservation_variance_usd",
      result.opm.conservationVariance.toFixed(6),
      "usd",
    ],
    [
      "opm",
      "opm_pre_dlom_common_per_share_usd",
      result.opm.preDlomCommonPerShare.toFixed(4),
      "usd",
    ],
    ["dlom", "selected_dlom_model", result.dlom.selectedModel, "text"],
    [
      "dlom",
      "selected_dlom_pct",
      (result.dlom.selectedDlom * 100).toFixed(4),
      "percent",
    ],
    [
      "dlom",
      "finnerty_dlom_pct",
      (result.dlom.finnertyDlom * 100).toFixed(4),
      "percent",
    ],
    [
      "dlom",
      "chaffe_dlom_pct",
      (result.dlom.chaffeDlom * 100).toFixed(4),
      "percent",
    ],
    [
      "dlom",
      "longstaff_raw_dlom_pct",
      (result.dlom.longstaffRawDlom * 100).toFixed(4),
      "percent",
    ],
    [
      "dloc_dlom",
      "dloc_pct",
      (result.dlocDlom.dlocPct * 100).toFixed(4),
      "percent",
    ],
    [
      "dloc_dlom",
      "combined_multiplicative_discount_pct",
      (result.dlocDlom.combinedMultiplicativeDiscount * 100).toFixed(4),
      "percent",
    ],
    [
      "dloc_dlom",
      "naive_additive_discount_pct",
      (result.dlocDlom.naiveAdditiveDiscount * 100).toFixed(4),
      "percent",
    ],
    [
      "dloc_dlom",
      "has_additive_audit_risk",
      String(result.dlocDlom.hasAdditiveAuditRisk),
      "boolean",
    ],
    [
      "dloc_dlom",
      "final_discounted_block_fmv_usd",
      result.dlocDlom.finalDiscountedBlockFmv.toFixed(2),
      "usd",
    ],
    [
      "gpc",
      "gpc_implied_total_equity_value_usd",
      result.gpc.impliedTotalEquityValue.toFixed(2),
      "usd",
    ],
    [
      "pwerm",
      "pwerm_weighted_pre_dlom_common_per_share_usd",
      result.pwerm.weightedPreDlomCommonPerShare.toFixed(4),
      "usd",
    ],
  ];
  return toCsv(headers, rows);
}
