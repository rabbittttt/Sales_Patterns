// Error differences are fractional rates. The UI converts them to percentage points.
function summarizeValidation(samples) {
  const valid = samples.filter(row => row.status === "有效" &&
    [row.actual,row.baseline,row.prediction].every(Number.isFinite) &&
    (row.unit !== "比例" || row.denominator > 0));
  const period = row => row.period || row.end;
  const periods = [...new Set(valid.map(period))].sort();
  const result = {
    n:valid.length, models:new Set(valid.map(row => row.model)).size, periods:periods.length,
    baselineError:null, error:null, gain:null, bias:null, baselineBias:null, winRate:null,
    recentGain:null, worst:null
  };
  if (!valid.length) return result;
  const ratio = valid[0].unit === "比例";
  const recent = new Set(periods.slice(-3));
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
    recentGain:recentDenominator ? recentSaving / recentDenominator : null
  };
}
