// Daily series have already passed the shared reader's completed-day checks.
// A model-specific daily sheet is comparable with its peers in the same workbook.
// Other sheet qualifiers, workbook names and the exact within-window source remain significant.
function comparableDailySource(source, model) {
  const parts = source.split("｜");
  if (parts.length === 2 && parts[1].startsWith(model)) {
    const suffix = parts[1].slice(model.length).trim();
    if (/^by天/i.test(suffix)) return parts[0] + "｜" + suffix;
  }
  return source;
}

function similarityBatches(rows, metric, stage, end) {
  const batches = new Map();
  for (const row of rows) {
    if (row.metric !== metric || row.stage !== stage || !row.model || !row.source) continue;
    const day = dateOnly(row.date);
    if (!day || day > end || !Number.isFinite(row.value) || row.complete === false) continue;
    const anchor = metric === "小订数量" ? row.small_start : row.launch_start;
    const cycle = row.cycle && row.cycle !== stage ? row.cycle : dateOnly(anchor);
    if (!cycle) continue;
    const key = JSON.stringify([row.model, cycle, row.source]);
    if (!batches.has(key)) {
      batches.set(key, {model: row.model, cycle, source: row.source, days: new Map()});
    }
    const days = batches.get(key).days;
    // Identical repeats count once. Conflicts break continuity for this date.
    days.set(day, days.has(day) && days.get(day) !== row.value ? null : row.value);
  }
  return [...batches.values()];
}

function similarityStats(matches, horizon) {
  const key = "change" + horizon;
  const valid = matches.filter(r => Number.isFinite(r[key])).sort((a, b) => a[key] - b[key]);
  const changes = valid.map(r => r[key]);
  const mid = median(changes);
  const reverse = mid > 0 ? valid.find(r => r[key] <= 0) : valid.slice().reverse().find(r => r[key] > 0);
  return {
    n: valid.length, median: mid, p25: quantile(changes, .25), p75: quantile(changes, .75),
    upRate: valid.length ? changes.filter(x => x > 0).length / valid.length : null,
    counterexample: reverse || null
  };
}

function findSimilarWindows(rows, options) {
  const {model, metric, stage, end, cycle, source, mode = "normalized"} = options;
  const length = Number(options.length || 28);
  const result = {reason: "", query: null, matches: [], stats: {7: similarityStats([], 7), 28: similarityStats([], 28)}};
  function unavailable(reason) {
    result.reason = reason;
    return result;
  }
  if (![7, 14, 28].includes(length) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || isoAdd(end, 0) !== end) {
    return unavailable("缺少有效截至日或观察天数");
  }
  if (metric === "小订数量" ? stage !== "小订阶段" : !["首销", "平销"].includes(stage)) {
    return unavailable("当前口径缺少可比的单一阶段");
  }
  const start = isoAdd(end, 1 - length);
  const batches = similarityBatches(rows, metric, stage, end);
  const targets = batches.filter(b => b.model === model && b.days.has(end) &&
    (!cycle || cycle === b.cycle) && (!source || source === b.source));
  if (!targets.length) return unavailable("截至日无同阶段完整观测或缺少批次、来源");
  if (targets.length > 1) return unavailable("截至日对应多个批次或来源");
  const target = targets[0];
  const queryValues = Array.from({length}, (_, i) => target.days.get(isoAdd(start, i)));
  const missing = queryValues.filter(x => !Number.isFinite(x)).length;
  if (missing) return unavailable("同阶段、同批次、同来源缺 " + missing + " 天完整观测");

  function describe(batch, first, last, values) {
    const mean = values.reduce((sum, value) => sum + value, 0) / length;
    const curve = mode === "raw" ? values : mean > 0 && values.every(x => x >= 0)
      ? values.map(x => x / mean) : null;
    return {model: batch.model, cycle: batch.cycle, source: batch.source, start: first, end: last,
      values, curve, mean};
  }
  const query = describe(target, start, end, queryValues);
  if (!query.curve) return unavailable(query.mean <= 0 ? "日均非正，无法归一" : "窗口含负值，无法归一");
  result.query = query;
  const family = comparableDailySource(query.source, query.model);
  const best = new Map();
  for (const batch of batches) {
    if (batch.model === model || comparableDailySource(batch.source, batch.model) !== family) continue;
    const batchKey = JSON.stringify([batch.model, batch.cycle]);
    const dates = [...batch.days.keys()].filter(d => d < start && batch.days.get(d) !== null).sort();
    // All dates are unique and sorted. A span of N-1 days proves N contiguous observations.
    const times = dates.map(d => Date.parse(d) / 86400000);
    for (let i = 0; i + length + 7 <= dates.length; i++) {
      const last = i + length - 1;
      if (times[last + 7] - times[i] !== length + 6) continue;
      const values = dates.slice(i, last + 1).map(d => batch.days.get(d));
      const candidate = describe(batch, dates[i], dates[last], values);
      if (!candidate.curve) continue;
      const distance = candidate.curve.reduce((sum, x, j) => sum + Math.abs(x - query.curve[j]), 0) / length;
      const previous = best.get(batchKey);
      if (previous && (previous.distance < distance ||
        (previous.distance === distance && previous.start <= candidate.start))) continue;
      best.set(batchKey, {...candidate, distance, batch});
    }
  }

  // Later values and the availability of the longer horizon have no role in ranking.
  const ranked = [...best.values()].sort((a, b) =>
    a.distance - b.distance || a.start.localeCompare(b.start) || a.model.localeCompare(b.model));
  const occupied = new Map();
  for (const {batch, ...match} of ranked) {
    for (const h of [7, 28]) {
      const cutoff = isoAdd(match.end, h);
      let reason = "";
      let average = null;
      if (cutoff >= start) {
        reason = "后续期触及查询窗口";
      } else {
        const later = Array.from({length: h}, (_, i) => batch.days.get(isoAdd(match.end, i + 1)));
        if (!later.every(Number.isFinite)) {
          reason = "同阶段、同来源后续不足 " + h + " 天";
        } else {
          average = later.reduce((sum, value) => sum + value, 0) / h;
          if (match.mean <= 0) reason = "匹配日均非正";
          else if (match.values.some(x => x < 0) || later.some(x => x < 0)) reason = "含负值";
        }
      }
      match["end" + h] = cutoff;
      match["mean" + h] = average;
      match["reason" + h] = reason;
      match["change" + h] = reason ? null : (average - match.mean) / match.mean;
    }
    const reservedTo = match.mean28 === null ? match.end7 : match.end28;
    const used = occupied.get(match.model) || [];
    if (used.some(span => span.start <= reservedTo && span.end >= match.start)) continue;
    used.push({start: match.start, end: reservedTo});
    occupied.set(match.model, used);
    result.matches.push(match);
  }
  if (!result.matches.length) return unavailable("查询期前无其他车型的同阶段可比窗口及完整后续 7 天");
  for (const h of [7, 28]) result.stats[h] = similarityStats(result.matches, h);
  return result;
}
