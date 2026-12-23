"""Single-rule rolling hindcasts from the report's already resolved daily data."""
from __future__ import annotations

from calendar import monthrange
from collections import defaultdict
from datetime import date, timedelta
from itertools import groupby
from math import isfinite
from statistics import median

WEEK = "周末日均是工作日的多少？"
MONTH_END = "月末7天日均是前段的多少？"
MONTH = "本月日均是上月的多少？"
LAUNCH = "首销第2周是首周的多少？"
FIRST_WEEK = "第3至7天日均是首日的多少？"
LAUNCH_END = "首销末周是前一周的多少？"
HANDOFF = "首销结束后首周是末周的多少？"
HANDOFF_CROSS = "首销结束后首周是末周的多少？（跨来源）"
PRESALE = "小订首日完成了全期的多少？"
CONVERSION = "首销D7累计小订转化率"
CANCELLATION = "首销D7累计退订率"
# Stable identifiers shared by the study, validation, and evidence panels.
RULE_IDS = {
    WEEK: "week", MONTH_END: "monthEnd", MONTH: "month", LAUNCH: "launch",
    FIRST_WEEK: "firstWeek", LAUNCH_END: "launchEnd", HANDOFF: "handoff",
    HANDOFF_CROSS: "handoffCross", PRESALE: "presale",
    CONVERSION: "conversion", CANCELLATION: "cancellation",
}
FOCUS = {"小订数量", "留存大定", "交车锁单"}
KEY = ("model", "metric", "stage", "cycle", "source")
DAY = timedelta(days=1)


def _date(value):
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        return None


def _valid(value):
    return isinstance(value, (float, int)) and not isinstance(value, bool) and isfinite(value) and value >= 0


def _key(row):
    return tuple(row.get(k) for k in KEY)


def _sample(key, rule, start, end, actual, baseline, basis, *, denominator=None, problem=""):
    sample = dict(zip(KEY, key))
    sample.update(rule=rule, rule_id=RULE_IDS[rule], start=start, end=end, cutoff=start-DAY, period=start.isoformat(),
                  unit="台" if rule not in (PRESALE, CONVERSION, CANCELLATION) else "比例",
                  actual=actual, baseline=baseline, denominator=denominator, basis=basis, status=problem)
    return sample


def _total(days, first, length):
    values = [days.get(first + i * DAY) for i in range(length)]
    if length > 0 and all(_valid(value) for value in values):
        return sum(values)
    return None


def _calendar_samples(series, results):
    # Calendar eligibility (ordinary weeks, complete months) is shared with the homepage.
    for row in results.get("weekly", ()):
        key = _key(row)
        if key not in series:
            continue
        days = series[key]
        first = row["week"]
        weekdays = _total(days, first, 5)
        weekend = _total(days, first + 5*DAY, 2)
        if weekdays and weekend is not None:
            yield _sample(key, WEEK, first+5*DAY, first+6*DAY, weekend, weekdays*2/5,
                          "工作日日均 × 2 天 × 历史周末倍率")
    for row in results.get("monthly", ()):
        key = _key(row)
        if key not in series:
            continue
        first = date(row["year"], row["month"], 1)
        length = monthrange(first.year, first.month)[1]
        start = first + (length-7)*DAY
        early = _total(series[key], first, length-7)
        late = _total(series[key], start, 7)
        if early and late is not None:
            yield _sample(key, MONTH_END, start, start+6*DAY, late, early*7/(length-7),
                          "月前段日均 × 7 天 × 历史月末倍率")
    for row in results.get("period_comparisons", ()):
        key = _key(row)
        if key not in series or row["kind"] != "月" or row["status"] != "有效":
            continue
        if not (_valid(row["previous"]) and row["previous"] > 0 and _valid(row["current"])
                and row["previous_days"] > 0 and row["current_days"] > 0):
            continue
        baseline = row["previous"] / row["previous_days"] * row["current_days"]
        yield _sample(key, MONTH, row["start"], row["end"], row["current"], baseline,
                      "上月日均 × 本月天数 × 历史日均环比")


