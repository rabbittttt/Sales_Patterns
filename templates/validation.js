// Candidate identity is shared by the overview, the out-of-sample test and evidence.
const topics = {
  week:["周末日均是工作日的多少？","week","周末 / 工作日","缺完整普通周或工作日日均非正"],
  monthEnd:["月末7天日均是前段的多少？","months","月末 7 天 / 月前段","缺完整自然月或前段日均非正"],
  quarterEnd:["季末月日均是前后月的多少？","months","季末月 / 前后月","缺季末月及前后各一个完整月，或前后月为零"],
  holiday:["节中日均是同星期对照的多少？","holiday","节中 / 同星期对照","缺节前7天至节后7天完整观测或同星期对照"],
  month:["本月日均是上月的多少？","cycles","本月 / 上月","缺连续完整月或上月日均非正","月"],
  launch:["首销第2周是首周的多少？","launch","首销次周 / 首周","缺连续 14 天或首周量非正"],
  firstWeek:["第3至7天日均是首日的多少？","launch","第3–7天 / 首日","缺阶段首周连续7天或首日量非正"],
  launchEnd:["首销末周是前一周的多少？","launch","首销末周 / 前一周","首销不足14天或最后两周不完整"],
  handoff:["首销结束后首周是末周的多少？","launch","首销后首周 / 首销末周","同来源批次缺首销末周或平销首周完整日"],
  handoffCross:["首销结束后首周是末周的多少？（跨来源）","launch","跨来源：首销后首周 / 首销末周","跨来源批次缺首销末周或平销首周完整日"],
  presale:["小订首日完成了全期的多少？","structure","小订首日占全期","缺完整小订期或有效总量"],
  conversion:["首销D7累计小订转化率","structure","小转大 · D7 累计率","缺同批小订分母或连续累计曲线"],
  cancellation:["首销D7累计退订率","structure","退订 · D7 累计率","缺同批分母或退订累计口径不明"],
  day:["本日日均是前一日的多少？","cycles","当日 / 前一日","缺连续可比日","日"],
  adjacentWeek:["本周日均是上周的多少？","cycles","本周 / 上周","缺连续完整周","周"],
  year:["本年日均是上年的多少？","cycles","本年 / 上年","缺连续完整年","年"]
};
const ratioTopics=new Set(["presale","conversion","cancellation"]);
const supplementaryTopics=new Set(["conversion","cancellation"]);
const comparisonTopics=new Set(["day","adjacentWeek","year"]);
// Two-sided controls include later observations: they explain history but are never rolled forward.
const explanatoryTopics=new Set(["quarterEnd","holiday"]);
const launchWeekTopics=new Set(["launch","launchEnd","handoff","handoffCross"]);
function ruleId(row){
  return row.rule_id||Object.keys(topics).find(id=>topics[id][0]===row.rule);
}
const topicUse={
  week:"周内拆分：周末日均 ≈ 工作日日均 × 典型值",
  monthEnd:"月内拆分：月末7天日均 ≈ 月前段日均 × 典型值",
  quarterEnd:"季度校正：季末月日均 ≈ 前后月日均 × 典型值，只解释历史",
  holiday:"节假日校正：节中日均 ≈ 同星期对照 × 典型值，只解释历史",
  month:"月度外推：本月日均 ≈ 上月日均 × 典型值",
  launch:"首销外推：次周总量 ≈ 首周总量 × 典型值",
  firstWeek:"首日外推：第3–7天日均 ≈ 首日量 × 典型值",
  launchEnd:"收官外推：首销末周总量 ≈ 前一周总量 × 典型值",
  handoff:"阶段衔接：平销首周总量 ≈ 首销末周总量 × 典型值",
  handoffCross:"首销与平销取自不同源表，口径可能不同；单独参考，不与同来源合并",
  presale:"全期小订量 ≈ 首日量 ÷ 首日份额，验证对象为份额",
  conversion:"同批小订 · D1 累计转化率 + 历史 D1 至 D7 增量",
  cancellation:"同批小订 · D1 累计退订率 + 历史 D1 至 D7 增量",
  day:"相邻日惯性，作简单基准对照",
  adjacentWeek:"相邻周惯性，作简单基准对照",
  year:"相邻年惯性，作简单基准对照"
};
const periodUnits={week:"周",monthEnd:"月",quarterEnd:"个季末",holiday:"次节日",month:"月",launch:"批",firstWeek:"批",launchEnd:"批",handoff:"批",handoffCross:"批",day:"日",adjacentWeek:"周",year:"年"};
function quarterEndRows(metric){
  return resultBase("quarter_end",metric).filter(r=>r.status==="有效"&&num(r.ratio)!==null&&
    dateOnly(r.start)>=state.start&&dateOnly(r.end)<=state.end);
}
function holidayEventStart(year,holiday){
  const event=events.find(e=>Number(e.year)===Number(year)&&String(e.holiday)===String(holiday));
  return event?dateOnly(event.start):"";
}
function holidayEventName(start){
  const event=events.find(e=>dateOnly(e.start)===start);
  return event?String(event.year).slice(2)+" "+event.holiday:start;
}

