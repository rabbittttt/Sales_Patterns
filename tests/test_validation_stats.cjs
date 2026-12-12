const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const context = {};
vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,"../templates/validation_stats.js"),"utf8"),context);
const {summarizeValidation} = context;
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
