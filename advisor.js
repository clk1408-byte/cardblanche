/* CardBlanche Advisor: suggests the next card to open, product switches, and cards to close.
   Data: pmb-offers.json (Anshul's monthly list, read-only), playbook.json (rules, read-only),
   advisor-log.json (decisions), settings.json → advisor (policy and plans), card-events.json (retention offers).
   Policy comes from Christian's answers of Dec 3, 2026 (Project doc claude/cardblanche-moves-spec.md). */
"use strict";
const ADV_DEFAULT={amexBlocked:true,amexCheckedAt:null,itinDone:false,itinSnooze:null,appGapDays:75,maxBonuses:2,holdMonths:12,showUS:false,business:true,
  keepers:['cibc-av-8218','ct-tri-7462','amex-bonvoy-1003'],switchFirst:['cibc','td','rbc'],plans:[]};
const ADV=()=>Object.assign({},ADV_DEFAULT,S().advisor||{});
function setAdv(patch,why){setSetting('advisor',Object.assign({},S().advisor||{},patch),why||'advisor settings')}
const PMB=()=>ST.data['pmb-offers.json']||{};
const PLAYBOOK=()=>(ST.data['playbook.json']||{}).entries||[];
const POT=()=>(ST.data['pot-offers.json']||{}).cards||{};
const ADVLOG=()=>ST.data['advisor-log.json']||[];
const ym=d=>isoD(d).slice(0,7);
const addMo=(d,n)=>{const x=new Date(d);x.setMonth(x.getMonth()+n);return x};
const monthsBetween=(a,b)=>(b.getFullYear()-a.getFullYear())*12+(b.getMonth()-a.getMonth())-(b.getDate()<a.getDate()?1:0);
const fmtMY=d=>d.toLocaleDateString('en-CA',{month:'short',year:'numeric'});

/* ---------- Anshul's list: current month, or stale after the 2nd ---------- */
function pmbState(){const ms=(PMB().months||[]).slice().sort((a,b)=>b.month.localeCompare(a.month));const t=today();const cur=ym(t);
  const latest=ms[0]||null;if(!latest)return{list:null,current:false,msg:'No list from Anshul yet.'};
  if(latest.month===cur)return{list:latest,current:true};
  const prev=ym(addMo(new Date(t.getFullYear(),t.getMonth(),1),-1));
  if(t.getDate()<=2&&latest.month===prev)return{list:latest,current:true,msg:`New list from Anshul is due by the 2nd.`};
  return{list:latest,current:false,msg:`Anshul's list for ${new Date(t.getFullYear(),t.getMonth(),1).toLocaleDateString('en-CA',{month:'long'})} isn't in yet — rebates hidden, offers shown are from ${latest.month}.`}}

/* ---------- history: when did Christian last hold a product? ---------- */
const FAMILY={'bmo-blue-we':c=>/^bmo-airmiles/.test(c.id),'bmo-blue-mc':c=>/^bmo-airmiles/.test(c.id)};
function heldInfo(cat){const name=cat.name;const fam=FAMILY[cat.id];let holding=false,seen=false,last=null;const bump=d=>{if(d&&(!last||d>last))last=d};
  D.cards.forEach(c=>{if(c.catalogId===cat.id||(fam&&fam(c))){seen=true;if(c.status!=='closed')holding=true;else bump(parseD(c.closedDate))}});
  D.events.filter(e=>e.type==='product_switch').forEach(e=>{if(e.fromProduct===name){seen=true;bump(parseD(e.date))}
    if(e.toProduct===name){seen=true;const c=cardById(e.cardId);if(c&&c.status!=='closed'&&c.catalogId===cat.id)holding=true}});
  return{holding,seen,months:holding?0:last?monthsBetween(last,today()):null}}
function lastOpen(filter){let best=null;D.cards.forEach(c=>{if(filter&&!filter(c))return;const d=parseD(c.openedDate);if(d&&(!best||d>best.d))best={d,c}});return best}
function feeDate(c){/* next fee: fee month if set (day = open day, else the 1st); otherwise the open month (estimate) */
  if(!(c.annualFee>0))return null;const o=parseD(c.openedDate);let m=c.feeRenewalMonth,est=false;if(!m){if(!o)return null;m=o.getMonth()+1;est=true}
  const day=o?o.getDate():1;const t=today();const mk=y=>new Date(y,m-1,Math.min(day,new Date(y,m,0).getDate()));let d=mk(t.getFullYear());if(daysBetween(t,d)< -20)d=mk(t.getFullYear()+1);return{d,est}}