function validationRows(){
  return (result.rule_validation||[]).filter(r=>modelInScope(r)&&stageMatches(r)&&
    (r.metric===state.metric||(state.metric==="留存大定"&&state.stage==="首销"&&
      ["累计小订转化率","首销期累计退订率"].includes(r.metric)))&&
    r.start>=state.start&&r.end<=state.end);
}

// A vehicle with many observations gets one vote. A week shared by ten
// vehicles still counts as one time period, never as ten repetitions.
function groupedValues(records, key){
  const groups=new Map();
  for(const r of records){
    if(!groups.has(r[key]))groups.set(r[key],[]);
    groups.get(r[key]).push(r);
  }
  return [...groups].map(([label,list])=>({label,n:list.length,
    value:key==="model"?median(list.map(r=>r.value)):summary(list,"value").typical}));
}
function describeComparison(records,ratio){
  const stats=summary(records,"value");
  const models=groupedValues(records,"model").sort((a,b)=>b.value-a.value);
  const periods=groupedValues(records,"start").sort((a,b)=>a.label.localeCompare(b.label));
  if(periods.length<2)stats.p25=stats.p75=null;
  const direction=v=>Math.sign(Math.round((v-1)*1e9));
  const same=items=>items.filter(x=>direction(x.value)===direction(stats.typical)).length;
  const years=unique(periods.map(x=>x.label.slice(0,4))).length;
  return {stats,records,models,periods,years,
    aligned:ratio?null:same(periods),agree:ratio?null:same(models)};
}

function historicalSamples(id,rolling){
  const observations=[];
  function push(row,day,value){
    if(day && day>=state.start && num(value)!==null && value>=0)
      observations.push({model:row.model,start:day,value,category:categoryOf(row.model)});
  }
  if(id==="week"){
    for(const r of weeklyStats(state.metric).valid)push(r,r.week,r.ratio);
  }else if(id==="monthEnd"){
    for(const r of monthEndRows(state.metric))push(r,r.year+"-"+String(r.month).padStart(2,"0")+"-01",r.ratio);
  }else if(id==="quarterEnd"){
    for(const r of quarterEndRows(state.metric))push(r,dateOnly(r.last_start),r.ratio);
  }else if(id==="holiday"){
    for(const r of holidayPhaseRows(state.metric))push(r,holidayEventStart(r.year,r.holiday),r.during);
  }else if(topics[id][4]){
    for(const r of comparisons(topics[id][4],state.metric))push(r,r.start,r.daily_ratio);
  }else{
    for(const r of rolling){
      if(launchWeekTopics.has(id)||id==="firstWeek"){
        // The baseline window starts before the scored target: 7 days for weekly rules, D1 for firstWeek.
        if(r.baseline>0 && num(r.actual)!==null)push(r,isoAdd(r.start,id==="firstWeek"?-2:-7),r.actual/r.baseline);
      }else if(r.denominator>0){
        push(r,id==="presale"?r.start:isoAdd(r.start,-1),r.actual);
      }
    }
  }
  return observations;
}

