#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import {
  VAL409A_PRESETS,
  computeVal409aModel,
  getPresetById,
  normalizeModelInput,
  resolvePresetId,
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

const VERSION = "1.0.0";

function printHelp() {
  console.log(`val409a v${VERSION}
Zero-dependency, 100% offline Node.js CLI for IRC §409A & IRS Form 709
private-company equity valuation: AICPA Practice Aid OPM Backsolve
Black-Scholes Breakpoint Waterfall (Common, Option Pools, Senior/Pari Passu
Preferred, Non-Participating & Participating/Capped Preferred, <$0.0001
convergence, 100% V0 conservation), Quantitative Put-Option DLOM (Finnerty
2012, Chaffe 1993, Longstaff 1995, 50/50 Blend, Custom), Multiplicative
1-(1-DLOC)(1-DLOM) Form 709 audit guardrails, GPC Market Comps, PWERM exit
waterfalls, and 5x5 Volatility x Time-to-Liquidity sensitivity matrix.

USAGE:
  val409a --demo [options]
  val409a --preset <series-a|series-b|family-llc|pre-ipo> [options]
  val409a --input <file.json> [options]
  val409a [command] [file.json] [options]

COMMANDS (optional; defaults to full report):
  report [file.json]       Full 409A / Form 709 valuation blend, OPM, DLOM, DLOC & 5x5 grid
  opm [file.json]          AICPA OPM Backsolve, Black-Scholes breakpoints & class allocations
  dlom [file.json]         Quantitative Put-Option DLOM comparison (Finnerty/Chaffe/Longstaff)
  dloc [file.json]         Multiplicative 1-(1-DLOC)(1-DLOM) Form 709 waterfall & audit check
  sensitivity [file.json]  5x5 Volatility (+/-15%) x Time-to-Liquidity (+/-1.0y) sensitivity grid
  sample                   Output a built-in synthetic preset JSON for quickstarts

INPUT & VALUATION OVERRIDE OPTIONS:
  --demo                   Run the built-in Series A SaaS Startup demo (series-a)
  -i, --input <file>       Load 409A / Form 709 valuation model JSON file
  --preset <id>            Built-in synthetic preset when no file is given:
                           series-a (series_a_saas, default),
                           series-b (series_b_participating),
                           family-llc (family_llc_form709),
                           pre-ipo (pre_ipo_pwerm)
  --dlom <model>           Override DLOM model: finnerty | chaffe | longstaff | blend | custom
  --custom-dlom <pct>      Override custom DLOM rate (e.g. 25 or 0.25 for 25%)
  --dloc <pct>             Override DLOC rate (e.g. 15 or 0.15 for 15%)
  --vol <pct>              Override equity volatility (e.g. 65, 65%, or 0.65 for 65%)
  --term <years>           Override expected time-to-liquidity in years (e.g. 3.0)
  --rfr <pct>              Override risk-free rate (e.g. 4.25, 4.25%, or 0.0425)

OUTPUT OPTIONS:
  --json                   Output structured JSON (alias for --format json)
  --csv                    Output CSV table (alias for --format csv)
  --format <fmt>           Output format: markdown (default), json, csv
  --section <sec>          Select section: all (default), opm, dlom, dloc, sensitivity
  -o, --output <path>      Write output to file instead of stdout

CI / AUDIT GUARDRAILS (exit code 2 on trigger):
  --fail-on-high-ratio     Exit 2 if Common/Preferred ratio exceeds 55% (or custom --max-ratio)
  --max-ratio <pct>        Custom ceiling for --fail-on-high-ratio (default 55% / 0.55)
  --fail-on-additive-error Exit 2 if both DLOC > 0% and DLOM > 0% (naive additive trap risk)
  --fail-on-unconverged    Exit 2 if OPM Backsolve anchor preferred fails <$0.0001 convergence

GENERAL OPTIONS:
  -h, --help               Show help
  -v, --version            Show version

EXAMPLES:
  val409a --demo
  val409a --preset series-b --dlom chaffe --vol 65 --term 3
  val409a --preset family-llc --fail-on-additive-error
  val409a --preset pre-ipo --fail-on-high-ratio
  val409a opm --demo --json
  val409a dlom --demo --vol 65 --term 3.0
  val409a dloc --preset family-llc --csv -o out/form709.csv
  val409a sensitivity --input samples/series-a-saas.json --csv
  val409a sample --preset series-b > my-409a-model.json

Web workbench (100% browser-local): https://val409a.hanzilla.co
Offline finance toolkit:            https://tools.hanzilla.co`);
}

