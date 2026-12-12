import importlib.util
import unittest
from datetime import date, timedelta
from pathlib import Path


spec = importlib.util.spec_from_file_location(
    "year_transition", Path(__file__).resolve().parents[1] / "core" / "year_transition.py")
transitions = importlib.util.module_from_spec(spec)
spec.loader.exec_module(transitions)

D1 = date(2025, 12, 29)
NET, LOCK = "留存大定", "交车锁单"
SERIES = "样例 A"
OLDER, OLD, NEW = (f"{SERIES} {year}款" for year in (2024, 2025, 2026))
MASTERS = [{"代际名": OLD, "首销开始": date(2024, 11, 6)}, {"代际名": NEW, "首销开始": D1}]


def facts(model, pre, post, metric=NET):
    rows = []
    for i, value in enumerate(pre + post, -len(pre)):
        if value is None:
            continue
        stage = "平销" if model != NEW else ("首销前" if i < 0 else "首销")
        rows.append(dict(model=model, metric=metric, date=D1 + timedelta(days=i),
                         stage=stage, source="日实绩" + model, value=value))
    return rows


def panel():
    return (facts(OLD, [100] * 6 + [400], [100] * 5 + [50, 50])
            + facts(NEW, [0] * 7, [70] * 6 + [80]))


def select(rows, masters=MASTERS, metric=NET, cutoff=None, window=7):
    matches = transitions.build_year_transitions(rows, masters, cutoff)
    return next(r for r in matches if r["model"] == NEW and r["metric"] == metric and r["window"] == window)


class YearTransitionTests(unittest.TestCase):

    def test_reader_keeps_prelaunch_zero_and_series_only_for_year_comparison(self):
        from collections import Counter
        from openpyxl import Workbook
        from static.analyze_sales_patterns import read_resolved_panel

        book = Workbook()
        self.addCleanup(book.close)
        master = book.active
        master.title = "车型基本信息"
        master.append(["代际名", "首销开始", "首销结束"])
        for row in MASTERS:
            master.append([row["代际名"], row["首销开始"], row["首销开始"] + timedelta(days=20)])
        daily = book.create_sheet("小订首销平销by天")
        daily.append(["代际名", "日期", "订单阶段", "留存大定", "字段来源", "日期状态"])
        for obs in panel() + facts(SERIES, [200] * 7, [210] * 7):
            daily.append([obs["model"], obs["date"], obs["stage"], obs["value"], "留存大定=日实绩", "已结束日"])
        context = {"masters": [], "extra": []}
        sales, _ = read_resolved_panel(book, Counter(), context)
        self.assertFalse(any(r["stage"] == "首销前" or r["model"] == SERIES for r in sales))
        result = select(sales + context["extra"], context["masters"])
        self.assertEqual((result["old_change"], result["new_change"], result["series_change"]), (-400, 500, 70))

    def test_cross_year_and_separate_metrics(self):
        rows = panel() + facts(OLD, [1] * 7, [2] * 7, LOCK) + facts(NEW, [0] * 7, [3] * 7, LOCK)
        result = select(rows)
        self.assertEqual(result["before_start"], date(2025, 12, 22))
        self.assertEqual(result["after_end"], date(2026, 1, 4))
        self.assertEqual((result["old_change"], result["new_change"], result["series_change"]), (-400, 500, 100))
        self.assertAlmostEqual(result["new_share"], 500 / 1100)
        self.assertEqual(select(rows, metric=LOCK)["series_change"], 28)

    def test_new_prelaunch_missing_is_not_zero(self):
        rows = [r for r in panel() if r["stage"] != "首销前"]
        result = select(rows)
        self.assertIsNone(result["new_before"])
        self.assertIsNone(result["new_change"])
        self.assertIsNone(result["series_change"])
        self.assertEqual(result["new_after"], 500)
        self.assertEqual(result["old_change"], -400)
        self.assertAlmostEqual(result["new_share"], 500 / 1100)
        actual = select(rows + facts(SERIES, [100] * 6 + [400], [160] * 6 + [140]))
        self.assertIsNone(actual["new_change"])
        self.assertEqual(actual["series_change"], 100)
        self.assertIn("车系实绩", actual["scope"])

    def test_three_generations_and_parent_child_totals(self):
        masters = MASTERS + [{"代际名": OLDER, "首销开始": date(2023, 1, 1)},
                             {"代际名": OLD, "二级代际名": OLD + " 甲版", "首销开始": date(2024, 11, 6)}]
        rows = panel() + facts(OLDER, [30] * 7, [10] * 7) + facts(OLD + " 甲版", [1] * 7, [5] * 7)
        result = select(rows, masters)
        self.assertEqual(result["series_change"], -40)
        self.assertEqual(result["old_change"], -400)
        self.assertIn(OLDER, result["scope"])
        self.assertAlmostEqual(result["new_share"], 500 / 1170)
        actual = select(rows + facts(SERIES, [200] * 7, [210] * 7), masters)
        self.assertEqual(actual["series_change"], 70)
        self.assertAlmostEqual(actual["new_share"], 500 / 1470)

    def test_full_comparable_dates_or_explicit_insufficiency(self):
        rows = panel()
        result = select(rows, cutoff=D1 + timedelta(days=2), window=28)
        self.assertEqual(result["days"], 3)
        self.assertEqual((result["old_before"], result["old_after"]), (600, 300))
        self.assertEqual(result["series_change"], -90)
        rows.pop(10)
        result = select(rows, cutoff=D1 + timedelta(days=6))
        self.assertIsNone(result["old_change"])
        self.assertIsNone(result["series_change"])
        self.assertIn("后期缺1天", result["reason"])
        self.assertEqual(result["new_change"], 500)

    def test_source_switch_and_conflicting_duplicate_are_not_summed(self):
        rows = panel()
        rows[5]["source"] = "不同来源"
        self.assertIsNone(select(rows)["series_change"])
        rows = panel()
        rows.append(dict(rows[-1], value=200))
        self.assertIsNone(select(rows)["new_after"])

    def test_unmapped_names_and_same_year_editions_are_not_matched(self):
        master = [{"代际名": OLD, "二级代际名": OLD + version, "首销开始": D1} for version in (" 甲版", " 乙版")]
        master += [{"代际名": "样例 A&B 2026款", "首销开始": D1},
                   {"代际名": "样例 A Max 2026款", "首销开始": D1}]
        results = transitions.build_year_transitions([], master, D1)
        self.assertEqual({r["model"] for r in results}, {r["代际名"] for r in master})
        self.assertTrue(all(r["status"] == "未配对" and r["reason"] for r in results))

    def test_simultaneous_ambiguous_launch_keeps_direct_total(self):
        masters = [dict(m, 车系=SERIES, 年款=year) for m, year in zip(MASTERS, [2025, 2026])]
        masters.append(dict(masters[-1], 代际名="同期另一款"))
        rows = panel() + facts(SERIES, [200] * 7, [210] * 7)
        results = transitions.build_year_transitions(rows, masters)
        result = next(r for r in results if r.get("old_model") == OLD and r["window"] == 7)
        self.assertEqual(result["series_change"], 70)
        self.assertIsNone(result["new_after"])
        self.assertIn("同期另一款", result["scope"])
        self.assertIsNone(result["new_share"])


if __name__ == "__main__":
    unittest.main()