function validationCandidates(){
  const samples=validationRows();
  const ids=["week","monthEnd"];
  // Quarter windows and holiday controls only exist after launch, in flat sales.
  if(state.stage==="平销")ids.push("quarterEnd","holiday");
  ids.push("month");
  if(state.metric==="小订数量")ids.push("firstWeek","presale");
  if(state.stage==="首销"||state.stage==="首销及平销"){
    const crossSource=(result.launch_handoffs||[]).some(r=>r.metric===state.metric&&modelInScope(r)&&(r.source_relation7||r.source_relation)==="跨来源");
    ids.unshift("launch","firstWeek","launchEnd","handoff",...(crossSource?["handoffCross"]:[]));
    if(state.metric==="留存大定"&&state.stage==="首销")ids.push("conversion","cancellation");
  }
  ids.push(...comparisonTopics);
  return ids.map(id=>{
    const [title,topicPattern,label,unavailable,grain]=topics[id];
    const pattern=id==="firstWeek"&&state.metric==="小订数量"?"structure":topicPattern;
    const pool=samples.filter(r=>ruleId(r)===id);
    const rolling=pool.filter(r=>r.method==="时间滚动");
    const stats=summarizeValidation(rolling);
    const other=summarizeValidation(pool.filter(r=>r.method==="整车留出"));
    const example=rolling.find(r=>r.status==="有效")||rolling[0];
    const ratio=ratioTopics.has(id),explanatory=explanatoryTopics.has(id);
    const records=historicalSamples(id,rolling);
    const finding=records.length?{title,pattern,...describeComparison(records,ratio)}:null;
    const reason=explanatory&&finding?"对照含事后观测，只解释历史":comparisonTopics.has(id)&&finding?"仅比较相邻完整周期":example?.status||unavailable;
    let assessment=classifyRuleEvidence(stats,other,{hasHistory:!!finding,
      hasRows:rolling.length>0,reason,unit:ratio?"比例":"台"});
    if(id==="handoffCross"&&stats.gain!==null)
      assessment={key:"descriptive",label:"跨来源参考",reason:"首销与平销来源不同，增益仅供核对",rank:3};
    return {id,title,pattern,label,grain,rolling,stats,other,example,ratio,finding,assessment,explanatory,
      use:topicUse[id]||"",unit:periodUnits[id]||"期",
      auxiliary:supplementaryTopics.has(id),historical:comparisonTopics.has(id)||explanatory};
  }).sort((a,b)=>Number(a.auxiliary)-Number(b.auxiliary)||a.assessment.rank-b.assessment.rank||
       Number(a.ratio)-Number(b.ratio)||(b.stats.gain??-Infinity)-(a.stats.gain??-Infinity));
}

function ruleVerdict(r){ return r.assessment.label+" · "+r.assessment.reason; }
function pointsText(value) {
  return num(value)===null?"—":(value>0?"+":"")+(value*100).toFixed(2)+" 个百分点";
}
function errorText(value,ratio){
  return num(value)===null?"—":ratio?(value*100).toFixed(2)+" 个百分点":fmtPct(value);
}
function action(parent,text,fn,cls="text-button"){
  const button=el("button",cls,text,parent);button.type="button";
  button.addEventListener("click",fn);return button;
}
function openStudy(r){
  state.focusRule=state.studyRule=r.id;
  if(r.grain){state.grain=r.grain;$("trendGrain").value=r.grain;}
  if(r.id==="launch"){state.launchGrain="周";$("launchGrain").value="周";}
  if(r.auxiliary)state.sourceCurve=r.id==="conversion"?"累计小订转化率":"首销期累计退订率";
  if(r.id==="presale")state.sourceCurve="小订累计完成度";
  activatePattern(r.pattern,true);
}
function openScore(r){
  state.focusRule=state.studyRule=r.id;
  // Joint launch charts contain two stages. These activity rules are scored at launch.
  if(state.stage==="首销及平销")state.stage="首销";
  updatePage("forecast");
  const node=$("validation-"+r.id);
  if(!node)return;
  if(node.closest("details"))node.closest("details").open=true;
  node.scrollIntoView({block:"center"});
  node.focus({preventScroll:true});
}
function ruleState(parent,r){
  const b=el("span","rule-state "+r.assessment.key,r.assessment.label,parent);
  b.title=r.assessment.reason;
}
function scopeText(s) {
  return s.models+" 款车型 · "+s.periods+" 期 · "+s.samples+" 条";
}
function valuePhrase(r){
  const n=r.finding.stats.typical;
  if(r.ratio)return r.label+" "+fmtPct(n);
  const [a,b]=r.label.split(" / ");
  const base=r.id==="day"?"":launchWeekTopics.has(r.id)?"总量":"日均";
  const diff=Math.abs(n-1);
  return a+base+(diff<.0005?"与"+b+"持平":"比"+b+(n>1?"高 ":"低 ")+fmtPct(diff));
}
function historyLabel(r){
  const f=r.finding;
  if(!f)return "无完整对照";
  const n=f.stats.periods,unit=r.unit||"期";
  if(n===1)return r.id==="week"?"单周观察":"单"+unit.replace(/^个|^次/,"")+"观察";
  if(r.ratio)return n+" 个活动起始日";
  const direction=f.stats.typical>1?"较高":f.stats.typical<1?"较低":"持平";
  return f.aligned+" / "+n+" "+unit+direction;
}
function rangeText(r){
  const s=r.finding?.stats;
  return s&&s.periods>1&&num(s.p25)!==null?fmtPct(s.p25)+" – "+fmtPct(s.p75):"—";
}
function agreeText(r){
  const f=r.finding;
  if(!f)return "—";
  if(r.ratio)return f.stats.models+" 款车型";
  return f.agree+" / "+f.stats.models+" 车型同向";
}