function parseFlags(argv) {
  const flags = {};
  const positionals = [];
  const booleanKeys = new Set([
    "help",
    "version",
    "demo",
    "json",
    "csv",
    "fail-on-high-ratio",
    "fail-on-additive-error",
    "fail-on-unconverged",
  ]);

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "-h" || token === "--help") {
      flags.help = true;
    } else if (token === "-v" || token === "--version") {
      flags.version = true;
    } else if (token === "-o" || token === "--output") {
      flags.output = argv[++i];
    } else if (token === "-i" || token === "--input") {
      flags.input = argv[++i];
    } else if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx !== -1) {
        const key = token.slice(2, eqIdx);
        const rawVal = token.slice(eqIdx + 1);
        if (booleanKeys.has(key)) {
          if (
            key === "fail-on-high-ratio" &&
            !["true", "false", "1", "0", "yes", "no"].includes(
              rawVal.toLowerCase()
            )
          ) {
            flags[key] = true;
            flags["max-ratio"] = rawVal;
          } else {
            flags[key] = ["true", "1", "yes"].includes(rawVal.toLowerCase());
          }
        } else {
          flags[key] = rawVal;
        }
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (booleanKeys.has(key)) {
          if (
            next !== undefined &&
            ["true", "false", "1", "0", "yes", "no"].includes(
              next.toLowerCase()
            )
          ) {
            flags[key] = ["true", "1", "yes"].includes(next.toLowerCase());
            i += 1;
          } else {
            flags[key] = true;
          }
        } else if (next === undefined || next.startsWith("-")) {
          flags[key] = true;
        } else {
          flags[key] = next;
          i += 1;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { flags, positionals };
}

function resolveFormat(flags) {
  if (flags.json) return "json";
  if (flags.csv) return "csv";
  const fmt = String(flags.format || "markdown").toLowerCase();
  if (fmt === "md") return "markdown";
  if (!["markdown", "json", "csv"].includes(fmt)) {
    throw new Error(
      `Unsupported --format "${flags.format}". Expected markdown, json, or csv.`
    );
  }
  return fmt;
}

/**
 * Parse percentage or decimal input cleanly:
 * - "65%" -> 0.65
 * - "65" (> decimalCeiling) -> 0.65
 * - "0.65" (<= decimalCeiling) -> 0.65
 */
function parseRateFlag(flags, key, decimalCeiling = 1.5) {
  if (flags[key] === undefined) return undefined;
  const rawStr = String(flags[key]).trim();
  const hasPctSign = rawStr.endsWith("%");
  const cleaned = hasPctSign ? rawStr.slice(0, -1).trim() : rawStr;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`Invalid rate value for --${key}: "${flags[key]}"`);
  }
  if (hasPctSign) return n / 100;
  return n > decimalCeiling ? n / 100 : n;
}

function parsePositiveFlag(flags, key) {
  if (flags[key] === undefined) return undefined;
  const n = Number(flags[key]);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`Invalid positive numeric value for --${key}: "${flags[key]}"`);
  }
  return n;
}