function lastFeePosted(c){const f=feeDate(c);if(!f)return null;const p=f.d<=today()?f.d:addMo(f.d,-12);return daysBetween(p,today())<=90&&daysBetween(p,today())>=0?p:null}

/* ---------- eligibility for a new card ---------- */
function advElig(cat){const a=ADV(),why=[],t=today();let s='ok';const no=x=>{s='no';why.push(x)},warn=x=>{if(s!=='no')s='warn';why.push(x)},info=x=>why.push(x);
  const h=heldInfo(cat);const iss=cat.issuer;
  if(iss==='amex'&&a.amexBlocked)no('Amex is blocked for you: their pre-approval check says no.');
  if(h.holding&&iss!=='scotia')no('You already hold this card.');
  if(iss==='neo'&&D.cards.some(c=>c.issuer==='neo'))no('Neo pays one welcome bonus per lifetime, and you’ve had yours.');
  if(iss==='cibc'&&/aventura/.test(cat.id)){const recent=D.cards.some(c=>/aventura/.test(c.catalogId||'')&&((c.openedDate&&monthsBetween(parseD(c.openedDate),t)<12)||(c.closedDate&&monthsBetween(parseD(c.closedDate),t)<12)));if(recent)no('CIBC Aventura: no bonus if you opened, switched or closed an Aventura card in the last 12 months.')}
  if(iss==='td'){if(!h.holding&&h.months!=null&&h.months<12)no('TD: you held this card in the last 12 months.');else if(!h.holding&&h.seen)warn(cat.id==='td-first-class'?'TD First Class: the full bonus again only after 12–18 months away.':'You’ve held this card before — check TD’s terms.')}
  if(iss==='rbc'){const lo=lastOpen(c=>c.issuer==='rbc');if(lo){const ok=addMo(lo.d,6);if(ok>t)no(`RBC: wait 6 months between applications — from ${fmtDate(ok)}.`)}if(h.seen&&!h.holding)warn('RBC pays a bonus once per product (data points are mixed).')}
  if(iss==='bmo'){if(!h.holding&&h.months!=null&&h.months<12)no(`BMO: you closed this card ${h.months} month${h.months===1?'':'s'} ago.`);else if(!h.holding&&h.seen)warn('You’ve held this card before — check BMO’s terms.')}
  if(iss==='scotia'){if(h.holding)warn('You hold this card now — Scotia has still paid you bonuses on duplicates.');else warn('Scotia’s 2-year rule hasn’t stopped you before, but it’s in their terms.')}
  if(iss==='tangerine'||iss==='wealthsimple'||iss==='ctfs'){if(!h.holding&&h.seen)warn('You’ve held this card before.')}
  if(cat.aeroplanType){info('Aeroplan claws back a second bonus on the same card tier within a year.');
    const got=D.cards.some(w=>{const d=cardDef(w);return d.aeroplanType===cat.aeroplanType&&D.events.some(e=>e.cardId===w.id&&e.type==='bonus_spend_met'&&e.date&&monthsBetween(parseD(e.date),t)<12)});if(got)no('Aeroplan: you already earned a bonus on this card tier in the last 12 months.')}
  if(cat.biz)info(a.business?'Business card — apply as a sole proprietor.':'Business card.');
  if(s!=='no'){const lo=lastOpen();if(lo){const ok=new Date(lo.d.getTime()+a.appGapDays*864e5);if(ok>t)warn(`Pace: your last new card was ${fmtDate(lo.d)} — next one from about ${fmtDate(ok)}.`)}
    const nb=activeBonuses().length;if(nb>=a.maxBonuses)warn(`You’re already working on ${nb} welcome bonuses.`)}
  return{s,why,h}}

