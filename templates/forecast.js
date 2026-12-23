function preferredForecastGrain(){
  if(state.metric==="小订数量")return "日";
  const available=new Set(backtests.filter(r=>inScope(r,state.metric)&&r.target_start>=state.start&&r.target_end<=state.end&&
    [r.actual,r.baseline,r.predicted].every(Number.isFinite)).map(r=>r.grain));
  return ["月","周","日"].find(g=>available.has(g))||"日";
}
function forecastEligibleModels(){
  const base=matchingRows(rows,state.metric,true).map(r=>String(r.model));
  return unique(base).sort((a,b)=>a.localeCompare(b,"zh-CN"));
}
function profileId(p){return [p.model,p.metric,p.stage,p.cycle,p.source,p.grain,p.cutoff||p.as_of,p.target_start,p.target_end].join("|");}
function profileDisplayCutoff(p){return dateOnly(p.metric==="小订数量"?(p.last_observation||p.cutoff||p.as_of):(p.cutoff||p.as_of||p.last_observation));}
function fillForecastControls(){
  const candidates=forecastEligibleModels();
  if(!candidates.includes(state.forecastModel))state.forecastModel=candidates.includes(state.model)?state.model:(candidates[0]||"");
  setOptions($("forecastModel"),candidates.map(x=>({value:x,label:x})),state.forecastModel);
  const list=profiles.filter(p=>String(p.model)===state.forecastModel&&p.metric===state.metric&&p.stage===state.stage&&p.grain===state.forecastGrain);
  const opts=list.map(p=>{
    const cutoff=(p.metric==="小订数量"?"小订观测至 ":"截至 ")+(profileDisplayCutoff(p)||"未知");
    const dates=p.target_start&&p.target_end?" · "+dateOnly(p.target_start)+" 至 "+dateOnly(p.target_end):"";
    const batch=(p.cycle||"未分批")+" · "+cutoff;
    const source=p.source||"未标来源";
    return {value:profileId(p),label:batch+(list.length>1?" · "+source:""),full:batch+dates+" · "+source};
  });
  state.profileKey=opts.some(x=>x.value===state.profileKey)?state.profileKey:(opts[0]?opts[0].value:"");
  setOptions($("forecastProfile"),opts,state.profileKey);
  const selected=opts.find(o=>o.value===state.profileKey);
  $("forecastProfile").title=selected?selected.full:"暂无匹配画像";
  $("forecastSelection").textContent=selected?state.forecastModel+" · "+metricName(state.metric)+" · "+state.stage+" · "+selected.full:"当前选择没有匹配的预测序列。";
  return list.find(p=>profileId(p)===state.profileKey)||null;
}
function profileStatus(status){
  return ({ok:"可用",insufficient_history:"历史训练样本不足",insufficient_backtest:"回测样本不足",no_complete_target_period:"目标周期尚未完整"}[status]||status||"未提供状态");
}
function scoreBacktests(profile) {
  if (!profile) return {windowRows:[], scored:[], samples:0, wape:null, baselineWape:null, bias:null, improvement:null, denominator:0, note:""};
  const sameSeries = backtests.filter(r =>
    String(r.model)===String(profile.model) && r.metric===profile.metric &&
    r.stage===profile.stage && r.grain===profile.grain &&
    r.cycle===profile.cycle && r.source===profile.source
  );
  const completeTarget = r => {
    const start=dateOnly(r.target_start), end=dateOnly(r.target_end);
    if (!start || !end || start>end) return false;
    if (profile.grain==="日") return start===end;
    if (profile.grain==="周") return isoWeekStart(start)===start && isoAdd(start,6)===end;
    if (profile.grain==="月") {
      const y=Number(start.slice(0,4)),m=Number(start.slice(5,7));
      return start===String(y)+"-"+String(m).padStart(2,"0")+"-01" &&
        end===String(y)+"-"+String(m).padStart(2,"0")+"-"+String(monthDays(y,m)).padStart(2,"0");
    }
    return true;
  };
  const windowRows=sameSeries.filter(r => {
    const start=dateOnly(r.target_start), end=dateOnly(r.target_end);
    return completeTarget(r) && start>=state.start && end<=state.end;
  });
  const scored=windowRows.filter(r =>
    r.status==="ok" && num(r.actual)!==null && num(r.predicted)!==null && num(r.baseline)!==null
  );
  const denominator=scored.reduce((sum,r)=>sum+Math.abs(r.actual),0);
  const modelError=scored.reduce((sum,r)=>sum+Math.abs(r.predicted-r.actual),0);
  const baselineError=scored.reduce((sum,r)=>sum+Math.abs(r.baseline-r.actual),0);
  const signedError=scored.reduce((sum,r)=>sum+(r.predicted-r.actual),0);
  const wape=denominator>0?modelError/denominator:null;
  const baselineWape=denominator>0?baselineError/denominator:null;
  const bias=denominator>0?signedError/denominator:null;
  const improvement=baselineWape>0?(baselineWape-wape)/baselineWape:null;
  let note="";
  if (!windowRows.length) note="所选日期范围内没有完整落窗的同序列回测目标期。";
  else if (!scored.length) note="完整目标期中没有同时满足 status=ok 且实际、规则预测、基准均为有限数值的评分样本。";
  else if (denominator===0) note="评分样本的实际绝对值之和为0，WAPE、偏差及相对改善率不可计算。";
  else if (baselineWape===0) note="所选窗口基准WAPE为0，相对改善率不可定义。";
  return {windowRows,scored,samples:scored.length,wape,baselineWape,bias,improvement,denominator,note};
}
function renderBacktest(profile, evaluation) {
  const chart=$("backtestChart"),table=$("backtestTableWrap");
  chart.tabIndex=0;chart.setAttribute("role","region");chart.setAttribute("aria-label","历史回测图，可横向滚动查看完整图表");
  if(!profile){
    chartEmpty(chart,"没有与当前选择完全匹配的预测画像。");
    makeTable(table,["目标期","实际","规则预测","基准预测","状态"],[],"当前没有可展示的同口径回测样本。");
    return;
  }
  const scored=evaluation.scored;
  const displayRows=scored.slice(-24);
  if(!scored.length){
    chartEmpty(chart,"当前日期范围内没有可评分的完整回测窗口。");
  }else{
    clear(chart);
    const legend=el("div","backtest-legend","",chart);
    [["实际","var(--teal)"],["规则预测","var(--blue2)"],["基准预测","var(--amber)"]].forEach(x=>{
      const z=el("span","",null,legend),i=el("i","", "",z);i.style.background=x[1];el("span","",x[0],z);
    });
    const w=780,h=190,L=48,R=12,T=12,B=30,pw=w-L-R,ph=h-T-B;
    const vals=scored.flatMap(r=>[num(r.actual),num(r.predicted),num(r.baseline)]).filter(v=>v!==null);
    const max=Math.max(1,...vals),min=Math.min(0,...vals),svg=sEl("svg",{viewBox:"0 0 "+w+" "+h,class:"backtest-svg",role:"img","aria-label":"所选日期窗口内历史回测实际与预测"});
    for(let i=0;i<4;i++){const yy=T+ph*i/3;svg.appendChild(sEl("line",{x1:L,y1:yy,x2:w-R,y2:yy,class:"chart-gridline"}));}
    const x=i=>scored.length===1?L+pw/2:L+i*pw/(scored.length-1),y=v=>T+(max-v)/(max-min||1)*ph;
    [["actual","backtest-actual"],["predicted","backtest-pred"],["baseline","backtest-base"]].forEach(([key,cl])=>{
      const points=scored.map((r,i)=>[x(i),y(r[key])]);
      if(points.length)svg.appendChild(sEl("path",{d:points.map((p,i)=>(i?"L":"M")+p[0]+","+p[1]).join(" "),class:cl}));
    });
    scored.forEach((r,i)=>{
      if(i===0||i===scored.length-1||scored.length<=10){
        const d=dateOnly(r.target_start),label=profile.grain==="月"?d.slice(0,7):d;
        svg.appendChild(sEl("text",{x:x(i),y:h-8,"text-anchor":"middle",class:"chart-label"},label));
      }
    });
    chart.appendChild(svg);
  }
  makeTable(table,["目标期","起点","实际","规则预测","基准预测","训练样本","状态"],
    displayRows.slice().reverse().map(r=>[
      dateOnly(r.target_start)+"～"+dateOnly(r.target_end),dateOnly(r.origin),
      fmtNum(r.actual),fmtNum(r.predicted),fmtNum(r.baseline),fmtInt(r.train_samples),profileStatus(r.status)
    ]),
    "当前没有同车型、同口径、同阶段、同批次/来源和同周期的有效回测记录。");
  const shown=Math.min(24,scored.length);
  const info=el("div","table-meta","评分窗口 "+fmtInt(evaluation.windowRows.length)+" 条；有效评分样本 "+fmtInt(evaluation.samples)+" 条；图表与表格使用同一有效样本集，表格展示最新 "+fmtInt(shown)+" 条。",table);
  table.insertBefore(info,table.firstChild);
}
function renderForecast() {
  // Park the shared form before replacing score rows. Resize must not lose edits.
  parkTrial();
  renderRuleValidation();
  const profile=fillForecastControls();
  const evaluation=profile?scoreBacktests(profile):null;
  $("profileScope").textContent="局部回测 · "+(state.model==="__ALL__"?"当前范围内单选车型":state.model)+" · 按"+state.forecastGrain+" · 日期限定验证目标";
  $("forecastModel").disabled=state.model!=="__ALL__"||!state.forecastModel;
  syncTrialScope(profile);
  if(linkedTrial?.rule){
    const host=$("validation-"+linkedTrial.rule)?.closest("details[open]")?.querySelector(".score-detail");
    if(host)host.appendChild($("trialCard"));
    else resetTrial();
  }
  const kpis=$("forecastKpis");clear(kpis);
  const empty=$("forecastEmpty");empty.hidden=true;
  if(profile){
    const cutoff=profileDisplayCutoff(profile),smallHistory=state.metric==="小订数量"&&!profile.target_start;
    const latestOutside=Boolean(cutoff&&((state.end&&cutoff>state.end)||(state.start&&cutoff<state.start)));
    const target=smallHistory?"小订期历史回测":latestOutside?"超出当前历史范围":profile.target_start&&profile.target_end?dateOnly(profile.target_start)+"～"+dateOnly(profile.target_end):"暂无完整目标期";
    [
      ["目标周期",target],
      ["基准",smallHistory||latestOutside?"—":fmtNum(profile.baseline)],
      ["规则估计",smallHistory||latestOutside||profile.status==="no_complete_target_period"?"—":fmtNum(profile.estimate)],
      ["所选窗 WAPE / 基准",fmtPct(evaluation.wape)+" / "+fmtPct(evaluation.baselineWape)]
    ].forEach(x=>{const c=el("div","forecast-kpi",null,kpis);el("span","",x[0],c);el("strong","",x[1],c);});
    const note=$("forecastProfileNote");
    if(smallHistory){
      note.textContent="小订期历史回测 · 本序列小订观测至 "+(cutoff||"未知日期")+"。未来目标期须完整落在已确认的小订期内；当前没有可用目标期，基准和估计留空。"+(profile.tail_note?" "+profile.tail_note:"")+" 日期筛选仅控制历史回测展示与评分。"+(evaluation.note?" "+evaluation.note:"");
      if(state.forecastGrain!=="日"){
        const button=el("button","button button-quiet","查看日回测",note);button.type="button";button.addEventListener("click",()=>{state.forecastGrain="日";state.profileKey="";$("forecastGrain").value="日";renderForecast();saveRoute(false);});
      }
    }else if(latestOutside){
      note.textContent="当前日期范围不含最新预测时点（"+cutoff+"），预测数值留空，以下仅显示所选历史回测。日期筛选控制历史展示和评分窗口；每个回测训练期仍可使用所选开始日期以前、且早于目标期的历史。"+(evaluation.note?" "+evaluation.note:"");
    }else{
      const imp=evaluation.improvement;
      const parts=[profileStatus(profile.status),profile.method,
        "训练 "+fmtInt(profile.train_samples)+" 条","验证 "+fmtInt(evaluation.samples)+" 条"];
      if(num(evaluation.bias)!==null)parts.push("偏差 "+fmtPct(evaluation.bias));
      if(num(imp)!==null)parts.push("WAPE 相对改善 "+fmtPct(imp));
      if(evaluation.note)parts.push(evaluation.note);
      if(profile.tail_note)parts.push(profile.tail_note);
      if(num(profile.p25)!==null&&num(profile.p75)!==null)
        parts.push("历史倍率 P25—P75 为 "+fmtPct(profile.p25)+" 至 "+fmtPct(profile.p75));
      note.textContent=parts.filter(Boolean).join(" · ");
    }
  }else{
    ["目标周期","基准","规则估计","所选窗 WAPE / 基准"].forEach(x=>{const c=el("div","forecast-kpi",null,kpis);el("span","",x,c);el("strong","","—",c);});
    $("forecastProfileNote").textContent=state.forecastModel?"当前车型、口径、阶段与周期没有完全匹配的预测画像；不借用其他车型或阶段。":"该口径与阶段没有可用于回测的车型。";

  }
  renderBacktest(profile,evaluation);
  updateTrial();
}
let linkedTrial=null;
function trialScope(){
  return JSON.stringify([state.metric,state.category,state.model,state.stage,state.start,state.end]);
}
function parkTrial(){
  const aside=document.querySelector(".forecast-aside");
  if(!aside.contains($("trialCard")))aside.appendChild($("trialCard"));
}
function resetTrial(){
  parkTrial();
  linkedTrial=null;
  clear($("trialContext"));
  $("trialContext").hidden=$("trialReset").hidden=true;
  $("trialModes").hidden=false;
  $("trialBase").value="";$("trialFactor").value="1";$("trialDays").value="30";
  $("trialDays").readOnly=false;
  document.querySelector('input[name="trialMode"][value="daily"]').checked=true;
  $("trialFoot").textContent="单一倍率情景值 · 不叠加历史系数";
  updateTrial();
}
$("trialReset").addEventListener("click",()=>{resetTrial();showTrial();});
function showTrial(){
  updateTrial();
  $("trialCard").scrollIntoView({block:"center",behavior:"instant"});
  $("trialBase").focus({preventScroll:true});
  showUpdate($("trialResult"));
}
function syncTrialScope(profile){
  if(linkedTrial&&(linkedTrial.scope!==trialScope()||
     (linkedTrial.profile&&linkedTrial.profile!==state.profileKey)))resetTrial();
  const cutoff=profile&&profileDisplayCutoff(profile);
  const button=$("tryProfile");
  button.hidden=!(profile&&cutoff>=state.start&&cutoff<=state.end&&profile.target_start&&profile.target_end&&
    profile.status!=="no_complete_target_period"&&Number.isFinite(profile.baseline)&&profile.baseline>=0);
  button.onclick=button.hidden?null:()=>{
    resetTrial();
    linkedTrial={scope:trialScope(),profile:state.profileKey,kind:"period",target:"目标期总量",baseLabel:"单车型基准（辆）"};
    $("trialContext").textContent=profile.model+" · "+profile.target_start+" 至 "+profile.target_end+" · "+profile.source;
    $("trialContext").hidden=$("trialReset").hidden=false;
    $("trialModes").hidden=true;
    $("trialBase").value=profile.baseline;
    showTrial();
  };
}
function renderTrialAction(links,r){
  if(r.id==="handoffCross"){
    el("span","","跨来源 · 不带入试算",links);return;
  }
  if(r.stats.gain===null)return;
  const cases=r.rolling.map(row=>({row,input:scenarioInput(r.id,row)}))
    .filter(c=>c.input).sort((a,b)=>b.row.start.localeCompare(a.row.start)||a.row.model.localeCompare(b.row.model));
  if(!cases.length)return;
  const supported=r.assessment.key==="supported";
  action(links,supported?"带入试算":"复核历史计算",()=>{
    resetTrial();
    links.parentNode.appendChild($("trialCard"));
    state.studyRule=r.id;saveRoute(false);
    const context=$("trialContext");clear(context);
    context.hidden=$("trialReset").hidden=false;$("trialModes").hidden=true;
    el("strong","",r.label+" · "+r.assessment.label,context);
    const picker=el("select","",null,context);
    picker.setAttribute("aria-label","滚动验证样本");
    setOptions(picker,cases.map(({row},i)=>({label:row.model+" · "+row.start+" 至 "+row.end+" · "+row.cycle+" · "+row.source,value:i})),0);
    const info=el("span","",null,context);
    function selectCase(){
      const {row,input}=cases[Number(picker.value)];
      linkedTrial={...input,scope:trialScope(),rule:r.id,review:!supported};
      picker.title=picker.selectedOptions[0].textContent;
      info.textContent=metricName(state.metric)+" · "+row.stage+" · 训练至 "+row.train_end+" · "+row.source+
        (input.kind==="rate"?" · 同批小订 "+fmtNum(row.denominator)+" 辆":"");
      $("trialDays").readOnly=true;
      $("trialDays").value=input.days||1;
      const display=n=>String(Number(n.toPrecision(8)));
      $("trialBase").value=display(input.kind==="rate"?input.base*100:input.base);
      $("trialFactor").value=display(["rate","share"].includes(input.kind)?input.factor*100:input.factor);
      linkedTrial.initialBase=$("trialBase").value;
      linkedTrial.initialFactor=$("trialFactor").value;
      $("trialFoot").textContent=(supported?"历史滚动参数 · 单条情景，未叠加其他规律":"仅复核历史样本 · "+r.assessment.reason)+
        (input.kind==="share"?" · 验证对象为首日份额，全期反推量未经验证":"");
      updateTrial();
    }
    picker.addEventListener("change",selectCase);selectCase();showTrial();
  },"text-button trial-action");
}
function updateTrial(){
  const t=linkedTrial;
  const kind=t?.kind||document.querySelector('input[name="trialMode"]:checked').value;
  const daily=kind==="daily",rate=kind==="rate",share=kind==="share";
  $("trialDaysField").hidden=!daily;
  $("trialBaseLabel").textContent=t?.baseLabel||(daily?"参考日均（辆 / 日）":"上期总量（辆）");
  $("trialFactorLabel").textContent=share?"首日份额（%）":rate?"D1 至 D7 增量（百分点）":daily?"日均倍率":"总量倍率";
  $("trialOperator").textContent=share?"÷":rate?"+":"×";
  const base=$("trialBase"),factor=$("trialFactor"),days=$("trialDays");
  const ids=daily?[base,factor,days]:[base,factor];
  let error="",missing=false;
  for(const input of [base,factor,days]){
    input.removeAttribute("aria-invalid");
    if(input!==days)input.readOnly=!!t?.review;
    if(!ids.includes(input))continue;
    const value=Number(input.value);
    const percentage=rate||(share&&input===factor);
    const invalid=input.validity.badInput||input.value!==""&&(!Number.isFinite(value)||value<0||
      (input===days&&(!Number.isInteger(value)||value<1))||(percentage&&value>100)||(share&&input===factor&&value===0));
    if(invalid){
      input.setAttribute("aria-invalid","true");
      error=error||(input===days?"预测天数必须是正整数。":percentage?share?"首日份额须大于 0 且不超过 100%。":"累计率与增量须在 0 至 100 之间。":input===factor?"倍率必须是有限的非负数。":"基准必须是有限的非负数。");
    }
    missing||=input.value==="";
  }
  const out=$("trialResult"),errorNode=$("trialError");clear(out);
  el("span","",t?.target||"单一倍率试算",out);
  const b=base.value===t?.initialBase?t.base:Number(base.value)/(rate?100:1);
  const f=factor.value===t?.initialFactor?t.factor:Number(factor.value)/(share||rate?100:1);
  const total=scenarioValue(kind,b,f,Number(days.value));
  if(!missing&&!error&&!Number.isFinite(total))error="数值过大，请调小基准、倍率或天数。";
  errorNode.textContent=error;errorNode.hidden=!error;
  out.classList.toggle("is-invalid",Boolean(error));
  if(error||missing){el("strong","","—",out);return;}
  el("strong","",rate?fmtPct(total):fmtNum(total)+" 辆",out);showUpdate(out);
  const formula=rate?fmtPct(b)+" + "+fmtNum(f*100)+" 个百分点（上限 100%）":
    share?fmtNum(b)+" ÷ "+fmtPct(f):fmtNum(b)+" × "+Number(f.toPrecision(6))+(daily?" × "+days.value+" 天":"");
  el("small","",formula,out);
}
