"""同车系相邻年款的日历对照；保留可核对的部分量，不从缺日推算。"""
from __future__ import annotations

import math
import re
from collections import defaultdict
from datetime import date, datetime, timedelta

_METRICS = ("留存大定", "交车锁单")
_WINDOWS = (7, 14, 28)
# The legacy master has parent generation names but no series/year columns.
# Exact, complete three-token names only. Edition suffixes and combinations
# are intentionally ineligible without a maintained mapping.
_NAME = re.compile(r"([\w-]+ [A-Za-z0-9-]+) ((?:19|20)\d{2})款")


def _day(value):
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        return None


def _identity(master, name):
    if any(mark in name for mark in ("&", "＆", "/", "、", "汇总", "合计")):
        return None
    declared = str(master.get("车系") or master.get("车系名") or "").strip()
    year = str(master.get("年款") or "").strip().removesuffix("款")
    brand = str(master.get("品牌") or "").strip()
    parsed = _NAME.fullmatch(name)
    if declared and re.fullmatch(r"(?:19|20)\d{2}", year):
        if parsed and parsed[2] != year:
            return None
        if brand and not declared.startswith(brand + " "):
            declared = brand + " " + declared
        return declared, int(year), "车系与年款字段"
    if not parsed or year and year != parsed[2]:
        return None
    series = parsed[1]
    if declared and declared not in (series, series.split(" ")[1]):
        return None
    return series, int(parsed[2]), "一级代际名严格解析"


def _catalog(masters):
    by_parent = defaultdict(list)
    for row in masters:
        parent = str(row.get("代际名") or row.get("订单分析代际名") or "").strip()
        if parent:
            by_parent[parent].append(row)
    catalog = defaultdict(lambda: defaultdict(list))
    invalid = []
    for parent, rows in by_parent.items():
        names = sorted({parent, *(str(r["二级代际名"]) for r in rows if r.get("二级代际名"))})
        identities = {_identity(r, parent) for r in rows}
        starts = [_day(r.get("首销开始")) for r in rows]
        item = dict(model=parent, models=names, launch_start=min(starts) if all(starts) else None)
        if len(identities) != 1 or None in identities:
            invalid.append(dict(item, reason="车系或年款不明确，组合及版本名无法确认配对"))
            continue
        series, year, mapping = identities.pop()
        item.update(series=series, year=year, mapping=mapping)
        catalog[series][year].append(item)
    return catalog, invalid


def _observations(panel, cutoff, families):
    values = defaultdict(dict)
    for row in panel:
        day, metric = _day(row.get("date")), row.get("metric")
        if not day or day > cutoff or metric not in _METRICS:
            continue
        if row["model"] not in families and row.get("stage") not in ("首销前", "首销", "平销"):
            continue
        amount = row.get("value")
        if isinstance(amount, bool) or not isinstance(amount, (int, float)) or not math.isfinite(amount):
            continue
        key = (metric, row["model"])
        point = (amount, row.get("source"), _day(row.get("launch_start")))
        # Duplicate and conflicting inputs can never be counted twice.
        if day in values[key] and values[key][day] != point:
            values[key][day] = None
        else:
            values[key][day] = point
    return values


def _measure(daily, dates):
    points = [daily.get(day) for day in dates]
    count = sum(p is not None for p in points)
    total = sum(p[0] for p in points) if count == len(dates) else None
    return total, count


def _compare(daily, before, after):
    pre, npre = _measure(daily, before)
    post, npost = _measure(daily, after)
    facts = [daily[d] for d in before + after if daily.get(d)]
    sources = {p[1] for p in facts if p[1]}
    launches = {p[2] for p in facts if p[2]}
    problems = []
    if npre < len(before):
        problems.append(f"前期缺{len(before) - npre}天")
    if npost < len(after):
        problems.append(f"后期缺{len(after) - npost}天")
    if len(sources) > 1 or len(launches) > 1:
        problems.append("来源或批次变化")
    return dict(before=pre, after=post, change=None if problems else post - pre,
                counts=f"{npre}/{npost}", problems=problems)


def _series_values(values, metric, series, members, dates):
    # A series total and disjoint generation rows are alternative views.
    # Never mix them day by day or add a generation to its editions.
    actual = values.get((metric, series), {})
    if all(actual.get(day) for day in dates):
        return actual, "车系实绩", ""
    if len({item["year"] for item in members}) != len(members):
        return actual, "车系实绩", "同年多款无法确认互斥"
    annual = [values.get((metric, item["model"]), {}) for item in members]
    summed = {}
    for day in dates:
        points = [rows.get(day) for rows in annual]
        if all(points):
            # Each generation may have its own sheet. A change within any
            # one of these source series invalidates its cross-window delta.
            sources = tuple((p[1], p[2]) for p in points)
            summed[day] = (sum(p[0] for p in points), sources, None)
    if len(summed) == len(dates) or not any(actual.get(d) for d in dates):
        return summed, "可比年款合计", ""
    return actual, "车系实绩", ""