/* ---------- minimum spend vs monthly spend, offer end date (Prince of Travel) ---------- */
function monthlySpend(){return Object.values(S().spend||{}).reduce((x,y)=>x+(Number(y)||0),0)}
function spendCheck(catId){const p=POT()[catId];if(!p)return null;const cap=monthlySpend();const out=[];let s='ok';const t=today();
  const tiers=(p.tiers||[]).filter(x=>x.spend>1&&x.days>0);const per=x=>x.spend/(x.days/30.44);const k=v=>v>=1000?Math.round(v/1000)+'k':v;
  const line=(x,lab)=>`${lab}: ${moneyR(x.spend)} in ${x.days>=360?'12 months':x.days+' days'} (about ${moneyR(per(x))}/month)`;
  if(tiers.length){const first=tiers[0],last=tiers[tiers.length-1];const need=Math.max(...tiers.map(per));
    out.push(line(first,`First ${k(first.reward)}`)+(last!==first?' · '+line(last,'Full bonus'):''));
    if(cap){const hard=tiers.find(x=>per(x)===need);const hl=hard!==first&&hard!==last?` (the ${moneyR(hard.spend)}-in-${hard.days}-days tier needs about ${moneyR(need)}/month)`:'';if(need>cap*2){s='warn';out.push(`More than double your usual ${moneyR(cap)}/month${hl} — needs big purchases or manufactured spend.`)}else if(need>cap){s='warn';out.push(`Above your usual ${moneyR(cap)}/month${hl} — plan timed purchases or MS.`)}else out.push(`Fits your usual ${moneyR(cap)}/month.`)}}
  else if(p.tiers&&p.tiers.length)out.push('No real minimum spend.');
  if(p.ends){const n=daysBetween(t,parseD(p.ends));if(n<0){s='warn';out.push(`Prince of Travel shows this offer ended ${fmtDateY(p.ends)} — check it’s still live.`)}else if(n<=21){s='warn';out.push(`Offer ends ${fmtDateY(p.ends)} (${dayWord(n)}).`)}}
  if(p.note)out.push(p.note);
  return{s,lines:out,url:p.url}}

/* ---------- benefits: what's new to Christian vs what he already has ---------- */
const BEN=()=>ST.data['benefits.json']||{};
const AIRL={aircanada:'Air Canada',porter:'Porter',westjet:'WestJet',united:'United'};
function haveBenefits(){const B=BEN(),cards=B.cards||{};const h={visits:0,lounge:[],maple:false,bags:{},comp:{},ins:[],credit:[]};
  ((B.have||{}).bags||[]).forEach(a=>h.bags[a]='your Aeroplan 25K status');
  activeCards().forEach(c=>{const b=cards[c.catalogId];if(!b)return;const n=cardDef(c).name;
    if(b.lounge){if(b.lounge.network==='maple-leaf')h.maple=n;if(b.lounge.visits)h.visits+=b.lounge.visits;h.lounge.push(n)}
    if(b.bags&&!h.bags[b.bags])h.bags[b.bags]=n;if(b.companion&&!h.comp[b.companion])h.comp[b.companion]=n;
    if(b.insurance&&b.insurance.medical&&b.insurance.trip)h.ins.push(n);if(b.travelCredit)h.credit.push(n)});return h}
function benefitCheck(cat){const B=BEN(),b=(B.cards||{})[cat.id];if(!b)return null;const V=B.values||{};const h=haveBenefits();const add=[],have=[];
  if(b.unknown)return{add,have,total:0,unknown:true};
  if(b.lounge){const L=b.lounge;if(L.network==='maple-leaf'){if(h.maple)have.push('Maple Leaf Lounge');else add.push(['Maple Leaf Lounge access',V.mapleLeaf||0])}
    const v=L.network==='maple-leaf'?6:L.visits;
    if(v){const useful=Math.max(0,Math.min(v,(V.loungeVisitsUseful||10)-h.visits));if(useful>0)add.push([`${useful} more lounge visit${useful>1?'s':''} a year`,useful*(V.loungeVisit||0)]);if(useful<v)have.push(`lounge visits (${h.visits}/yr)`)}
    else if(L.network!=='maple-leaf')have.push(h.visits?`lounge access (${h.visits} visits/yr)`:'lounge membership')}
  if(b.bags){if(h.bags[b.bags])have.push(`free ${AIRL[b.bags]||b.bags} bag${/status/.test(h.bags[b.bags])?' (25K status)':''}`);else add.push([`free ${AIRL[b.bags]||b.bags} checked bag`,V.bag||0])}
  if(b.companion){const k=String(b.companion).split(' ')[0];if(h.comp[k])have.push(`${AIRL[k]||k} companion pass`);else add.push([`${AIRL[k]||k} companion pass${/\(/.test(b.companion)?' '+b.companion.slice(b.companion.indexOf('(')):''}`,/25k/.test(b.companion)?0:(V.companion||0)])}
  if(b.travelCredit)add.push([`$${b.travelCredit} annual travel credit`,Math.round(b.travelCredit*(V.travelCredit??1))]);
  if(b.nexus)have.push('Nexus');
  if(b.insurance&&b.insurance.medical){if(h.ins.length)have.push('travel insurance');else add.push(['travel insurance',V.insurance||0])}
  
  return{add,have,total:add.reduce((x,[,v])=>x+v,0),note:b.note}}
