"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const template = name => fs.readFileSync(path.join(__dirname, "..", "templates", name + ".js"), "utf8");
const page = template("patterns");
// Use the offline page's date and distribution helpers, without starting its DOM.
const helpers = page.slice(page.indexOf("const dateOnly ="), page.indexOf("const monthDays ="));
const {findSimilarWindows, isoAdd} = vm.runInNewContext(
  helpers + "\n" + template("similarity") + "\n({findSimilarWindows, isoAdd})");

const config = {model: "查询车", metric: "留存大定", stage: "平销", end: "2025-02-28"};
const repeat = (count, value) => Array(count).fill(value);
const ramp = Array.from({length: 28}, (_, i) => 73 + i * 2); // mean 100
function days(model, start, values, overrides = {}) {
  return values.map((value, i) => ({
    model, date: isoAdd(start, i), value, metric: config.metric,
    stage: "平销", cycle: "平销", launch_start: start,
    source: "订单.xlsx｜" + model + "by天", ...overrides
  }));
}
const query = days(config.model, "2025-02-01", ramp.map(x => x * 2));
const history = days("甲车", "2024-12-01", [...ramp, ...repeat(7, 115)]);
const run = (extra, options = {}) => findSimilarWindows([...query, ...extra], {...config, ...options});

test("归一距离、原量距离、跨年七日后续与未满四周", () => {
  const result = run(history);
  assert.equal(result.query.mean, 200);
  assert.equal(result.matches[0].distance, 0);
  assert.equal(result.matches[0].mean7, 115);
  assert.equal(result.matches[0].change7, .15);
  assert.equal(result.stats[7].median, .15);
  assert.equal(result.stats[7].upRate, 1);
  assert.equal(result.stats[28].n, 0);
  assert.equal(result.stats[28].median, null);
  assert.equal(run(history, {mode: "raw"}).matches[0].distance, 100);
});

test("分档样本、反例、同一批次只选一个窗口，涨跌不影响排名", () => {
  const second = days("乙车", "2024-04-01", [...ramp, ...repeat(28, 70)]);
  const third = days("丙车", "2024-06-01", [...ramp, ...repeat(28, 120)]);
  const result = run([...history, ...second, ...third, ...history]);
  assert.equal(result.matches.length, 3);
  assert.equal(result.stats[7].n, 3);
  assert.equal(result.stats[28].n, 2);
  assert.equal(result.stats[7].upRate, 2 / 3);
  assert.equal(result.stats[7].counterexample.model, "乙车");
  assert.ok(Math.abs(result.stats[28].p25 + .175) < 1e-10);
  assert.equal(result.matches[0].model, "乙车");
  const altered = days("乙车", "2024-04-01", [...ramp, ...repeat(28, 500)]);
  const updated = run([...history, ...altered, ...third]);
  assert.equal(updated.matches[0].model, "乙车");
  assert.equal(updated.matches[0].start, result.matches[0].start);
  assert.equal(updated.matches[0].distance, result.matches[0].distance);
});

test("缺日、跨车型活动、来源和阶段不衔接，重复冲突和未结束日排除", () => {
  assert.equal(run(history.filter((_, i) => i !== 9)).matches.length, 0);
  assert.equal(run([...history, {...history[0], value: 444}]).matches.length, 0);
  for (const shift of [{metric: "交车锁单"}, {stage: "首销"}, {launch_start: "2024-11-01"},
    {source: "其他来源.xlsx｜甲车by天"}, {value: null}, {complete: false}]) {
    const broken = history.map((r, i) => i === 16 ? {...r, ...shift} : r);
    assert.equal(run(broken).matches.length, 0);
  }
  assert.equal(run(history.map(r => ({...r, source: "其他来源.xlsx｜甲车by天"}))).matches.length, 0);
  assert.equal(run(days(config.model, "2024-10-01", [...ramp, ...repeat(7, 100)])).matches.length, 0);
  assert.match(findSimilarWindows([...query.slice(1), ...history], config).reason, /缺 1 天/);
});

test("查询窗口与历史后续严格隔离、截至日后记录无影响", () => {
  const touches = days("甲车", "2024-12-29", [...ramp, ...repeat(7, 110)]);
  assert.equal(run(touches).matches.length, 0);
  const overlaps28 = days("甲车", "2024-12-20", [...ramp, ...repeat(28, 110)]);
  assert.equal(run(overlaps28).stats[7].n, 1);
  assert.equal(run(overlaps28).stats[28].n, 0);
  const future = days("甲车", "2025-03-01", repeat(90, 900));
  assert.deepEqual(run([...history, ...future]), run(history));
});

test("日均为零只可对比原量，零基数没有涨幅", () => {
  const zeros = days("乙车", "2024-02-01", [...repeat(28, 0), ...repeat(7, 10)]);
  assert.equal(run(zeros).matches.length, 0);
  const raw = run(zeros, {mode: "raw"});
  assert.equal(raw.matches[0].change7, null);
  assert.equal(raw.stats[7].n, 0);
  assert.match(findSimilarWindows(query.map(r => ({...r, value: 0})), config).reason, /非正/);
});

test("7/14 日和小订只在小订阶段匹配", () => {
  for (const length of [7, 14]) {
    const presale = [...history, ...query].map(r => ({
      ...r, metric: "小订数量", stage: "小订阶段", cycle: r.launch_start, source: "小订进度"
    }));
    const options = {...config, metric: "小订数量", length};
    assert.equal(findSimilarWindows(presale, options).matches.length, 0);
    const result = findSimilarWindows(presale, {...options, stage: "小订阶段"});
    assert.equal(result.query.curve.length, length);
    assert.equal(result.matches.length, 1);
  }
});