function resolvePresetOrThrow(presetArg) {
  if (!presetArg) return getPresetById("series-a");
  const resolved = resolvePresetId(presetArg);
  if (!resolved) {
    const validAliases = VAL409A_PRESETS.map(
      (p) => `${p.alias} (${p.id})`
    ).join(", ");
    throw new Error(
      `Unknown --preset "${presetArg}". Valid presets: ${validAliases}`
    );
  }
  return getPresetById(resolved);
}

function loadInputs(fileArg, flags) {
  const resolvedInput = fileArg || flags.input;
  let raw;

  if (resolvedInput) {
    const abs = path.resolve(process.cwd(), resolvedInput);
    if (!fs.existsSync(abs)) {
      throw new Error(`Input file not found: ${abs}`);
    }
    raw = JSON.parse(fs.readFileSync(abs, "utf8"));
  } else {
    raw = resolvePresetOrThrow(flags.preset).inputs;
  }

  const inputs = normalizeModelInput(raw);

  if (flags.dlom !== undefined) {
    const d = String(flags.dlom).toLowerCase().replace(/-/g, "_");
    if (d === "finnerty") {
      inputs.dlomModel = "finnerty";
    } else if (d === "chaffe") {
      inputs.dlomModel = "chaffe";
    } else if (d === "longstaff") {
      inputs.dlomModel = "longstaff";
    } else if (d === "blend" || d === "blend_fc") {
      inputs.dlomModel = "blend_fc";
    } else if (d === "custom") {
      inputs.dlomModel = "custom";
    } else {
      throw new Error(
        `Invalid --dlom "${flags.dlom}". Expected finnerty, chaffe, longstaff, blend, or custom.`
      );
    }
  }

  const customDlomOverride = parseRateFlag(flags, "custom-dlom", 1.0);
  if (customDlomOverride !== undefined) {
    inputs.customDlomPct = customDlomOverride;
  }

  const dlocOverride = parseRateFlag(flags, "dloc", 1.0);
  if (dlocOverride !== undefined) {
    inputs.dlocPct = dlocOverride;
  }

  const volOverride = parseRateFlag(flags, "vol", 1.5);
  if (volOverride !== undefined) {
    if (volOverride <= 0) {
      throw new Error(`Invalid --vol "${flags.vol}". Volatility must be > 0.`);
    }
    inputs.volatility = volOverride;
  }

  const termOverride = parsePositiveFlag(flags, "term");
  if (termOverride !== undefined) {
    inputs.timeToLiquidityYears = termOverride;
    if (inputs.syncDlomTermWithOpm) {
      inputs.dlomRestrictionYears = termOverride;
    }
  }

  const rfrOverride = parseRateFlag(flags, "rfr", 0.5);
  if (rfrOverride !== undefined) {
    inputs.riskFreeRate = rfrOverride;
  }

  return inputs;
}