/* ---------- strategy fit: keep an Aeroplan card going, flexible points, spread applications across banks ---------- */
function fitCheck(cat){const out=[];let adj=0;const t=today();
  if(cat.program==='aeroplan'&&!activeCards().some(c=>cardDef(c).program==='aeroplan')){adj+=.15;out.push(['up','Keeps an Aeroplan card going — you have none right now.'])}
  if(cat.program==='avion'){adj+=.10;out.push(['up','Avion points transfer 1:1 to Avios.'])}
  const lo=lastOpen(c=>c.issuer===cat.issuer);const bank=ISS2[cat.issuer]||cat.issuer;
  if(lo&&monthsBetween(lo.d,t)<12){adj-=.10;out.push(['down',`You opened a ${bank} card in ${fmtMY(lo.d)} — spreading applications helps.`])}
  else if(!lo||monthsBetween(lo.d,t)>=24){adj+=.10;out.push(['up',`No new ${bank} card in 2+ years — spreads your applications.`])}
  return{adj,lines:out}}

/* ---------- moves ---------- */
function openMoves(){const a=ADV(),ps=pmbState();if(!ps.list)return[];
  return ps.list.offers.filter(o=>o.type==='card'&&o.catalogId&&(a.showUS||!o.us)).map(o=>{const cat=CATALOG_BY[o.catalogId];if(!cat)return null;
    const prog=PROGRAMS[cat.program]||{};const cash=!!prog.cash||o.cashBonus!=null;
    const bonus=o.bonusPts?o.bonusPts*cpp(cat.program)/100:(o.cashBonus||0);const fee=o.fyf?0:(cat.fee||0);
    const e=advElig(cat);const sc=spendCheck(o.catalogId);const bc=benefitCheck(cat);const fit=fitCheck(cat);const value=Math.round(bonus-fee+(bc?bc.total:0));return{sc,bc,fit,rank:value*(1+fit.adj),key:'open:'+o.catalogId,kind:'open',cat,o,cash,value,base:Math.round(bonus-fee),bonus,fee,
      rebate:ps.current?o.rebate:null,e,title:cat.name,sub:`${o.bonusPts?(o.bonusPts/1000)+'k '+(prog.name||''):o.cashBonus?moneyR(o.cashBonus)+' cash back':esc(o.offer)}${o.fyf?' · first year free':cat.fee?' · '+moneyR(cat.fee)+' fee':''}`}}).filter(Boolean)
    .filter(m=>m.value>0).sort((x,y)=>((x.e.s==='no')-(y.e.s==='no'))||(x.cash-y.cash)||(y.rank-x.rank))}
function planFor(c){return(ADV().plans||[]).find(p=>p.cardId===c.id)}
function switchMoves(){const a=ADV(),t=today();const out=[];
  activeCards().forEach(c=>{if(c.currency==='USD'||!a.switchFirst.includes(c.issuer)||a.keepers.includes(c.id)||planFor(c))return;const f=feeDate(c);if(!f)return;
    const d=cardDef(c);const days=daysBetween(t,f.d);if(days<0)return;
    const tips={td:'TD lets you switch about every 6 months. You can come back to First Class for the full bonus after 12–18 months away.',cibc:'Ask for a retention offer first. Otherwise switch to a no-fee CIBC card to keep the account. Note the Aventura 12-month rule for later bonuses.',rbc:'Switch down the RBC train (spend $1 on the first statement). Switching within one statement period refunds the fee.'};
    out.push({key:'switch:'+c.id+':'+ym(f.d),kind:'switch',c,value:c.annualFee,title:`Switch ${d.name} ·· ${c.last4}`,
      sub:`${moneyR(c.annualFee)} fee ${f.est?'expected around':'posts'} ${f.est?fmtDate(f.d):fmtMY(f.d)} — switch before then${f.est?' (date estimated from when you opened it)':''}`,
      e:{s:days<=60?'warn':'ok',why:[tips[c.issuer]]},due:days})});
  return out.sort((x,y)=>x.due-y.due)}
