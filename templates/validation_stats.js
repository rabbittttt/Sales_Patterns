// Error differences are fractional rates. The UI converts them to percentage points.
function summarizeValidation(samples) {
  const period = row => row.period || row.end;
  const invalidRatio = row => row.unit === "比例" && !(Number.isFinite(row.denominator) && row.denominator > 0);
  const valid = samples.filter(row => row.status === "有效" &&
    [row.actual,row.baseline,row.prediction].every(Number.isFinite) &&
    !invalidRatio(row));
  // Select the latest three distinct periods before filtering out unavailable
  // scores. A missing period must not be replaced by an older successful one.
  const recent = new Set([...new Set(samples.map(period).filter(Boolean))].sort().slice(-3));
  const periods = new Set(valid.map(period).filter(Boolean));
  const result = {
    n:valid.length, models:new Set(valid.map(row => row.model).filter(Boolean)).size, periods:periods.size,
    recentPeriods:[...recent].filter(p => periods.has(p)).length,
    invalidBase:!valid.length && samples.some(row => row.status === "有效" && invalidRatio(row)),
    baselineError:null, error:null, gain:null, bias:null, baselineBias:null, winRate:null,
    recentGain:null, worst:null
  };
  if (!valid.length) return result;
  const ratio = valid[0].unit === "比例";
  let denominator = 0, recentDenominator = 0, recentSaving = 0;
  let baseAbs = 0, ruleAbs = 0, baseSigned = 0, ruleSigned = 0, wins = 0, maxLoss = 0;
  for (const row of valid) {
    const weight = ratio ? 1 : Math.abs(row.actual);
    const simple = row.baseline - row.actual;
    const model = row.prediction - row.actual;
    const saving = Math.abs(simple) - Math.abs(model);
    denominator += weight;
    baseAbs += Math.abs(simple);
    ruleAbs += Math.abs(model);
    baseSigned += simple;
    ruleSigned += model;
    if (saving > 1e-12) wins++;
    if (-saving > maxLoss + 1e-12) {
      maxLoss = -saving;
      result.worst = row;
    }
    if (recent.has(period(row))) {
      recentDenominator += weight;
      recentSaving += saving;
    }
  }
  if (!denominator) return result;
  return {...result,
    baselineError:baseAbs / denominator, error:ruleAbs / denominator,
    gain:(baseAbs-ruleAbs) / denominator, bias:ruleSigned / denominator,
    baselineBias:baseSigned / denominator, winRate:wins / valid.length,
    recentGain:result.recentPeriods === 3 && recentDenominator ? recentSaving / recentDenominator : null
  };
}

// Evidence ranks describe the observed checks, not the probability of future improvement.
function classifyRuleEvidence(stats, other, {hasHistory, hasRows, reason, unit} = {}) {
  const mixed = why => ({key:"mixed", label:"结果不一", reason:why, rank:1});
  const descriptive = why => ({key:"descriptive", label:"仅作描述", reason:why, rank:3});
  const epsilon = 1e-12;
  if (!Number.isFinite(stats.gain)) {
    if (stats.n && unit !== "比例") return descriptive("实绩合计为零，无法计算 WAPE");
    const why = stats.invalidBase ? "比例分母缺失或非正" :
      reason || (hasRows ? "缺完整可比样本" : hasHistory ? "缺少样本外验证" : "没有可比观测");
    if (hasHistory) return descriptive(why);
    return {key:"empty", label:"样本不足", reason:why, rank:4};
  }
  if (stats.gain <= epsilon) {
    return {key:"failed", label:"未降低误差",
      reason:stats.gain < -epsilon ? "滚动验证误差高于基准" : "滚动验证误差与基准持平", rank:2};
  }
  if (Number.isFinite(stats.recentGain) && stats.recentGain <= epsilon) {
    return mixed(stats.recentGain < -epsilon ? "近3期误差高于基准" : "近3期误差与基准持平");
  }
  // A fourth period ensures the full sample extends beyond the recent window.
  if (!(stats.periods >= 4)) return mixed("滚动验证不足4期");
  if (!Number.isFinite(stats.recentGain)) {
    return mixed(stats.recentPeriods < 3 ? "近3期缺有效样本" : "近3期实绩合计为零");
  }
  if (!(stats.models >= 2)) return mixed("验证车型不足2款");
  if (!(stats.winRate > .5)) return mixed("误差下降的样本未过半");
  if (!Number.isFinite(other?.gain)) return mixed(other?.n ? "整车留出实绩合计为零" : "缺整车留出验证");
  if (other.gain <= epsilon) return mixed("整车留出未降低误差");
  if (!(other.models >= 2 && other.periods >= 3)) return mixed("整车留出未覆盖2款车型和3期");
  return {key:"supported", label:"多期改善", reason:"滚动验证、近3期与整车留出均改善", rank:0};
}