def _activity_samples(series, bounds, small_totals, cutoff):
    for key, days in series.items():
        model, metric, stage, _, _ = key
        if len(bounds[key]) != 1:
            continue
        first, finish = next(iter(bounds[key]))
        if not first or not finish or finish < first:
            continue
        opening = first + 6*DAY
        if opening <= finish and opening < cutoff and (
                (stage == "首销" and metric in {"交车锁单", "留存大定"}) or
                (stage == "小订阶段" and metric == "小订数量")):
            head = days.get(first)
            rest = _total(days, first+2*DAY, 5)
            # Match the study panel's complete D1–D7 cohort. D2 is observed by
            # the cutoff, although only D1 provides the baseline for D3–D7.
            if _valid(head) and head > 0 and _valid(days.get(first+DAY)) and rest is not None:
                yield _sample(key, FIRST_WEEK, first+2*DAY, opening, rest, head*5,
                              "首日量 × 5 天 × 历史第3至7天/首日倍率")
        if (stage == "首销" and metric in {"交车锁单", "留存大定"} and finish < cutoff
                and (finish-first).days >= 13):
            closing = _total(days, finish-6*DAY, 7)
            previous = _total(days, finish-13*DAY, 7)
            if previous and closing is not None:
                yield _sample(key, LAUNCH_END, finish-6*DAY, finish, closing, previous,
                              "首销倒数第2周总量 × 历史末周倍率")
        if stage == "首销" and metric in {"交车锁单", "留存大定"}:
            end = first + 13*DAY
            if end > finish or end >= cutoff:
                continue
            baseline = _total(days, first, 7)
            actual = _total(days, first+7*DAY, 7)
            if baseline and actual is not None:
                yield _sample(key, LAUNCH, first+7*DAY, end, actual, baseline, "首周总量 × 历史次周倍率")
        if stage == "小订阶段" and metric == "小订数量" and finish < cutoff:
            length = (finish-first).days + 1
            total = _total(days, first, length)
            if total:
                small_totals[model, first, finish].append(total)
                if length > 1:
                    # The held-out total and duration are evaluation facts only.
                    sample = _sample(key, PRESALE, first, finish, days[first]/total, None,
                                  "历史等速首日份额中位数 → 历史首日实际份额中位数", denominator=total)
                    # For the optional inverse calculation only, never a training input.
                    yield dict(sample, opening=days[first])


def _handoff_samples(results):
    # Ratios come from launch_patterns, which already requires complete,
    # non-negative windows. Cross-source batches are scored as their own rule.
    for row in results.get("launch_handoffs", ()):
        start, end = _date(row.get("after_start")), _date(row.get("after7_end"))
        if row.get("status7") != "有效" or row.get("metric") not in FOCUS or not start or not end:
            continue
        key = (row["model"], row["metric"], "首销", row["cycle"], row["source"])
        if _valid(row.get("after7_total")) and _valid(row.get("before_total")) and row["before_total"] > 0:
            cross = row.get("source_relation7", row.get("source_relation")) == "跨来源"
            if cross:
                # Keep each source pair separate even when the launch source is identical.
                key = (*key[:-1], f"{row['source']} → {row.get('current_source', '')}")
            yield _sample(key, HANDOFF_CROSS if cross else HANDOFF, start, end, row["after7_total"], row["before_total"],
                          "首销末周总量 × 历史首销后首周倍率" + ("（首销与平销来源不同）" if cross else ""))


def _paired_rates(anchor, days, small_total):
    rates = []
    for day in range(1, 8):
        observations = days.get(day, ())
        if len(observations) != 1:
            return None, None, "累计曲线缺日或重复"
        point = observations[0]
        if (_date(point.get("date")) != anchor + (day-1)*DAY or
                not str(point.get("status", "")).startswith("有效") or
                point.get("is_cumulative") is not True or point.get("stage") != "首销"):
            return None, None, "累计口径或日期不明"
        if point.get("denominator_field") != "总小订" or point.get("denominator") != small_total:
            return None, None, "总小订分母缺失或与同批小订合计不符"
        value = point.get("value")
        if not _valid(value) or value > 1 or (rates and value < rates[-1]):
            return None, None, "累计率缺失、越界或回退"
        rates.append(value)
    return rates[0], rates[-1], ""


def _rate_samples(curves, small_totals, launches, cutoff):
    topics = {"累计小订转化率": CONVERSION, "首销期累计退订率": CANCELLATION}
    events = defaultdict(lambda: defaultdict(list))
    for point in curves:
        curve = point.get("curve")
        anchor = _date(point.get("anchor_date"))
        if curve in topics and anchor and point.get("day") in range(1, 8):
            events[point["model"], anchor, curve][point["day"]].append(point)
    for (model, anchor, curve), days in events.items():
        end = anchor + 6*DAY
        if end >= cutoff:
            continue
        key = (model, curve, "首销", anchor.isoformat(), curve)
        links = launches.get((model, anchor), set())
        problem = "首销批次或小订窗口无法唯一配对"
        total = baseline = actual = None
        if len(links) == 1:
            first, last, finish = next(iter(links))
            totals = small_totals.get((model, first, last), ())
            if not finish or end > finish:
                problem = "首销不足7天或截止日缺失"
            elif not last or last > anchor or len(totals) != 1:
                problem = "D1时未取得同批完整小订分母"
            else:
                total = totals[0]
                baseline, actual, problem = _paired_rates(anchor, days, total)
        yield _sample(key, topics[curve], anchor+DAY, end, actual, baseline,
                      "D1累计率 + 历史D1至D7增量，最高100%", denominator=total, problem=problem)


