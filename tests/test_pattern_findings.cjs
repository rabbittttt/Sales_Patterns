/* Development check for grouped candidate rules, topic conclusions and the
   added month, quarter-end and launch-close studies. Synthetic fixture only;
   values are chosen to make the expected medians easy to verify. */
const assert = require("node:assert/strict");
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || "playwright");

const project = path.resolve(__dirname, "..");
const reportPath = path.resolve(process.argv[2] || path.join(project, "output_file/鸿蒙智行销量规律分析.html"));
const day = (start, offset) => new Date(Date.parse(start + "T00:00:00Z") + offset * 86400000).toISOString().slice(0, 10);
const metric = "留存大定";
const models = [
  {model: "夹具车型A", category: "夹具分类A", opening: [100, 40, 20, 20, 20, 20, 20], previous: 10, closing: 20, march: 40},
  {model: "夹具车型B", category: "夹具分类B", opening: [200, 80, 40, 40, 40, 40, 40], previous: 20, closing: 30, march: 30}
];
const series = [];
for (const m of models) {
  for (let i = 0; i < 21; i++) {
    const value = i < 7 ? m.opening[i] : i < 14 ? m.previous : m.closing;
    series.push({model: m.model, metric, stage: "首销", cycle: "2025-01-01", source: "首销来源", date: day("2025-01-01", i),
      value, life: i + 1, launch_start: "2025-01-01", launch_end: "2025-01-21"});
  }
  for (let i = 21; i < 120; i++) {
    const date = day("2025-01-01", i), month = Number(date.slice(5, 7));
    series.push({model: m.model, metric, stage: "平销", cycle: "平销", source: "平销来源", date,
      value: month === 3 ? m.march : 20, life: null, launch_start: "2025-01-01", launch_end: "2025-01-21"});
  }
}
const base = m => ({model: m.model, metric, stage: "平销", cycle: "平销", source: "平销来源"});
const monthSegments = models.flatMap((m, i) => [2, 3, 4].map(month => ({...base(m), year: 2025, month,
  start: "2025-0" + month + "-01", end: day("2025-0" + (month + 1) + "-01", -1), status: "有效",
  early_index: i ? .8 : .9, middle_index: 1, late_index: i ? 1.2 : 1.1})));
const quarterEnd = models.map((m, i) => ({...base(m), year: 2025, quarter: 1, month: 3, start: "2025-02-01", end: "2025-04-30",
  last_start: "2025-03-01", last_end: "2025-03-31", month_means: [20, m.march, 20], control_mean: 20, ratio: m.march / 20, status: "有效"}));
const handoffs = models.map((m, i) => ({model: m.model, metric, stage: "首销→平销", cycle: "2025-01-01", launch_start: "2025-01-01",
  launch_end: "2025-01-21", start: "2025-01-15", end: "2025-01-28", before_start: "2025-01-15", after_start: "2025-01-22", after7_end: "2025-01-28", after28_end: "2025-02-18",
  before_total: m.closing * 7, after7_total: 140, after28_total: 560, ratio7: 140 / (m.closing * 7), ratio28: 560 / (m.closing * 28),
  status7: "有效", status28: "有效", source_relation7: i ? "同来源" : "跨来源", source_relation28: i ? "同来源" : "跨来源",
  source_relation: i ? "同来源" : "跨来源", source: "首销来源",
  previous_source: "首销来源｜" + m.model + "by天", current_source: (i ? "首销来源｜" : "平销来源｜") + m.model + "by天"}));
const closing = models.flatMap(m => ["时间滚动", "整车留出"].map(method => ({rule: "首销末周是前一周的多少？", method, model: m.model, metric,
  stage: "首销", cycle: "2025-01-01", source: "首销来源", start: "2025-01-15", end: "2025-01-21", period: "2025-01-15", unit: "台",
  actual: m.closing * 7, baseline: m.previous * 7, prediction: null, status: "此前完整独立周期不足2期"})));
const entries = models.map(m => ({model: m.model, category: m.category, metrics: [metric], stages: "首销、平销", brand: "夹具品牌", segment: "SUV", energy: "纯电"}));
const results = {coverage: [], weekly: [], monthly: [], annual: [], holidays: [], lifecycle: [], lock_lags: [], period_comparisons: [],
  period_summary: [], month_progress: [], month_segments: monthSegments, quarter_end: quarterEnd, launch_periods: [], launch_pacing: [],
  launch_handoffs: handoffs, rule_validation: closing, year_transitions: [], model_classes: entries, period_coverage: []};
const fixture = {
  meta: {source_name: "规律展示夹具", date_start: "2025-01-01", date_end: "2025-04-30", analysis_start: "2025-01-01", analysis_end: "2025-04-30",
    generated_at: "2025-05-01T09:00:00", calendar_events: []},
  metrics: [{key: "小订数量", label: "小订", source_label: "小订数量", available: false},
    {key: metric, label: metric, source_label: metric, available: true}, {key: "交车锁单", label: "锁单", source_label: "交车锁单", available: false}],
  series, rules: [], grouping: {entries, categories: entries.map(x => x.category), reason: "测试夹具"}, results,
  forecast: {profiles: [], backtests: [], notes: []}, source_insights: {inventory: [], early_launch: [], curves: [], hourly: [], notes: []}
};

