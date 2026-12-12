function validationRows(){
  return (result.rule_validation||[]).filter(r=>modelInScope(r)&&stageMatches(r)&&
    (r.metric===state.metric||r.metric==="累计小订转化率"||r.metric==="首销期累计退订率")&&
    r.start>=state.start&&r.end<=state.end);
}
function validationCandidates(){
  const findings=new Map(scopedFindings().map(row=>[row.title,row]));
  const samples=validationRows();
  const definitions=[
    ["周末日均是工作日的多少？","week","缺同源完整普通周"],
    ["月末7天日均是前段的多少？","months","缺完整月或前段日均非正"],
    ["本月日均是上月的多少？","cycles","缺连续完整月或上月日均非正"]
  ];
  if(state.stage==="小订阶段")definitions.push(["小订首日完成了全期的多少？","structure","缺完整小订期或有效总量"]);
  if(state.stage==="首销")definitions.push(
    ["首销第2周是首周的多少？","launch","缺连续14天或首周量非正"],
    ["首销D7累计小订转化率","structure","缺同批小订分母或转化曲线"],
    ["首销D7累计退订率","structure","缺明确累计退订口径或同批分母"]);
  return definitions.map(([title,pattern,reason])=>{
    const pool=samples.filter(r=>r.rule===title);
    const rolling=pool.filter(r=>r.method==="时间滚动");
    const held=pool.filter(r=>r.method==="整车留出");
    const stats=summarizeValidation(rolling), other=summarizeValidation(held);
    const example=rolling.find(r=>r.status==="有效")||rolling[0];
    const ratio=example?.unit==="比例"||/率$|小订首日/.test(title);
    const verdict=stats.gain===null ? (stats.n?"实绩合计为零":example?.status||reason)
      :stats.gain<=0?"未降低误差":stats.recentGain===null||stats.recentGain<=0?"近期未改善"
      :stats.models>=2&&stats.periods>=3&&stats.winRate>.5&&other.gain>0?"多期与整车留出均改善":"局部改善";
    return {title,pattern,stats,other,example,verdict,ratio,finding:findings.get(title)};
  }).sort((a,b)=>(b.stats.gain??-Infinity)-(a.stats.gain??-Infinity));
}
function pointsText(value) {
  return num(value)===null?"—":(value>0?"+":"")+(value*100).toFixed(2)+" 个百分点";
}
function errorText(value,ratio){
  return num(value)===null?"—":ratio?(value*100).toFixed(2)+" 个百分点":fmtPct(value);
}
function ruleVerdict(r){
  return r.stats.gain===null?"仅描述 · "+r.verdict:r.verdict;
}
function validationLink(cell, title, action){
  cell.replaceChildren();
  const link=el("button","text-button",title,cell);link.type="button";
  link.addEventListener("click",action);
}
function renderRuleFindings(){
  const c=$("ruleFindings");clear(c);
  const candidates=validationCandidates();
  $("ruleScopeNote").textContent="可验证 "+candidates.filter(x=>x.stats.gain!==null).length+" / "+candidates.length+
    " 条 · 事后滚动重算 · 按误差降低幅度排序";
  const table=studyTable(c,["候选规律","样本外增益","验证样本","判断","历史典型比例","历史波动 P25—P75","历史覆盖"],
    candidates.map(r=>{
      const sample=r.finding?.stats;
      return [r.title,pointsText(r.stats.gain),r.stats.n+" 条 / "+r.stats.periods+" 期",ruleVerdict(r),
        fmtPct(sample?.typical),sample?fmtPct(sample.p25)+" 至 "+fmtPct(sample.p75):"—",
        sample?sample.models+" 车型 / "+sample.samples+" 条":"—"];
    }));
  table.querySelectorAll("tbody tr").forEach((tr,i)=>{
    const r=candidates[i];
    validationLink(tr.cells[0],r.title,()=>{
      if(r.pattern==="structure"&&state.metric==="交车锁单")openValidationEvidence(r.title);
      else activatePattern(r.pattern);
    });
    validationLink(tr.cells[1],r.stats.gain===null?"查看限制":pointsText(r.stats.gain),()=>{
      updatePage("forecast");
      const node=$("ruleValidation").querySelectorAll("tbody tr")[i];
      node?.scrollIntoView({block:"center"});node?.querySelector("button")?.focus({preventScroll:true});
    });
  });
  if(meta.sample)el("p","note-line","样例数据",c);
}
function validationReference(row){
  return [row.rule,row.model,row.start,row.method,row.cycle,row.source].join(" · ");
}
function openValidationEvidence(title){
  openLibrary("ruleValidation");
  state.search=title;$("evidenceSearch").value=title;
  renderEvidence();saveRoute(false);
}
function renderRuleValidation(){
  const root=$("ruleValidation");clear(root);
  const candidates=validationCandidates();
  el("h2","","候选规律 · 样本外验证",root);
  el("p","card-subtitle","事后滚动重算 · 数量用 WAPE，比例用平均绝对误差 · 正增益代表误差下降 · 偏差为预测减实绩",root);
  const table=studyTable(root,["规律 / 证据","增益","基准 → 规律误差","判断","车型 / 独立期 / 样本","改善比例","近3期增益","整车留出增益 / 样本","基准 → 规律偏差","最大反例 · 增加的绝对误差","单条规律估计"],
    candidates.map(r=>{
      const s=r.stats,w=s.worst;
      const loss=w?Math.abs(w.prediction-w.actual)-Math.abs(w.baseline-w.actual):null;
      const error=x=>errorText(x,r.ratio);
      return [r.title,pointsText(s.gain),error(s.baselineError)+" → "+error(s.error),ruleVerdict(r),
        [s.models,s.periods,s.n].join(" / "),fmtPct(s.winRate),pointsText(s.recentGain),
        pointsText(r.other.gain)+" / "+r.other.n,error(s.baselineBias)+" → "+error(s.bias),
        w?w.model+" · "+w.start+" · "+(r.ratio?pointsText(loss):fmtNum(loss)+" 台"):s.gain!==null?"无反例":"—",r.example?.basis||"—"];
    }));
  table.querySelectorAll("tbody tr").forEach((tr,i)=>{
    const r=candidates[i];
    if(r.example)validationLink(tr.cells[0],r.title,()=>openValidationEvidence(r.title));
    const failure=r.stats.worst;
    if(failure)validationLink(tr.cells[9],tr.cells[9].textContent,()=>openValidationEvidence(validationReference(failure)));
  });
  el("p","note-line","筛选范围作用于验证样本。训练取同阶段、同口径、可比来源的既往完整周期，至少2期，车型内取中位再按车型等权。D7转化与退订为独立比例专题。",root);
}