function closeMoves(){const a=ADV(),t=today();const out=[];
  activeCards().forEach(c=>{if(c.currency==='USD'||c.issuer==='shakepay')return;const d=cardDef(c);const keep=a.keepers.includes(c.id);const plan=planFor(c);
    const o=parseD(c.openedDate);const holdOk=o?addMo(o,a.holdMonths):null;const held=!holdOk||holdOk<=t;
    const why=[];let s='ok';if(!held){s='warn';why.push(`Hold until ${fmtDate(holdOk)} (12 months open).`)}
    const posted=lastFeePosted(c);
    if(plan&&plan.action==='close'){if(posted)why.push(`The ${moneyR(c.annualFee)} fee posted ${fmtMY(posted)} — ask about a prorated refund when you close.`);if(plan.note)why.unshift(plan.note);
      out.push({key:'close:'+c.id,kind:'close',c,value:posted?c.annualFee:(c.annualFee||0),title:`Close ${d.name} ·· ${c.last4}`,sub:'Your plan'+(plan.after?' — after '+plan.after:''),e:{s,why},plan:true,due:-1});return}
    if(keep||a.switchFirst.includes(c.issuer))return;
    const f=feeDate(c);
    if(f){const days=daysBetween(t,f.d);if(days>120)return;why.unshift('Ask for a retention offer and log it here, then keep, downgrade or close.');
      out.push({key:'close:'+c.id+':'+ym(f.d),kind:'close',c,value:c.annualFee,title:`${d.name} ·· ${c.last4}: fee coming`,sub:`${moneyR(c.annualFee)} fee ${f.est?'expected around '+fmtDate(f.d)+' (estimated from when you opened it)':'posts '+fmtMY(f.d)}`,e:{s:days<=45?'warn':s,why},due:days});return}
    if(c.dormant&&!(c.annualFee>0))out.push({key:'close:'+c.id,kind:'close',c,value:0,tidy:true,title:`${d.name} ·· ${c.last4}`,sub:'Tidy-up: no fee, not used',e:{s,why:why.concat(c.issuer==='scotia'?['Or keep it as a target for a future Scotia product switch.']:['Closing trims your available credit; keeping it adds to account age.'])},due:999})});
  return out.sort((x,y)=>(x.tidy-y.tidy)||(x.due-y.due))}
function logged(key){return ADVLOG().filter(l=>l.key===key).sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0))[0]}
function visible(m){const l=logged(m.key);if(!l)return true;if(l.action==='snoozed')return l.until<todayISO();return false}

/* ---------- reminders (inside Advisor only) ---------- */
function reminders(){const a=ADV(),t=today();const out=[];const ps=pmbState();
  if(!ps.current||ps.msg)out.push({icon:'📬',lvl:ps.current?'':'warn',t:ps.msg||''});
  if(a.amexBlocked&&(!a.amexCheckedAt||daysBetween(parseD(a.amexCheckedAt),t)>=90))out.push({icon:'🔒',lvl:'warn',t:`Re-run Amex’s pre-approval check${a.amexCheckedAt?' (last checked '+fmtDate(a.amexCheckedAt)+')':''}.`,acts:[['advamex','no','Still no'],['advamex','yes','Approved — unblock Amex']]});
  if(!a.itinDone&&!(a.itinSnooze&&a.itinSnooze>todayISO()))out.push({icon:'🇺🇸',t:'Get a US ITIN. A new US account opened with it should link to your existing US credit file.',acts:[['advitin','done','Done'],['advitin','later','Remind me in a month']]});
  const missing=activeCards().filter(c=>c.annualFee>0&&!c.feeRenewalMonth&&!c.openedDate&&c.currency!=='USD');
  if(missing.length)out.push({icon:'✏️',t:`Set the fee month for ${missing.map(c=>cardDef(c).name+' ·· '+c.last4).join(', ')} so the Advisor can time it.`});
  return out}
function paceLine(){const a=ADV();const lo=lastOpen();const nb=activeBonuses().length;const sp=Object.values(S().spend||{}).reduce((x,y)=>x+(Number(y)||0),0);
  let s='';if(lo){const ok=new Date(lo.d.getTime()+a.appGapDays*864e5);s+=`Last new card ${fmtDate(lo.d)} (${esc(cardDef(lo.c).name)}). `+(ok>today()?`Next application from about <b>${fmtDate(ok)}</b>.`:'<b>Ready for a new application.</b>')}
  return s+` Working on ${nb} of ${a.maxBonuses} welcome bonuses${sp?` · about ${moneyR(sp)}/month of spend`:''}.`}