async function rows(locator) {
  return locator.evaluate(table => [...table.querySelectorAll("tbody tr")].map(tr => [...tr.cells].map(td => td.textContent.trim())));
}
async function openPattern(page, domain, pattern) {
  await page.locator("#nav-patterns").click();
  if (!(await page.locator("#pattern-" + pattern).isVisible())) await page.locator("#domain-" + domain).click();
  await page.locator("#pattern-" + pattern).click();
}
const cardByTitle = (page, title) => page.locator("#patternPanels .pattern-card").filter({has: page.getByRole("heading", {name: title, exact: true})});

(async () => {
  const browser = await chromium.launch(process.env.BROWSER_BINARY ? {executablePath: process.env.BROWSER_BINARY, headless: true} : {channel: "chrome", headless: true});
  const context = await browser.newContext({viewport: {width: 1440, height: 1000}});
  const errors = [], requests = [];
  context.on("request", request => { if (/^https?:/i.test(request.url())) requests.push(request.url()); });
  context.on("page", page => page.on("pageerror", error => errors.push(error.message)));
  await context.addInitScript(input => {
    Object.defineProperty(window, "PATTERNS_DATA", {configurable: true, get: () => input, set: () => {}});
  }, fixture);
  const page = await context.newPage();
  try {
    await page.goto(pathToFileURL(reportPath).href);
    await page.locator("#stageFilter").selectOption("平销");
    const overview = await page.locator("#ruleFindings").innerText();
    assert.match(overview, /日历节奏/);
    assert.match(overview, /季末月 \/ 前后月[\s\S]*175%[\s\S]*仅解释历史/);
    assert.match(await page.locator("#discovery").innerText(), /季末月日均比前后月高 75%/);
    assert.equal(await page.locator("#discovery .plot-x").first().innerText(), "25Q1");

    await openPattern(page, "calendar", "months");
    const finding = page.locator("#patternFinding");
    assert.equal(await finding.isVisible(), true);
    assert.match(await finding.innerText(), /本专题结论[\s\S]*季末月日均比前后月高 75%/);
    assert.deepEqual((await rows(cardByTitle(page, "月内三段：上旬、中旬、下旬").locator("table"))).map(r => r.slice(0, 2)),
      [["上旬", "85%"], ["中旬", "100%"], ["下旬", "115%"]]);
    const quarterRows = await rows(cardByTitle(page, "季末月：比前后月高还是低？").locator("table"));
    assert.deepEqual(quarterRows.find(r => r[0] === "3月（Q1）").slice(1, 2), ["175%"]);
    assert.ok(await cardByTitle(page, "相邻月：本月是上月的多少？").count());
    assert.ok(await page.locator("#patternPanels .bar-axis-note").count(), "ratio bars should explain their 100% reference");

    await openPattern(page, "lifecycle", "similar");
    assert.equal(await finding.isVisible(), false, "a topic without preset conclusions should not keep a stale banner");

    await openPattern(page, "lifecycle", "launch");
    assert.equal(await page.locator("#stageFilter").inputValue(), "首销及平销");
    assert.match(await finding.innerText(), /首销末周总量比前一周高 75%/);
    const opening = await rows(cardByTitle(page, "首销首周节奏：首日之后怎样回落？").locator("table"));
    assert.deepEqual(opening.map(r => r.slice(0, 2)), [["D1", "100%"], ["D2", "40%"], ["D3", "20%"], ["D4", "20%"], ["D5", "20%"], ["D6", "20%"], ["D7", "20%"]]);
    const close = cardByTitle(page, "首销收官：最后两周与结束之后");
    const closeText = await close.innerText();
    assert.match(closeText, /末周日均约为倒数第2周的 175%/);
    assert.match(closeText, /共 2 批）：同来源 1 批，首周日均约为首销末周的 66\.7%；跨来源 1 批，首周日均约为首销末周的 100%。/);
    assert.match(closeText, /不与同来源合并/);
    assert.deepEqual((await rows(close.locator("table"))).map(r => [r[0], r[2]]), [["夹具车型A", "有效 · 跨来源"], ["夹具车型B", "有效 · 同来源"]]);
    assert.equal(await page.locator("#patternPanels .pattern-card").last().locator("h3").textContent(), "逐车型相邻期间证据");

    await page.locator("#nav-evidence").click();
    await page.locator('[data-evidence="library"]').click();
    const tables = await page.locator("#libraryTable option").evaluateAll(options => options.map(o => o.value));
    for (const key of ["monthSegments", "quarterEnd", "launchHandoffs"]) assert.ok(tables.includes(key), key + " evidence table");
    await page.locator("#libraryTable").selectOption("launchHandoffs");
    assert.match(await page.locator("#evidenceTableWrap").innerText(), /跨来源/);

    await page.setViewportSize({width: 390, height: 844});
    await openPattern(page, "calendar", "months");
    await page.waitForTimeout(200);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "months topic overflows on mobile");
    assert.deepEqual(errors, []);
    assert.deepEqual(requests, []);
    console.log(JSON.stringify({passed: true, checks: 6}));
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
