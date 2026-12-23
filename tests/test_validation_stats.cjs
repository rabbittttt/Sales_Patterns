const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const context = {};
vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,"../templates/validation_stats.js"),"utf8"),context);
const {summarizeValidation,classifyRuleEvidence} = context;
const row = (actual,baseline,prediction,period) => ({
  actual, baseline, prediction, period, model:"甲", status:"有效", unit:"台"
});
const good = [row(100,90,95,"2024-01"),row(200,180,190,"2024-02")];
const summary = summarizeValidation(good);
assert.equal(summary.baselineError,0.1);
assert.equal(summary.error,0.05);
assert.equal(summary.gain,0.05);
assert.equal(summary.bias,-0.05);
assert.equal(summary.winRate,1);
assert.equal(summary.worst,null);
const bad = row(50,100,180,"2024-03");
const reversed = summarizeValidation([...good,bad,{...bad,model:"乙",prediction:160}]);
assert.equal(reversed.worst,bad);
assert.equal(reversed.periods,3);
assert.equal(reversed.models,2);
assert.ok(reversed.recentGain < 0 && reversed.gain < 0);
const noBase = summarizeValidation([row(0,5,0,"2024-03")]);
for (const field of ["error","baselineError","bias","baselineBias","gain","recentGain","winRate"]) {
  assert.equal(noBase[field],null);
}
const rates = summarizeValidation([
  {...row(.25,.10,.20,"2024-04"),unit:"比例",denominator:500},
  {...row(.40,.10,.35,"2024-05"),unit:"比例",denominator:10},
  {...row(0,1,0,"2024-06"),unit:"比例",denominator:0}
]);
assert.equal(rates.n,2);
assert.ok(Math.abs(rates.error-.05)<1e-12);
assert.ok(Math.abs(rates.gain-.175)<1e-12);

// A two-period history has an overall result, but no three-period check.
assert.equal(summary.recentGain,null);
assert.equal(summary.recentPeriods,2);
assert.equal(classifyRuleEvidence(summary,summary).key,"mixed");
assert.equal(classifyRuleEvidence(reversed,summary).key,"failed");
const tie = summarizeValidation([row(100,95,105,"2024-01")]);
assert.match(classifyRuleEvidence(tie,summary).reason,/持平/);
assert.match(classifyRuleEvidence(noBase,summary,{unit:"台"}).reason,/实绩合计为零/);
const empty = summarizeValidation([]);
assert.equal(classifyRuleEvidence(empty,empty).key,"empty");
assert.equal(classifyRuleEvidence(empty,empty,{hasHistory:true}).key,"descriptive");
const noDenominator = summarizeValidation([0,null,Infinity,-5].map(denominator =>
  ({...row(.5,.25,.40,"2024-06"),unit:"比例",denominator})));
assert.equal(noDenominator.n,0);
assert.match(classifyRuleEvidence(noDenominator,empty,{hasRows:true,unit:"比例"}).reason,/比例分母/);
assert.equal(classifyRuleEvidence(empty,empty,{hasRows:true,reason:"缺日"}).reason,"缺日");

// Count independent periods rather than rows; keep all models in the latest period.
const multi = [...good, row(100,80,90,"2024-03"),
  {...row(100,70,95,"2024-04"),model:"乙"},
  {...row(100,60,85,"2024-04"),model:"丙"}];
const evidence = summarizeValidation([...multi].reverse());
assert.equal(evidence.recentPeriods,3);
assert.equal(evidence.recentGain,(10+10+25+25)/500);
const supported = classifyRuleEvidence(evidence,evidence);
assert.equal(supported.key,"supported");
assert.equal(supported.rank,0);
for (const held of [{...evidence,models:1},{...evidence,periods:2},{...evidence,gain:-.01},empty]) {
  assert.equal(classifyRuleEvidence(evidence,held).key,"mixed");
}
assert.equal(classifyRuleEvidence({...evidence,winRate:.5},evidence).key,"mixed");
assert.equal(classifyRuleEvidence({...evidence,models:1},evidence).key,"mixed");
const incomplete = summarizeValidation([...multi,{...bad,period:"2024-05",status:"截止日不完整"}]);
assert.equal(incomplete.recentGain,null);
assert.match(classifyRuleEvidence(incomplete,evidence).reason,/近3期缺/);
const declines = summarizeValidation([...multi,...["05","06","07"].map(mm => row(100,90,80,"2024-"+mm))]);
assert.ok(declines.gain>0 && declines.winRate>.5);
assert.equal(declines.recentGain,-.1);
assert.equal(classifyRuleEvidence(declines,evidence).key,"mixed");
assert.match(classifyRuleEvidence(declines,evidence).reason,/近3期误差高于/);
const zeros = summarizeValidation([...multi,...["05","06","07"].map(mm => row(0,5,0,"2024-"+mm))]);
assert.equal(zeros.recentGain,null);
assert.match(classifyRuleEvidence(zeros,evidence).reason,/近3期实绩合计为零/);

const {scenarioInput,scenarioValue}=context;
const sample={method:"时间滚动",status:"有效",train_end:"2025-01-05",start:"2025-01-06",end:"2025-01-12",
  baseline:700,factor:.75,prediction:525};
for(const [id,change,expected] of [
  ["week",{end:"2025-01-07",baseline:200},150],["monthEnd",{},525],
  ["month",{end:"2025-02-02",baseline:2800},2100],
  ["firstWeek",{end:"2025-01-10",baseline:500},375],
  ["launch",{},525],["launchEnd",{},525],["handoff",{},525],
  ["presale",{baseline:.1,denominator:250,opening:100,factor:.25},400],
  ["conversion",{baseline:.2,factor:.1,denominator:250},.3],
  ["cancellation",{baseline:.9,factor:.2,denominator:250},1]
]){
  const input=scenarioInput(id,{...sample,...change});
  assert.ok(input,id);
  assert.ok(Math.abs(scenarioValue(input.kind,input.base,input.factor,input.days)-expected)<1e-10,id);
}
for(const id of ["handoffCross","holiday","quarterEnd","day","year"])assert.equal(scenarioInput(id,sample),null);
for(const patch of [{train_end:sample.start},{method:"整车留出"},{status:"缺日"},{factor:null},{baseline:0}]){
  assert.equal(scenarioInput("launch",{...sample,...patch}),null);
}
assert.equal(scenarioInput("presale",{...sample,denominator:10,opening:2,factor:0}),null);
assert.equal(scenarioInput("conversion",{...sample,denominator:0,baseline:.1}),null);
assert.equal(scenarioValue("share",100,0),null);
assert.equal(scenarioValue("rate",1.2,.1),null);
assert.equal(scenarioValue("daily",0,1,7),0);