/* ---------- views ---------- */
const DOT={ok:'var(--accent)',warn:'var(--warn)',no:'var(--bad)'};
function moveHTML(m){const reb=m.rebate?`<span class="advchip">PMB +${moneyR(m.rebate)}</span>`:'';
  const val=m.kind==='open'?`<div class="advval">${moneyR(m.value)}</div><div class="tiny muted">value to you</div>`:m.value?`<div class="advval">${moneyR(m.value)}</div><div class="tiny muted">${m.kind==='switch'?'fee avoided':'fee at stake'}</div>`:'';
  const card=m.c?m.c:null;const art=m.cat?miniCard(m.cat,true):card?miniCard(cardDef(card),true):'';
  return `<div class="advmove"><div class="row" style="gap:12px;align-items:flex-start">${art}<div class="grow" style="min-width:0"><div style="font-weight:600">${esc(m.title)}${m.cash?' <span class="tiny muted">· cash back</span>':''}</div><div class="small muted">${m.sub}</div></div><div style="text-align:right">${val}</div></div>
   <div class="advwhy">${m.e.why.map(w=>`<div><i style="background:${DOT[m.e.s]}"></i>${esc(w)}</div>`).join('')||`<div><i style="background:${DOT[m.e.s]}"></i>Looks eligible.</div>`}</div>
   ${m.kind==='open'?openExtras(m):''}
   ${m.sc?`<div class="advwhy">${m.sc.lines.map((w,i)=>`<div><i style="background:${i===0?'var(--muted)':DOT[m.sc.s]}"></i><span>${esc(w)}${i===0&&m.sc.url?` <a href="${esc(m.sc.url)}" target="_blank" rel="noopener" style="color:inherit;text-decoration:underline">PoT ↗</a>`:''}</span></div>`).join('')}</div>`:m.kind==='open'?'<div class="advwhy"><div><i style="background:var(--muted)"></i>Minimum spend not loaded for this card.</div></div>':''}
   <div class="row" style="gap:6px;margin-top:8px;flex-wrap:wrap">${reb}<div class="grow"></div>${m.kind==='close'&&m.c?`<button class="sm" data-act="advret" data-id="${esc(m.c.id)}">Retention offer</button>`:''}<button class="sm" data-act="advlog" data-k="${esc(m.key)}" data-a="snoozed">Not now</button><button class="sm" data-act="advlog" data-k="${esc(m.key)}" data-a="skipped">Skip</button><button class="sm primary" data-act="advlog" data-k="${esc(m.key)}" data-a="done">Done</button></div></div>`}
function openExtras(m){const L=[];const g=(c,t)=>L.push(`<div><i style="background:${c}"></i><span>${t}</span></div>`);
  g('var(--muted)',`Bonus ${moneyR(m.bonus)}${m.fee?` − ${moneyR(m.fee)} first-year fee`:' (first year free)'}${m.bc&&m.bc.total?` + ${moneyR(m.bc.total)} new benefits`:''}`);
  if(m.bc){m.bc.add.filter(([,v])=>v>0).forEach(([l,v])=>g('var(--accent)',`New to you: ${esc(l)} (${moneyR(v)})`));m.bc.add.filter(([,v])=>!v).forEach(([l])=>g('var(--muted)',`Also: ${esc(l)}`));
    if(m.bc.have.length)g('var(--muted)',`Already covered: ${esc(m.bc.have.join(', '))}`);if(m.bc.unknown)g('var(--muted)','Benefits not checked yet.')}
  const yf=m.cat.fee||0;if(yf>=250)g('var(--warn)',`Year 2: ${moneyR(yf)} fee — switch or close before it posts${m.bc&&m.bc.total?` (benefits worth ${moneyR(m.bc.total)} to you)`:''}.`);
  m.fit.lines.forEach(([d,t])=>g(d==='up'?'var(--accent)':'var(--warn)',(d==='up'?'▲ ':'▼ ')+esc(t)));
  return `<div class="advwhy">${L.join('')}</div>`}
let advShowNo=false,advShowAll=false;
function vAdvisor(){const r=reminders();let h='';
  h+=`<div class="card small">${paceLine()}${r.length?'<div class="advrem">'+r.map(x=>`<div class="${x.lvl||''}"><span>${x.icon}</span><div class="grow">${x.t}${x.acts?`<div class="btns" style="margin-top:6px">${x.acts.map(([a,v,l])=>`<button class="sm" data-act="${a}" data-v="${v}">${l}</button>`).join('')}</div>`:''}</div></div>`).join('')+'</div>':''}</div>`;
  const op=openMoves().filter(visible);const ok=op.filter(m=>m.e.s!=='no'),no=op.filter(m=>m.e.s==='no');
  h+=`<h2>Open</h2>`+(ok.length?(advShowAll?ok:ok.slice(0,6)).map(moveHTML).join(''):`<div class="empty">No new card to suggest right now.</div>`);
  if(ok.length>6)h+=`<button class="sm" style="width:100%;margin:4px 0 10px" data-act="advall">${advShowAll?'Show top 6 only':'Show '+(ok.length-6)+' more offers'}</button>`;
  if(no.length)h+=`<button class="sm" style="width:100%;margin:4px 0 10px" data-act="advno">${advShowNo?'Hide':'Show'} ${no.length} offers you can’t get now</button>`+(advShowNo?no.map(moveHTML).join(''):'');
  const sw=switchMoves().filter(visible);h+=`<h2>Switch</h2>`+(sw.length?sw.map(moveHTML).join(''):`<div class="empty">No switches to make.</div>`);
  const cl=closeMoves().filter(visible);h+=`<h2>Close</h2>`+(cl.length?cl.map(moveHTML).join(''):`<div class="empty">Nothing to close.</div>`);
  return h}