// For calendar rhythm the bars use the same complete weeks as the headline.
// Other topics show period medians; periods with no observation are omitted.
function drawFinding(container,r){
  const f=r.finding;
  const weekly=r.id==="week";
  let points;
  if(weekly){
    points=weeklyStats(state.metric).weekday.map(r=>({label:r.label,value:num(r.value)===null?null:r.value/100}));
  }else points=f.periods.slice(-12);
  const caption=weekly?"各日相对工作日日均 · 逐日中位数":r.ratio?"各批次占比中位数":"各期倍率中位数 · 对照期 = 100%";
  const top=el("div","plot-title",null,container);
  el("span","",caption,top);
  el("span","",weekly?"工作日日均 = 100%":(points.length<f.periods.length?"最近 ":"")+points.length+" "+(r.unit||"期"),top);
  const plot=el("div","discovery-plot",null,container);
  const crossesYear=!weekly&&points[0].label.slice(0,4)!==points[points.length-1].label.slice(0,4);
  const ceiling=Math.max(r.ratio ? .05 : 1,...points.map(x=>x.value))*1.18;
  if(!r.ratio){
    const ref=el("span","plot-base",null,plot);ref.style.bottom=(100/ceiling)+"%";
    el("span","","100%",ref);
  }else plot.classList.add("ratio-plot");
  points.forEach((p,i)=>{
    const col=el("div","plot-col",null,plot);
    const bar=el("div","plot-bar",null,col);
    const n=num(p.value);
    if(n===null)bar.classList.add("missing");
    if(weekly?i>=5:n>=1||r.ratio)bar.classList.add("emphasis");
    bar.style.height=(100*(n||0)/ceiling)+"%";
    const label=weekly?p.label:r.id==="year"?p.label.slice(0,4):r.id==="holiday"?holidayEventName(p.label):
      r.id==="quarterEnd"?p.label.slice(2,4)+"Q"+Math.ceil(Number(p.label.slice(5,7))/3):
      r.grain==="月"||r.id==="monthEnd"?p.label.slice(2,7):crossesYear?p.label.slice(2):p.label.slice(5);
    el("span","bar-readout",fmtPct(n),bar);
    el("span","plot-x",label,col);
    col.title=p.label+" · "+fmtPct(n);
    col.setAttribute("aria-label",col.title);
  });
  const meta=el("div","plot-foot",null,container);
  const days=f.periods;
  const last=days[days.length-1].label;
  const when=weekly?days[0].label+" 至 "+isoAdd(last,6):points[0].label+" 至 "+last+" · 按起始日";
  el("span","",when,meta);
  action(meta,"研究明细 →",()=>openStudy(r));
}
function renderBreakdown(container,r){
  clear(container);
  const f=r.finding;
  const head=el("div","break-head",null,container);
  el("h3","","差异对照",head);
  const tabs=el("div","minor-tabs",null,head);
  const list=el("div","break-list",null,container);
  const foot=el("div","break-foot",null,container);
  const group=state.breakdown==="category"?"category":"model";
  [["model","车型"],["category","分类"]].forEach(([key,label])=>{
    const b=action(tabs,label,()=>{
      state.breakdown=key;renderBreakdown(container,r);saveRoute(false);
      container.querySelector('[aria-pressed="true"]').focus({preventScroll:true});
    },"minor-tab");
    b.setAttribute("aria-pressed",String(key===group));
  });
  const all=group==="model"?f.models:groupedValues(f.records,"category").sort((a,b)=>b.value-a.value);
  const side=value=>Math.sign(Math.round((value-1)*1e9));
  const contrary=r.ratio||!side(f.stats.typical)?[]:all.filter(x=>side(x.value)===-side(f.stats.typical));
  const items=contrary.length?[...contrary,...all.filter(x=>!contrary.includes(x))]:all;
  const largest=Math.max(.01,...items.map(x=>x.value),r.ratio?0:1);
  for(const row of items){
    const line=el("div","break-row",null,list);
    const label=el("span","",row.label,line);
    label.title=row.label+" · "+row.n+" 条样本";
    if(contrary.includes(row)){
      line.classList.add("opposite");label.textContent="反向 · "+row.label;
    }
    const track=el("div","break-track",null,line);
    const fill=el("div","break-fill",null,track);
    fill.style.width=row.value/largest*100+"%";
    if(!r.ratio){
      const tick=el("i","",null,track);
      tick.style.left=100/largest+"%";
      if(row.value<1)fill.classList.add("lower");
    }
    el("strong","",fmtPct(row.value),line);
  }
  const detail=r.ratio?"车型等权中位数":r.label+" · 参考线 100%";
  el("span","",detail,foot);
  el("strong","",items.length+(group==="model"?" 款":" 类")+(contrary.length?" · "+contrary.length+" 反向":""),foot);
}
function renderDiscovery(candidates){
  const panel=$("discovery");clear(panel);
  const valid=candidates.filter(r=>r.finding&&!r.auxiliary);
  const selected=valid.find(r=>r.id===state.focusRule)||valid[0];
  if(!selected){
    const count=currentSeries(state.metric).length;
    emptyBox(panel,count?"当前没有完整可比周期":"所选范围没有日观测",
      count?"已观测 "+count+" 条，缺少同车型、同阶段的完整对照。":"所选口径、阶段和日期没有交集。");
    action(panel,"核对逐日观测",()=>openDaily(),"button button-quiet");
    return;
  }
  const r=selected,f=r.finding;
  const main=el("section","finding-main",null,panel);
  const head=el("div","finding-head",null,main);
  const title=el("div","",null,head);
  el("h2","",valuePhrase(r),title);
  const samples=el("div","finding-scope",null,title);
  const coverage=r.ratio?scopeText(f.stats):f.agree+" / "+f.stats.models+" 款车型同向";
  el("span","",coverage,samples);
  el("span","",f.stats.periods===1?historyLabel(r)+"，尚无法判断跨期重复性":historyLabel(r),samples);
  const select=el("select","focus-select",null,head);
  select.setAttribute("aria-label","切换当前发现");
  setOptions(select,valid.map(x=>({label:x.label,value:x.id})),r.id);
  select.addEventListener("change",()=>focusFinding(select.value));
  drawFinding(main,r);
  const aside=el("section","finding-side",null,panel);
  renderBreakdown(aside,r);
}
function focusFinding(id){
  state.focusRule=id;renderRuleFindings();saveRoute(false);
  const node=$("discovery");
  node.scrollIntoView({block:"nearest"});node.querySelector("select")?.focus({preventScroll:true});
}
function renderRuleFindings(){
  const c=$("ruleFindings");clear(c);
  const candidates=validationCandidates();
  renderDiscovery(candidates);
  const main=candidates.filter(r=>!r.historical);
  const scored=main.filter(r=>r.stats.gain!==null);
  const supported=scored.filter(r=>r.assessment.key==="supported");
  $("ruleScopeNote").textContent="可验证 "+scored.length+" / "+main.length+" 条预设规律 · 多期改善 "+supported.length+" 条 · 事后滚动重算";
  const valid=candidates.filter(r=>r.finding||r.stats.n);
  const chosen=$("discovery").querySelector("select")?.value;
  for(const group of researchGroups()){
    const list=group.ids.map(id=>valid.find(r=>r.id===id)).filter(Boolean);
    if(!list.length)continue;
    const head=el("div","group-head",null,c);
    el("h3","group-label",group.label,head);
    if(group.key==="orders")el("span","group-note","独立比例专题 · 同批小订为分母",head);
    const grid=el("div","findings-grid",null,c);
    const labels=el("div","finding-row finding-labels",null,grid);
    for(const label of ["规律","典型值","方向一致","中间50%区间","样本","验证结果",""])el("span","",label,labels);
    for(const row of list){
      const f=row.finding,s=f?.stats;
      const line=el("div","finding-row",null,grid);
      line.dataset.rule=row.id;
      const name=el("div","rule-cell",null,line);
      const title=action(name,row.label,()=>f&&!row.auxiliary?focusFinding(row.id):openStudy(row),"rule-name");
      if(row.use)el("span","rule-use",row.use,name);
      const current=chosen===row.id;
      line.classList.toggle("chosen",current);
      if(f&&!row.auxiliary)title.setAttribute("aria-pressed",String(current));
      el("strong","rule-num",fmtPct(s?.typical),line);
      const agree=el("span","rule-time",null,line);
      el("span","",agreeText(row),agree);
      el("span","",historyLabel(row),agree);
      el("span","rule-range",rangeText(row),line);
      el("span","rule-size",s?s.periods+" "+row.unit.replace(/^个|^次/,"")+" · "+s.models+" 车型":"仅验证样本",line);
      const verdict=el("div","rule-result",null,line);
      if(row.historical)el("span","rule-state descriptive",row.explanatory?"仅解释历史":"历史对照",verdict).title=row.assessment.reason;
      else{
        const score=action(verdict,"",()=>openScore(row),"open-score");
        ruleState(score,row);
        if(row.stats.gain!==null)el("span","",pointsText(row.stats.gain),score);
        score.setAttribute("aria-label",row.label+"，"+ruleVerdict(row)+"，查看验证");
      }
      action(line,"明细 →",()=>openStudy(row),"study-link").setAttribute("aria-label","研究"+row.label);
    }
  }
  showUnavailable(c,candidates.filter(r=>!r.finding&&!r.stats.n));
  const guide=el("details","pending-rules rule-guide",null,c);
  el("summary","","怎么读这张表",guide);
  [
    "典型值：先在每款车型内取中位数，再在车型之间取中位数；车型等权，不是销量加权总量比。",
    "方向一致：与典型值同在 100% 同一侧的车型数和时间段数；数量越接近全部，规律越稳定。",
    "中间50%区间：按时间段（周、月、批次等）的车型中位数计算的 P25 至 P75，描述历史波动，不是预测区间。",
    "验证结果：多期改善表示事后滚动验证、近 3 期和整车留出都比简单基准误差更低；未降低误差表示不如基准；仅作描述、历史对照或仅解释历史表示没有做或不能做样本外验证。"
  ].forEach(text=>el("p","",text,guide));
}
function showUnavailable(node,list){
  if(!list.length)return;
  const details=el("details","pending-rules",null,node);details.open=list.length>0&&!node.querySelector(".finding-row,.score-row");
  el("summary","","暂不可判断 · "+list.length+" 项",details);
  for(const r of list){
    const line=el("div","pending-row",null,details);
    action(line,r.label,()=>openStudy(r));el("span","",r.assessment.reason,line);
    if(r.example)action(line,"核对记录",()=>openRuleEvidence(r));
  }
}