def _window_result(pair, family, values, metric, width, days):
    anchor = pair["launch_start"]
    before = [anchor - timedelta(days=n) for n in range(days, 0, -1)]
    after = [anchor + timedelta(days=n) for n in range(days)]
    dates = before + after
    participants = [
        item for item in family
        if item["year"] in (pair["year"], pair["year"] - 1)
        or item["launch_start"] in dates
        or any(values.get((metric, name), {}).get(d) for name in item["models"] for d in dates)
    ]
    total, basis, limitation = _series_values(values, metric, pair["series"], participants, dates)
    scope = "、".join(item["model"] for item in participants)
    record = dict(pair, metric=metric, window=width, days=days,
                  before_start=before[0], before_end=before[-1], after_end=after[-1],
                  scope=basis + " · " + scope)
    problems, observed = [], []
    if pair.get("ambiguity"):
        problems.append(pair["ambiguity"])
    if limitation:
        problems.append(limitation)
    for prefix, label, daily in (
        ("old", "老款", values.get((metric, pair["old_model"]), {})),
        ("new", "新款", values.get((metric, pair["model"]), {})),
        ("series", "车系", total),
    ):
        if prefix in pair.get("ambiguous_parts", []):
            daily = {}
        part = _compare(daily, before, after)
        for key in ("before", "after", "change"):
            record[f"{prefix}_{key}"] = part[key]
        observed.append(label + part["counts"])
        if part["problems"]:
            problems.append(label + "、".join(part["problems"]))
    new, overall = record["new_after"], record["series_after"]
    record["new_share"] = None
    if new is not None and overall is not None:
        if overall > 0 and 0 <= new <= overall:
            record["new_share"] = new / overall
        else:
            problems.append("后期合计非正或新款量超出合计范围")
    record["observed"] = "前/后天数 · " + " · ".join(observed)
    record["reason"] = "；".join(problems)
    has_values = any(record[k] is not None for k in ("old_change", "new_after", "series_change"))
    record["status"] = "完整" if not problems else "部分可比" if has_values else "资料不足"
    return record


def build_year_transitions(panel, masters, cutoff=None):
    """Publish equal-duration comparisons for all selectable as-of dates through D28."""
    last = _day(cutoff) or max((_day(r.get("date")) for r in panel if _day(r.get("date"))), default=date.min)
    catalog, invalid = _catalog(masters)
    values = _observations(panel, last, catalog)
    result = []
    known = {name for years in catalog.values() for items in years.values()
             for item in items for name in item["models"]}
    known.update(name for item in invalid for name in item["models"])
    for model in sorted({name for _, name in values} - known - set(catalog)):
        invalid.append(dict(model=model, models=[model], reason="缺车型基本信息"))
    for series, years in catalog.items():
        family = [item for items in years.values() for item in items]
        for item in family:
            year, start = item["year"], item["launch_start"]
            prior = years.get(year - 1, [])
            if not prior:
                reason = "同车系缺相邻上一年款"
            elif not start or any(not p["launch_start"] for p in prior):
                reason = "首销日不完整"
            elif start <= max(p["launch_start"] for p in prior):
                reason = "年款和首销先后不一致"
            elif start > last:
                reason = "尚无完整上市日"
            else:
                peers = years[year]
                names = sorted({name for p in prior + peers for name in p["models"]})
                pair = dict(item, old_model="、".join(p["model"] for p in prior), models=names)
                if len(prior) > 1 or len(peers) > 1:
                    reason = "同年多个代际，拆分关系不唯一"
                    invalid.append(dict(item, reason=reason))
                    # A directly observed family total remains identifiable even if
                    # allocation across several simultaneous launches is unknown.
                    if not any((m, series) in values for m in _METRICS):
                        continue
                    event = [p for p in peers if p["launch_start"] == start]
                    if event[0] is not item:
                        continue
                    pair.update(model="、".join(p["model"] for p in event), ambiguity=reason,
                                ambiguous_parts=[k for k, group in (("old", prior), ("new", peers))
                                                 if len(group) > 1])
                elapsed = min((last - start).days + 1, max(_WINDOWS))
                widths = sorted(set(range(1, elapsed + 1)).union(_WINDOWS))
                for metric in _METRICS:
                    if pair.get("ambiguity") and (metric, series) not in values:
                        continue
                    for width in widths:
                        result.append(_window_result(pair, family, values, metric, width, min(elapsed, width)))
                continue
            invalid.append(dict(item, reason=reason))
    for item in invalid:
        for metric in _METRICS:
            for width in _WINDOWS:
                result.append(dict(item, metric=metric, window=width, days=0, status="未配对"))
    return result
