import sys
import unittest
from collections import Counter
from pathlib import Path
from datetime import date, timedelta
from unittest import TestCase

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from core.rule_validation import (
    CANCELLATION, CONVERSION, LAUNCH, MONTH, MONTH_END, PRESALE, WEEK, build_rule_validation,
)
from static.analyze_sales_patterns import analyze, period_comparisons

DAY = timedelta(days=1)
CALENDAR = {"years": {2023, 2024, 2025}, "events": [], "holidays": {}, "work": set()}


def observations(model, start, values, metric="留存大定", stage="平销", **extra):
    return [dict(model=model, metric=metric, stage=stage, cycle=str(start) if stage != "平销" else stage,
                 source="已核实来源｜" + model + "by天", date=start+i*DAY,
                 life=i+1 if stage != "平销" else None, value=value, **extra)
            for i, value in enumerate(values) if value is not None]


def validate(panel, curves=(), cutoff="2025-01-01"):
    results = analyze(panel, CALENDAR)
    results["period_comparisons"] = period_comparisons(panel, CALENDAR)
    return build_rule_validation(panel, CALENDAR, {"source_cutoff": cutoff, "curves": curves}, results)


class RuleValidationTests(TestCase):
    def test_weekend_reversal_exposes_failure_and_never_uses_future_or_same_model_in_holdout(self):
        start = date(2024, 1, 1)
        positive = [100]*5 + [200, 200]
        negative = [100]*5 + [50, 50]
        panel = observations("甲", start, positive*2 + negative)
        before = validate(panel)
        failed = next(r for r in before if r["method"] == "时间滚动" and r["status"] == "有效")
        self.assertEqual((failed["rule"], failed["start"], failed["end"]),
                         (WEEK, date(2024, 1, 20), date(2024, 1, 21)))
        self.assertEqual((failed["actual"], failed["baseline"], failed["prediction"]), (100, 200, 400))
        self.assertEqual(failed["train_end"], date(2024, 1, 14))
        self.assertLess(failed["train_end"], failed["start"])
        self.assertFalse(any(r["status"] == "有效" for r in before if r["method"] == "整车留出"))
        future = observations("甲", start+21*DAY, [700]*7)
        self.assertEqual(before, [r for r in validate(panel+future) if r["start"] < start+21*DAY])
        self.assertEqual(before, validate(panel+future, cutoff="2024-01-22"))
        self.assertFalse(any(r["status"] == "有效" for r in validate(panel, cutoff="2024-01-21")))
        others = observations("乙", start, [100]*14)
        holdout = next(r for r in validate(panel+others) if r["method"] == "整车留出" and r["status"] == "有效")
        self.assertEqual((holdout["model"], holdout["train_models"], holdout["factor"]), ("甲", 1, 1))
        editions = [{"raw": {"代际名": "母车型", "二级代际名": child}} for child in ("甲", "乙")]
        self.assertFalse(any(r["method"] == "整车留出" and r["status"] == "有效"
                             for r in validate(panel+others, editions)))
        siblings = [dict(row, primary_generation="母车型") for row in panel+others]
        self.assertFalse(any(r["method"] == "整车留出" and r["status"] == "有效"
                             for r in validate(siblings)))

    def test_month_end_and_month_over_month_use_identical_target_days(self):
        panel = observations("甲", date(2024, 1, 1), [10]*121)
        rows = [r for r in validate(panel) if r["method"] == "时间滚动" and
                r["status"] == "有效" and r["end"] == date(2024, 4, 30)]
        self.assertEqual({r["rule"]: (r["actual"], r["baseline"], r["prediction"]) for r in rows},
                         {MONTH_END: (70, 70, 70), MONTH: (300, 300, 300)})

    def test_complete_launch_week_isolated_by_both_metric_and_source(self):
        panel = []
        for model, month in (("甲", 1), ("乙", 2), ("丙", 3)):
            first = date(2024, month, 1)
            for metric in ("留存大定", "交车锁单"):
                panel.extend(observations(model, first, [10]*7 + [5]*7, metric, "首销",
                                          launch_start=first, launch_end=first+13*DAY))
        def valid_launch():
            return [r for r in validate(panel) if r["status"] == "有效" and r["rule"] == LAUNCH]
        self.assertEqual(Counter(r["metric"] for r in valid_launch()), {"留存大定": 2, "交车锁单": 2})
        panel[-1]["source"] = "其它来源"
        self.assertEqual({r["metric"] for r in valid_launch()}, {"留存大定"})
        panel[-15]["value"] = -1
        self.assertEqual(valid_launch(), [])

    def test_cumulative_rates_require_aligned_complete_presales_and_valid_snapshots(self):
        panel, curves = [], []
        for model, month in (("甲", 1), ("乙", 2), ("丙", 3)):
            start = date(2024, month, 1)
            anchor = start+5*DAY
            small = dict(small_start=start, small_end=anchor-DAY)
            panel.extend(observations(model, start, [40, 20, 10, 10, 20], "小订数量", "小订阶段", **small))
            panel.extend(observations(model, anchor, [10]*7, "小转大", "首销",
                                      launch_start=anchor, launch_end=anchor+6*DAY, **small))
            for topic in ("累计小订转化率", "首销期累计退订率"):
                curves.extend(dict(model=model, curve=topic, stage="首销", anchor_date=anchor, day=i,
                                   date=anchor+(i-1)*DAY, denominator=100, denominator_field="总小订",
                                   is_cumulative=True, status="有效（累计快照）", value=i/10) for i in range(1, 8))

        def last():
            return {r["rule"]: r for r in validate(panel, curves) if r["model"] == "丙" and
                    r["method"] == "整车留出" and r["status"] == "有效"}
        good = last()
        self.assertEqual((good[PRESALE]["baseline"], good[PRESALE]["prediction"]), (.2, .4))
        self.assertAlmostEqual(good[CONVERSION]["prediction"], .7)
        self.assertAlmostEqual(good[CANCELLATION]["prediction"], .7)
        curves[-1]["is_cumulative"] = False
        self.assertNotIn(CANCELLATION, last())
        curves[-8]["denominator"] = 0
        self.assertNotIn(CONVERSION, last())
        curves[-8]["denominator"] = 90
        self.assertNotIn(CONVERSION, last())
        curves[-8]["denominator"] = 100
        for row in panel:
            if row["model"] == "丙" and row["stage"] == "首销":
                row["small_end"] = row["launch_start"] + DAY
        self.assertNotIn(CONVERSION, last())
        for row in panel:
            if row["model"] == "丙" and row["stage"] == "首销":
                row["small_end"] = row["launch_start"] - DAY
        panel.pop(-9)
        self.assertNotIn(CONVERSION, last())
        self.assertNotIn(PRESALE, last())


if __name__ == "__main__":
    unittest.main()