function validationReference(row){
  return [row.rule,row.model,row.start,row.method,row.cycle,row.source].join(" · ");
}
function openRuleEvidence(r,worst=null){
  const table={quarterEnd:"quarterEnd",holiday:"holidays",week:"weekly",monthEnd:"monthly"};
  if(!r.example&&(r.grain||table[r.id])){
    openLibrary(r.grain?"comparisons":table[r.id],"","",r.grain);
    return;
  }
  openLibrary("ruleValidation",r.id,worst?validationReference(worst):"");
}
function renderRuleValidationScope(group,ratio){
  return group.label+" · "+(ratio?"比例绝对误差降幅":"WAPE 降幅");
}
function renderRuleValidation(){
  const root=$("ruleValidation");clear(root);
  const candidates=validationCandidates().filter(r=>!r.historical);
  const count=candidates.filter(r=>r.stats.gain!==null).length;
  const head=el("div","card-heading",null,root);
  el("h2","","候选规律验证",head);
  el("span","summary-count","可验证 "+count+" / "+candidates.length+" 条 · 事后滚动重算",head);
  function scoreGroup(list,label){
    if(!list.length)return;
    if(label)el("h3","group-label",label,root);
    for(const r of list){
      const s=r.stats,w=s.worst,other=r.other;
      const detail=el("details","score-row",null,root);
      const row=el("summary","score-line",null,detail);
      row.id="validation-"+r.id;
      detail.open=state.studyRule===r.id;
      detail.addEventListener("toggle",()=>{
        if(!detail.isConnected||state.page!=="forecast")return;
        if(detail.open)state.studyRule=r.id;
        else{
          if(state.studyRule===r.id)state.studyRule="";
          if(detail.contains($("trialCard")))resetTrial();
        }
        saveRoute(false);
      });
      const name=el("span","score-name",null,row);
      el("strong","",r.label,name);
      ruleState(name,r);
      el("span","score-why",r.assessment.reason,row);
      if(s.gain!==null){
        const part=el("span","score-delta",pointsText(s.gain),row);
        part.classList.add(s.gain>0?"pos":"neg");
        el("span","score-samples",s.n+" 条 · "+s.periods+" 期",row);
      }
      const extra=el("div","score-detail",null,detail);
      const error=x=>errorText(x,r.ratio);
      if(s.gain!==null){
        const facts=el("dl","test-facts",null,extra);
        for(const [key,value] of [
          [r.ratio?"基准 → 规律 · 绝对误差":"基准 → 规律 · WAPE",error(s.baselineError)+" → "+error(s.error)],
          ["基准 → 规律 · 偏差",error(s.baselineBias)+" → "+error(s.bias)],
          ["改善比例",fmtPct(s.winRate)],
          ["近 3 期增益",pointsText(s.recentGain)],
          ["整车留出增益",pointsText(other.gain)],
          ["留出覆盖",other.models+" 车型 · "+other.periods+" 期 · "+other.n+" 条"]
        ]){
          const fact=el("div","",null,facts);el("dt","",key,fact);el("dd","",value,fact);
        }
      }
      if(r.example?.basis)el("p","",r.example.basis+" · "+s.models+" 款验证车型",extra);
      const links=el("div","score-links",null,extra);
      if(r.example)action(links,"验证样本与基准 →",()=>openRuleEvidence(r));
      renderTrialAction(links,r);
      action(links,"查看历史对照",()=>openStudy(r));
      if(w){
        const loss=Math.abs(w.prediction-w.actual)-Math.abs(w.baseline-w.actual);
        action(links,"最大反例 · "+w.model+" · "+w.start+" · 误差增加 "+(r.ratio?pointsText(loss):fmtNum(loss)+" 台"),
          ()=>openRuleEvidence(r,w),"text-button counterexample");
      }else if(s.gain!==null)el("span","","无反例",links);
    }
  }
  for(const group of researchGroups()){
    for(const ratio of [false,true]){
      const list=candidates.filter(r=>group.ids.includes(r.id)&&r.ratio===ratio&&(r.finding||r.stats.n));
      list.sort((a,b)=>(b.stats.gain??-Infinity)-(a.stats.gain??-Infinity));
      scoreGroup(list,renderRuleValidationScope(group,ratio));
    }
  }
  showUnavailable(root,candidates.filter(r=>!r.finding&&!r.stats.n));
  const method=el("details","study-method",null,root);
  el("summary","","样本外增益与判断标准",method);
  el("p","","增益 = 简单基准误差 − 同一批样本的规律误差，偏差为预测减实绩。数量按 WAPE，比例按百分点绝对误差，两类分开比较。",method);
  el("p","","筛选范围限定验证目标，训练限同口径、阶段与可比来源的既往完整样本，至少 2 期。多期改善要求滚动至少 2 款车型、4 期，过半样本改善，整体与最近 3 期均降低误差，整车留出覆盖至少 2 款车型、3 期且增益为正。",method);
}
