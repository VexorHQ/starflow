// Unit tests for frontend/js/util.js (pure helpers + backup crypto).
globalThis.localStorage = { _:{}, getItem(k){return this._[k]??null}, setItem(k,v){this._[k]=v} };
const { esc, fmt, b64, unb64, lsGet, parsePayrollCsv, payrollTotals,
  filterHistory, historyCsv, classifyOps, reputationScore, splitBill, cashflowByDay, attentionItems, memoText, toStroops } = await import("../frontend/js/util.js");
const assert=(c,m)=>{ if(!c) throw new Error(m); };
assert(esc('<a href="x">&\'')==="&lt;a href=&quot;x&quot;&gt;&amp;&#39;","esc");
assert(fmt(1234.5)==="1,234.50","fmt");
assert(new TextDecoder().decode(unb64(b64(new TextEncoder().encode("starflow"))))==="starflow","b64 round-trip");
localStorage.setItem("k", JSON.stringify({a:1})); assert(lsGet("k",null).a===1,"lsGet");
assert(lsGet("missing","d")==="d","lsGet default");
// Payroll CSV: header, @names, semicolons, quotes, comments, bad row.
const csv = parsePayrollCsv(
  "username,amount,asset\n@Maya, 25, xlm\nkenji;10;USDC\n# note\n\"lucia\",5\nbrokenrow\n");
assert(csv.entries.length===3,"csv entries "+JSON.stringify(csv));
assert(csv.entries[0].name==="maya" && csv.entries[0].asset==="XLM","csv normalize");
assert(csv.entries[1].asset==="USDC" && csv.entries[2].asset==="XLM","csv assets");
assert(csv.errors.length===1 && csv.errors[0].line===6,"csv error line");
const totals = payrollTotals(csv.entries);
assert(totals.XLM===30 && totals.USDC===10,"payroll totals");
// History filter + CSV escaping.
const rows = [
  {date:"2026-12-13", label:'Received from @maya "hi"', amount:5, asset:"XLM", hash:"abc"},
  {date:"2026-12-13", label:"Sent to @kenji", amount:-3, asset:"USDC", hash:"def"},
  {date:"2026-12-13", label:"Contract call", amount:null, asset:"", hash:"ghi"},
];
assert(filterHistory(rows,"maya").length===1,"history search");
assert(filterHistory(rows,"","in").length===1,"history in");
assert(filterHistory(rows,"","out")[0].asset==="USDC","history out");
assert(filterHistory(rows,"").length===3,"history all");
const out = historyCsv(rows);
assert(out.startsWith("date,label,amount,asset,tx_hash\n"),"csv header");
assert(out.includes('"Received from @maya ""hi"""'),"csv quote escape");
// Reputation classification: payroll tx, sponsor seed excluded, path tip.
const ME="GME", SP="GSPONSOR";
const recs=[
 {transaction_hash:"a",type:"payment",from:ME,to:"G1",amount:"5"},
 {transaction_hash:"b",type:"payment",from:ME,to:"G2",amount:"5"},
 {transaction_hash:"b",type:"payment",from:ME,to:"G3",amount:"5"},
 {transaction_hash:"c",type:"payment",from:SP,to:ME,amount:"100"},
 {transaction_hash:"d",type:"path_payment_strict_send",from:"G4",to:ME,amount:"10"},
 {transaction_hash:"e",type:"create_claimable_balance",sponsor:ME,amount:"7"},
 {transaction_hash:"f",type:"create_claimable_balance",sponsor:"GOTHER",amount:"9"},
];
const cl=classifyOps(recs,ME,SP);
assert(cl.counts.pay===2,"classify pay "+JSON.stringify(cl.counts));
assert(cl.counts.payroll===2,"classify payroll");
assert(cl.counts.creator===1,"classify creator sponsor excluded");
assert(cl.counterparties===4,"counterparties");
const rep=reputationScore({...cl.counts,escrow:1},cl.counterparties);
assert(rep.score===2*5+2*10+1*15+1*8+8,"score "+rep.score);
assert(rep.level==="Active","level");
assert(reputationScore({},0).level==="No activity yet","empty level");
const sb=splitBill(10,["@Maya","kenji","maya","lucia"]);
assert(sb.length===3,"split dedupe");
assert(Math.abs(sb.reduce((a,x)=>a+Number(x.amount),0)-10)<1e-9,"split sums exact "+JSON.stringify(sb));
assert(splitBill(0,["maya"]).length===0 && splitBill(5,[]).length===0,"split invalid");
const now=Date.UTC(2026,11,14,12);
const cf=cashflowByDay([{at:now,amount:5},{at:now,amount:-2},{at:now-13*86400000,amount:1},{at:now-20*86400000,amount:9}],14,now);
assert(cf.length===14 && cf[13].in===5 && cf[13].out===2 && cf[0].in===1,"cashflow buckets");
const att=attentionItems({claims:[{to:"maya",amount:"5",asset:"XLM",expiresAt:now-1000},{to:"kenji",amount:"3",asset:"USDC",expiresAt:now+3600000},{to:"lucia",amount:"1",asset:"XLM",expiresAt:now+9*86400000},{to:"noexp",amount:"1",asset:"XLM",expiresAt:null}],recurring:[{to:"maya",amount:5,nextDue:now-5}],payrollSchedules:[{name:"Friday",entries:[1,2],nextDue:now+99999}],subscriptions:[{to:"lucia",tier:"Pro",nextDue:now-1}]},now);
assert(att.length===4,"attention count "+JSON.stringify(att));
assert(att[0].tone==="bad" && att[0].panel==="pay","attention expired first");
assert(att.some(i=>i.panel==="creator"),"attention subscription");
assert(attentionItems({},now).length===0,"attention empty");
const missed=attentionItems({recurring:[{to:"maya",amount:5,nextDue:now-7200000}]},now);
assert(/Missed while Starflow was closed/.test(missed[0].detail),"attention missed wording");
assert(splitBill("0.0000002",["maya","kenji","lucia"]).length===0,"split zero share rejected");
assert(historyCsv([{date:"d",label:"=2+2",amount:1,asset:"XLM",hash:"h"}]).includes("\"'=2+2\""),"csv formula guard");
assert(parsePayrollCsv('"maya, jr",25\nkenji,10').entries.length===2,"csv quoted separator");
assert(new TextEncoder().encode(memoText("🔥".repeat(20))).length<=28,"memo bytes");
assert(toStroops("123456789.1234567")===1234567891234567n,"stroops exact");
assert(toStroops("1.12345678")===null,"stroops decimals");
console.log("util unit tests OK (38)");