def _parameter(sample):
    if sample["rule"] == PRESALE:
        return sample["actual"]
    if sample["unit"] == "比例":
        return sample["actual"] - sample["baseline"]
    return sample["actual"] / sample["baseline"]


def _predict(sample, history, method):
    """Fit one coefficient per fold, balancing models rather than calendar exposure."""
    folds = list(history.values())
    unique_periods = set().union(*(fold["periods"] for fold in folds))
    row = dict(sample, method=method, train_n=sum(fold["n"] for fold in folds),
               train_models=len(folds), train_periods=len(unique_periods),
               train_end=max((fold["last"] for fold in folds), default=None),
               prediction=None, factor=None)
    if sample["status"]:
        return row
    if len(unique_periods) < 2:
        row["status"] = "此前完整独立周期不足2期"
        return row
    factor = median(fold["median"] for fold in folds)
    if sample["rule"] == PRESALE:
        row["baseline"] = median(fold["uniform"] for fold in folds)
        prediction = factor
    elif sample["unit"] == "比例":
        prediction = min(1, sample["baseline"] + factor)
    else:
        prediction = sample["baseline"] * factor
    row.update(factor=factor, prediction=prediction, status="有效")
    return row


def _roll(samples, parent):
    # Release observations only once their outcome is known. A later campaign
    # starting sooner cannot expose a long-running activity's final denominator.
    closed = sorted((s for s in samples if not s["status"]), key=lambda s: s["end"])
    history = {}
    pos = 0
    for start, targets in groupby(sorted(samples, key=lambda s: s["start"]), key=lambda s: s["start"]):
        while pos < len(closed) and closed[pos]["end"] < start:
            item = closed[pos]
            model = item["model"]
            fold = history.setdefault(model, dict(values=[], periods=set(), n=0, speeds=[]))
            fold["values"].append(_parameter(item))
            fold["median"] = median(fold["values"])
            if item["rule"] == PRESALE:
                fold["speeds"].append(1 / ((item["end"]-item["start"]).days + 1))
                fold["uniform"] = median(fold["speeds"])
            fold["n"] += 1
            fold["last"] = item["end"]
            fold["periods"].add(item["period"])
            pos += 1
        for target in targets:
            yield _predict(target, history, "时间滚动")
            held_out = parent.get(target["model"], target["model"])
            other_models = {m: fold for m, fold in history.items() if parent.get(m, m) != held_out}
            yield _predict(target, other_models, "整车留出")


def build_rule_validation(panel, calendar, source_insights, results):
    """Return flat, auditable samples, scoped by the existing UI at display time."""
    # Existing results already apply this calendar's ordinary-week exclusions.
    del calendar
    cutoff = min(date.today(), _date(source_insights.get("source_cutoff")) or date.today())
    series = defaultdict(dict)
    bounds = defaultdict(set)
    launches = defaultdict(set)
    parent = {}
    for row in panel:
        day = _date(row["date"])
        if not day or day >= cutoff:
            continue
        model, metric, stage, cycle, source = key = _key(row)
        if model and row.get("primary_generation"):
            parent[model] = row["primary_generation"]
        anchor, finish = _date(row.get("launch_start")), _date(row.get("launch_end"))
        small = _date(row.get("small_start")), _date(row.get("small_end"))
        if stage == "首销" and day == anchor and all(small):
            launches[model, anchor].add((*small, finish))
        if metric not in FOCUS or not source or not model or not cycle:
            continue
        allowed = ("小订阶段",) if metric == "小订数量" else ("首销", "平销")
        if stage not in allowed:
            continue
        if day == (small[0] if stage == "小订阶段" else anchor):
            bounds[key].add(small if stage == "小订阶段" else (anchor, finish))
        days = series[key]
        days[day] = row["value"] if day not in days else None
    curves = source_insights.get("curves", ())
    for point in curves:
        raw = point.get("raw") or {}
        if raw.get("二级代际名") and raw.get("代际名"):
            parent.setdefault(raw["二级代际名"], raw["代际名"])
    small_totals = defaultdict(list)
    samples = list(_calendar_samples(series, results))
    samples.extend(_activity_samples(series, bounds, small_totals, cutoff))
    samples.extend(_handoff_samples(results))
    samples.extend(_rate_samples(curves, small_totals, launches, cutoff))
    groups = defaultdict(list)
    for sample in samples:
        if sample["end"] >= cutoff:
            continue
        # Only the exact model sheet label is interchangeable across vehicles.
        source = sample["source"].replace("｜" + sample["model"] + "by天", "｜{车型}by天")
        groups[sample["rule"], sample["metric"], sample["stage"], source].append(sample)
    return [row for group in groups.values() for row in _roll(group, parent)]