function emitOutput(content, outputPath) {
  if (outputPath) {
    const abs = path.resolve(process.cwd(), outputPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(
      abs,
      content.endsWith("\n") ? content : `${content}\n`,
      "utf8"
    );
    console.error(`Wrote output to ${abs}`);
  } else {
    process.stdout.write(content.endsWith("\n") ? content : `${content}\n`);
  }
}

function main() {
  const { flags, positionals } = parseFlags(process.argv.slice(2));

  if (flags.version) {
    console.log(VERSION);
    return;
  }

  const knownCommands = new Set([
    "report",
    "opm",
    "dlom",
    "dloc",
    "sensitivity",
    "sample",
  ]);

  const hasExplicitInput = Boolean(flags.demo || flags.input || flags.preset);

  if (flags.help || (positionals.length === 0 && !hasExplicitInput)) {
    printHelp();
    return;
  }

  let command = "report";
  let fileArg = undefined;

  if (positionals.length > 0) {
    const firstLower = positionals[0].toLowerCase();
    if (knownCommands.has(firstLower)) {
      command = firstLower;
      fileArg = positionals[1];
    } else if (
      positionals[0].endsWith(".json") ||
      fs.existsSync(path.resolve(process.cwd(), positionals[0]))
    ) {
      command = "report";
      fileArg = positionals[0];
    } else {
      throw new Error(
        `Unknown command or file "${positionals[0]}". Run "val409a --help" for usage.`
      );
    }
  }

  if (command === "sample") {
    const preset = resolvePresetOrThrow(flags.preset);
    emitOutput(JSON.stringify(preset.inputs, null, 2), flags.output);
    return;
  }

  const section = String(
    flags.section || (command === "report" ? "all" : command)
  ).toLowerCase();
  if (!["all", "report", "opm", "dlom", "dloc", "sensitivity"].includes(section)) {
    throw new Error(
      `Unsupported --section "${flags.section}". Expected all, opm, dlom, dloc, or sensitivity.`
    );
  }

  const format = resolveFormat(flags);
  const inputs = loadInputs(fileArg, flags);
  const result = computeVal409aModel(inputs);

  let output = "";
  if (format === "json") {
    if (section === "opm") {
      output = JSON.stringify(
        {
          companyName: result.inputs.companyName,
          valuationDate: result.inputs.valuationDate,
          timeToLiquidityYears: result.inputs.timeToLiquidityYears,
          volatility: result.inputs.volatility,
          riskFreeRate: result.inputs.riskFreeRate,
          opm: result.opm,
        },
        null,
        2
      );
    } else if (section === "dlom") {
      output = JSON.stringify(
        {
          companyName: result.inputs.companyName,
          valuationDate: result.inputs.valuationDate,
          dlom: result.dlom,
        },
        null,
        2
      );
    } else if (section === "dloc") {
      output = JSON.stringify(
        {
          companyName: result.inputs.companyName,
          valuationDate: result.inputs.valuationDate,
          purpose: result.inputs.purpose,
          dlocDlom: result.dlocDlom,
        },
        null,
        2
      );
    } else if (section === "sensitivity") {
      output = JSON.stringify(
        {
          companyName: result.inputs.companyName,
          valuationDate: result.inputs.valuationDate,
          final409aStrikePerShare: result.final409aStrikePerShare,
          sensitivity: result.sensitivity,
        },
        null,
        2
      );
    } else {
      output = JSON.stringify(result, null, 2);
    }
  } else if (format === "csv") {
    if (section === "opm") {
      output = formatOpmCsv(result);
    } else if (section === "dlom") {
      output = formatDlomCsv(result);
    } else if (section === "dloc") {
      output = formatDlocCsv(result);
    } else if (section === "sensitivity") {
      output = formatSensitivityCsv(result);
    } else {
      output = formatReportCsv(result);
    }
  } else {
    if (section === "opm") {
      output = formatOpmMarkdown(result);
    } else if (section === "dlom") {
      output = formatDlomMarkdown(result);
    } else if (section === "dloc") {
      output = formatDlocMarkdown(result);
    } else if (section === "sensitivity") {
      output = formatSensitivityMarkdown(result);
    } else {
      output = formatFullReportMarkdown(result);
    }
  }

  emitOutput(output, flags.output);

  // CI / Audit Guardrails (exit code 2 on trigger)
  const maxRatio =
    parseRateFlag(flags, "max-ratio", 1.0) !== undefined
      ? parseRateFlag(flags, "max-ratio", 1.0)
      : 0.55;

  if (
    flags["fail-on-unconverged"] &&
    result.opm.hasBacksolveAnchor &&
    !result.opm.converged
  ) {
    process.exitCode = 2;
  } else if (
    flags["fail-on-additive-error"] &&
    result.dlocDlom.hasAdditiveAuditRisk
  ) {
    process.exitCode = 2;
  } else if (
    flags["fail-on-high-ratio"] &&
    result.anchorPreferredPrice > 0 &&
    result.commonToPreferredRatio > maxRatio
  ) {
    process.exitCode = 2;
  }
}

try {
  main();
} catch (err) {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
