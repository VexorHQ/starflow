// Unit tests for frontend/js/util.js (pure helpers + backup crypto).
globalThis.localStorage = { _:{}, getItem(k){return this._[k]??null}, setItem(k,v){this._[k]=v} };
const { esc, fmt, b64, unb64, lsGet, parsePayrollCsv, payrollTotals,
  filterHistory, historyCsv } = await import("../frontend/js/util.js");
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
console.log("util unit tests OK (16)");