function vAdvElig(){const groups={};CATALOG.filter(c=>!c.prepaid).forEach(c=>{const k=ISSUERS[c.issuer]||c.issuer;(groups[k]=groups[k]||[]).push(c)});
  let h=`<div class="small muted" style="margin:0 6px 8px">Checked against your cards, closed cards and product switches, plus the rules you’ve confirmed.</div>`;
  Object.keys(groups).sort((a,b)=>a.localeCompare(b)).forEach(k=>{h+=`<h2>${esc(k)}</h2><div class="card list">`+groups[k].map(c=>{const e=advElig(c);return `<div class="item">${miniCard(c,true)}<div class="grow"><div class="ellipsis small">${esc(c.name)}</div><div class="tiny" style="color:${DOT[e.s]}">${esc(e.why.filter(w=>!/^Pace|already working/.test(w))[0]||'Looks eligible')}</div></div></div>`}).join('')+`</div>`});
  const pb=PLAYBOOK();if(pb.length){const CF={confirmed:'var(--accent)',likely:'var(--accent)',mixed:'var(--warn)',unverified:'var(--muted)'};
    h+=`<h2>Playbook</h2><div class="card list">`+pb.slice().sort((a,b)=>String(a.issuer).localeCompare(String(b.issuer))).map(r=>`<div class="item" style="align-items:flex-start"><div class="grow"><div class="small" style="font-weight:600">${esc(r.title)}</div><div class="tiny muted">${esc((ISS2[r.issuer]||r.issuer||'').toString())} · <span style="color:${CF[r.confidence]||'var(--muted)'}">${esc(r.confidence||'')}</span></div>${r.practice?`<div class="tiny muted" style="margin-top:3px">${esc(r.practice)}</div>`:''}</div></div>`).join('')+`</div>`}
  return h}
function vAdvLog(){const L=ADVLOG().slice().sort((a,b)=>(b.date||'').localeCompare(a.date||'')||(b.updatedAt||0)-(a.updatedAt||0));
  const ret=D.events.filter(e=>e.type==='retention_offer').sort((a,b)=>(b.date||'').localeCompare(a.date||''));const W={done:'Done',skipped:'Skipped',snoozed:'Not now'};
  let h=`<h2>Decisions</h2>`+(L.length?`<div class="card list">${L.map(l=>`<div class="item" data-act="advoutcome" data-id="${esc(l.id)}" style="cursor:pointer;align-items:flex-start"><div class="grow"><div class="small"><b>${W[l.action]||esc(l.action)}</b> · ${esc(l.title)}</div><div class="tiny muted">${fmtDateY(l.date)}${l.until?' · until '+fmtDate(l.until):''}${l.note?' · '+esc(l.note):''}</div>${l.outcome?`<div class="tiny" style="margin-top:3px">Outcome: ${esc(l.outcome)}</div>`:`<div class="tiny muted" style="margin-top:3px">Tap to add the outcome</div>`}</div></div>`).join('')}</div>`:`<div class="empty">Your decisions show up here.</div>`);
  h+=`<h2>Retention offers</h2>`+(ret.length?`<div class="card list">${ret.map(e=>`<div class="item"><div class="grow"><div class="small"><b>${esc(cardName(e.cardId))}</b> · ${e.accepted?'accepted':'declined'}</div><div class="tiny muted">${fmtDateY(e.date)} · ${esc(e.note||'')}</div></div></div>`).join('')}</div>`:`<div class="empty">Log one from a card under Close.</div>`);
  return h}
