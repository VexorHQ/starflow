// Unit tests for frontend/js/util.js (pure helpers + backup crypto).
globalThis.localStorage = { _:{}, getItem(k){return this._[k]??null}, setItem(k,v){this._[k]=v} };
const { esc, fmt, b64, unb64, lsGet } = await import("../frontend/js/util.js");
const assert=(c,m)=>{ if(!c) throw new Error(m); };
assert(esc('<a href="x">&\'')==="&lt;a href=&quot;x&quot;&gt;&amp;&#39;","esc");
assert(fmt(1234.5)==="1,234.50","fmt");
assert(new TextDecoder().decode(unb64(b64(new TextEncoder().encode("starflow"))))==="starflow","b64 round-trip");
localStorage.setItem("k", JSON.stringify({a:1})); assert(lsGet("k",null).a===1,"lsGet");
assert(lsGet("missing","d")==="d","lsGet default");
console.log("util unit tests OK (5)");