function vMore(){const tabs=[['moves','Moves'],['elig','Eligibility'],['log','Log']];if(!['moves','elig','log','settings'].includes(moreTab))moreTab='moves';
  if(moreTab==='settings')return `<button class="sm" style="margin-bottom:12px" data-act="mtab" data-t="moves">← Advisor</button>`+vSettings();
  let h=`<div class="seg">${tabs.map(([k,v])=>`<button data-act="mtab" data-t="${k}" class="${moreTab===k?'on':''}">${v}</button>`).join('')}</div>`;
  h+=moreTab==='elig'?vAdvElig():moreTab==='log'?vAdvLog():vAdvisor();
  return h+`<button class="sm" style="width:100%;margin-top:18px" data-act="mtab" data-t="settings">⚙️ Settings</button>`}

/* ---------- actions ---------- */
function allMoves(){return[...openMoves(),...switchMoves(),...closeMoves()]}
function logMove(key,action){const m=allMoves().find(x=>x.key===key);if(!m)return;
  const save=(note,until)=>{upsert('advisor-log.json',{id:uid('dec'),key,action,kind:m.kind,title:m.title,date:todayISO(),until:until||null,note:note||'',outcome:'',cardId:m.c?m.c.id:null,catalogId:m.cat?m.cat.id:null,value:m.value,rebate:m.rebate||null},`advisor: ${action} ${m.title}`);closeSheet();render()};
  if(action==='snoozed'){save('',isoD(addMo(today(),1)));toast('Hidden for a month');return}
  sheet(`<h3>${action==='done'?'Done':'Skip'} · ${esc(m.title)}</h3><label>Note (optional)</label><input id="x-n" placeholder="${action==='done'?'e.g. applied through Anshul’s link, ref #':'e.g. bonus too small'}"><div class="btns" style="margin-top:14px"><button class="primary" id="x-ok" style="flex:1">Save</button><button data-close>Cancel</button></div>`,el=>{el.querySelector('#x-ok').onclick=()=>save(el.querySelector('#x-n').value.trim())})}
function retentionSheet(cardId){const c=cardById(cardId);sheet(`<h3>Retention offer · ${esc(cardLabel(c))}</h3><label>Date</label><input id="x-d" type="date" value="${todayISO()}"><label>Offer</label><input id="x-o" placeholder="e.g. 10,000 points after $1,000 spend, or none"><label style="display:flex;align-items:center;gap:8px;margin-top:12px"><input type="checkbox" id="x-a" style="width:auto"> I accepted it</label><div class="btns" style="margin-top:14px"><button class="primary" id="x-ok" style="flex:1">Save</button><button data-close>Cancel</button></div>`,
  el=>{el.querySelector('#x-ok').onclick=()=>{const acc=el.querySelector('#x-a').checked;addEvent({cardId,type:'retention_offer',date:el.querySelector('#x-d').value||todayISO(),note:el.querySelector('#x-o').value.trim(),accepted:acc},`${cardName(cardId)}: retention offer ${acc?'accepted':'declined'}`);closeSheet();render();toast('Retention offer saved')}})}
function outcomeSheet(id){const l=ADVLOG().find(x=>x.id===id);if(!l)return;sheet(`<h3>${esc(l.title)}</h3><label>Outcome</label><input id="x-o" value="${esc(l.outcome||'')}" placeholder="e.g. approved, bonus posted Mar 3, rebate received"><div class="btns" style="margin-top:14px"><button class="primary" id="x-ok" style="flex:1">Save</button><button data-close>Cancel</button></div>`,
  el=>{el.querySelector('#x-ok').onclick=()=>{l.outcome=el.querySelector('#x-o').value.trim();upsert('advisor-log.json',l,`advisor: outcome ${l.title}`);closeSheet();render()}})}
$('#app').addEventListener('click',e=>{const t=e.target.closest('[data-act]');if(!t)return;const a=t.dataset.act;
  if(a==='advlog')logMove(t.dataset.k,t.dataset.a);
  else if(a==='advret')retentionSheet(t.dataset.id);
  else if(a==='advoutcome')outcomeSheet(t.dataset.id);
  else if(a==='advno'){advShowNo=!advShowNo;render()}
  else if(a==='advall'){advShowAll=!advShowAll;render()}
  else if(a==='advamex'){if(t.dataset.v==='yes'){setAdv({amexBlocked:false,amexCheckedAt:todayISO()},'advisor: Amex pre-approval passed');toast('Amex unblocked')}else{setAdv({amexCheckedAt:todayISO()},'advisor: Amex pre-approval still no');toast('Next reminder in 3 months')}render()}
  else if(a==='advitin'){if(t.dataset.v==='done')setAdv({itinDone:true},'advisor: ITIN done');else setAdv({itinSnooze:isoD(addMo(today(),1))},'advisor: ITIN reminder snoozed');render()}});

boot();
