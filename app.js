// app.js - Devout Keeper, the desk on the iPhone (STEP 10, restyled 2026-11-15), hosting plan B (DECISIONS #26).
// Reads encrypted files from the public repo with desk-crypto.js, polls every 15 s (no SSE).
// Live prices (MEM-20): between those polls the app asks DexScreener's public API for the prices of the open positions (every 2.5 s while the tab is visible)
// and recomputes value / P&L / stop distance here from the entry price and tokens in the payload. No secrets, no desk load; Jupiter price is the fallback.
// FOMO links are only ever the strings links.py put into the data; this file never builds one.
(() => {
  const BASE = "https://raw.githubusercontent.com/dustinbryantceo-dev/fomo-desk/data";
  const POLL_S = 15, STALE_S = 60;
  const BOT_ORDER = ["scanner", "analyst", "brain", "executor", "risk"];
  const $ = (s, el = document) => el.querySelector(s);
  const esc = (v) => String(v ?? "").replace(/\u{1F680}/gu, "\u2726").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fomoLink = (u) => (!S.viewer && typeof u === "string" && /^https:\/\/fomo\.family\//.test(u) ? u : null); // check only, never build
  const reduce = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  // ---------- formatting (never a made-up number: null -> "–") ----------
  const money = (v, d = 2) => (v == null || isNaN(v) ? "–" : (v < 0 ? "-$" : "$") + Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }));
  const signedMoney = (v) => (v == null ? "–" : (v >= 0 ? "+" : "-") + "$" + Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const pct = (v, d = 2) => (v == null || isNaN(v) ? "–" : (v >= 0 ? "+" : "") + v.toFixed(d) + "%");
  const compact = (v) => (v == null ? "–" : "$" + (v >= 1e9 ? (v / 1e9).toFixed(2) + "B" : v >= 1e6 ? (v / 1e6).toFixed(2) + "M" : v >= 1e3 ? (v / 1e3).toFixed(1) + "K" : v.toFixed(0)));
  const priceFmt = (p) => { if (p == null) return "–"; if (p >= 1) return "$" + p.toFixed(4); const z = Math.max(0, -Math.floor(Math.log10(p)) - 1); return "$" + p.toFixed(Math.min(12, z + 4)); };
  const hm = (ts) => (ts ? new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "–");
  const hms = (ts) => (ts ? new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "–");
  const age = (ts) => { if (!ts) return "–"; const m = Math.max(0, (Date.now() / 1000 - ts) / 60); return m < 60 ? Math.round(m) + "m old" : m < 1440 ? Math.round(m / 60) + "h old" : Math.round(m / 1440) + "d old"; };
  const sym = (s, mint) => esc(s || (mint ? mint.slice(0, 4) + "…" : "?"));

  // ---------- data ----------
  const S = { dp: null, desk: null, ix: null, state: null, lastOk: 0, lastIxT: 0, err: null, files: {}, ver: {}, screenUrl: null, screenVer: null,
              tab: "home", stack: [], range: "LIVE", retryAt: 0, firstTry: true, loadingFile: {} };
  try { const c = JSON.parse(localStorage.getItem("desk.last") || "null"); if (c && c.state) { S.state = c.state; S.lastIxT = c.t; S.cached = true; } } catch {}

  async function getFile(name) {
    const v = S.ix && S.ix.files[name];
    if (!v) return null;
    if (S.ver[name] === v && S.files[name] !== undefined) return S.files[name];
    const w = await S.desk.get(name); S.files[name] = w.data; S.ver[name] = v; return w.data;
  }
  // poll() never overlaps itself; resumePoll() is the instant refresh when the home-screen app comes back (>2 s since the last attempt)
  let pollBusy = false, pollAt = 0;
  async function poll() {
    if (pollBusy) return;
    pollBusy = true; pollAt = Date.now();
    try { await pollOnce(); } finally { pollBusy = false; }
  }
  function resumePoll() { if (!document.hidden && !pollBusy && Date.now() - pollAt > 2000) poll(); }
  async function pollOnce() {
    try {
      const ix = await S.desk.latest();
      S.ix = ix; S.state = ix.state; S.lastIxT = ix.t; S.lastOk = Date.now(); S.err = null;
      try { localStorage.setItem("desk.last", JSON.stringify({ t: ix.t, state: ix.state })); } catch {}
      if (Date.now() / 1000 - ix.t > STALE_S) S.err = "stale";
      await Promise.allSettled(["chart/" + S.range, "activity/0", "coins", "x_trends", "replay/index"].map(getFile));
      try { fxDiff(ix.state, S.files["activity/0"]); } catch {}
      if (ix.files.screen && ix.files.screen !== S.screenVer) loadScreen(ix.files.screen);
    } catch (e) { S.err = e.status === 404 || /no index/.test(e.message) ? "nodata" : "offline"; }
    if ((S.tab === "account" || S.tab === "home" || S.tab === "arb") && !S.stack.length && ctlAuth()) await ctlPoll();
    S.firstTry = false; S.retryAt = Date.now() + POLL_S * 1000;
    render(true);
  }
  // Live screen: double buffered, the shown <img> only swaps after the new one decoded
  async function loadScreen(v) {
    try {
      const blob = await S.desk.screen(); const url = URL.createObjectURL(blob);
      const img = new Image(); img.src = url; await img.decode();
      const old = S.screenUrl; S.screenUrl = url; S.screenVer = v; paintScreen(); liveLabel(); if (old) setTimeout(() => URL.revokeObjectURL(old), 2000);
    } catch {}
  }
  function paintScreen() {
    const f = $("#liveframe"); if (!f || !S.screenUrl) return;
    const imgs = f.querySelectorAll("img"); const shown = [...imgs].find((i) => i.classList.contains("show")), back = [...imgs].find((i) => i !== shown);
    if (shown && shown.src === S.screenUrl) return;
    back.onload = () => { back.classList.add("show"); if (shown) shown.classList.remove("show"); };
    back.src = S.screenUrl;
    const nf = $(".nof", f); if (nf) nf.remove();
  }

  // ---------- odometer (digits roll 600 ms ease-out, 30 ms stagger; reduced motion: swap) ----------
  function odo(el, text) {
    const prev = el.dataset.v || "";
    if (prev === text) return; el.dataset.v = text;
    if (!prev || reduce() || prev.length !== text.length) {
      el.innerHTML = [...text].map((c) => /\d/.test(c) ? `<span class="ch"><span class="col" style="transform:translateY(-${c}em)">${[..."0123456789"].map((d) => `<span>${d}</span>`).join("")}</span></span>` : `<span class="ch">${esc(c)}</span>`).join("");
      return;
    }
    const cols = el.querySelectorAll(".ch"); let k = 0;
    [...text].forEach((c, i) => { const col = cols[i] && cols[i].querySelector(".col"); if (col && /\d/.test(c) && c !== prev[i]) { col.style.transitionDelay = (k++ * 30) + "ms"; col.style.transform = `translateY(-${c}em)`; } else if (!col && c !== prev[i]) cols[i].textContent = c; });
  }


  // ---------- live prices (MEM-20): public price APIs, computed on this phone; the desk's own exit logic is untouched ----------
  // Jupiter's price API moves every ~2 s (DexScreener's origin only every 10-30 s), so Jupiter is the fast lane for the open positions and
  // DexScreener (the desk's own source: biggest pumpswap pool) is the reference, asked every 5 s on alternating endpoints with a unique
  // cache-buster so the 30 s edge cache never serves an old answer. Jupiter is used only while it agrees with DexScreener within 15%.
  const DEXQ = ["https://api.dexscreener.com/tokens/v1/solana/", "https://api.dexscreener.com/latest/dex/tokens/"], JUPQ = "https://lite-api.jup.ag/price/v3?ids=";
  const LV_EVERY = 2500, LV_FRESH = 15000, LV_FRESH_OTHER = 25000, LV_DEX_EVERY = 5000, LV_OTHER_EVERY = 9000, LV_LATE = 10000, MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const LV = { px: {}, dex: {}, hi: {}, last: 0, okAt: 0, busy: false, timer: null, dexAt: 0, dexSkip: 0, dexFails: 0, jupSkip: 0, jupFails: 0, ep: 0, src: "", pri: false, grace: 0, t0: Date.now() };
  const lvQ = (m, max = LV_FRESH) => { const q = LV.px[m]; return q && Date.now() - q.t < max ? q : null; };
  // value / P&L / stop distance for one open position: live price when we have a fresh one, the published numbers otherwise
  function posLive(p) {
    const q = lvQ(p.mint), price = q ? q.price : p.price, live = !!q;
    const value = live && p.tokens != null ? p.tokens * price : p.value_usd;
    const pnl = value != null && p.size_usd != null ? value - p.size_usd : null;
    const chg = live && p.entry_price ? 100 * (price / p.entry_price - 1) : p.change_pct;
    const hi = Math.max(p.peak_price || 0, live ? (LV.hi[p.id] = Math.max(LV.hi[p.id] || 0, price)) : (LV.hi[p.id] || 0));
    const peakPct = hi && p.entry_price ? 100 * (hi / p.entry_price - 1) : null;
    const toStop = price && p.stop_price ? 100 * (p.stop_price / price - 1) : null;
    return { price, live, value, pnl, chg, peakPct, toStop };
  }
  const stopLine = (p, L) => [L.toStop == null ? null : L.toStop >= 0 ? "at stop" : L.toStop.toFixed(1) + "% to stop", L.peakPct != null ? "peak " + pct(L.peakPct, 0) : null].filter(Boolean).join(" · ");
  // 30 Nov: Jupiter Ultra primary + funded -> the published balance is the hot wallet (USDC + SOL gas + desk-run Jupiter positions)
  const jupOn = (st) => !!(st && st.venue && st.venue.active === "jupiter_ultra");
  const jupBal = (st) => !!(st && (st.balance_source || "") === "Jupiter Ultra wallet");
  const inBal = (st, p) => jupBal(st) ? (p.venue === "jupiter_ultra" && !!p.managed) : p.venue !== "jupiter_ultra";
  const balSrc = (st) => jupBal(st) ? "Jupiter Ultra wallet" : jupOn(st) ? "Jupiter Ultra · wallet loading" : (st.balance_source || "");
  // hero numbers: balance moves with the open positions' price change since the last published frame
  function heroLive(st) {
    const pos = st.positions || []; let val = 0, pnl = 0, dv = 0, any = false;
    const jb = jupBal(st), jo = jupOn(st), J = st.jupiter || {};
    const counted = (p) => !jo || (p.venue === "jupiter_ultra" && !!p.managed);   // Jupiter primary: hero = the desk's Jupiter positions
    pos.forEach((p) => { if (!counted(p)) return; const L = posLive(p); val += L.value || 0; if (L.pnl != null) pnl += L.pnl; if (!inBal(st, p)) return; if (L.live && L.value != null && p.value_usd != null) { dv += L.value - p.value_usd; any = true; } });
    if (jo && !jb) {   // Jupiter Ultra primary but the desk has not booked a wallet reading yet: never show the FOMO cash here
      const b2 = J.total != null ? J.total : null;
      return { n: pos.filter(counted).length, val, pnl, bal: b2, any: false, delta: null, pct: null, mult: null };
    }
    const bal = st.balance != null ? st.balance + dv : null, start = st.night_start_balance;
    return { n: pos.filter(counted).length, val, pnl, bal, any,
      delta: bal != null && start != null ? bal - start : null,
      pct: bal != null && start ? 100 * (bal / start - 1) : st.today_pct,
      mult: bal != null && start ? bal / start : st.multiplier };
  }
  const heroChg = (H) => { const up = (H.pct || 0) >= 0; return `${up ? "▲" : "▼"} ${H.delta != null ? signedMoney(H.delta) + " · " : ""}${pct(H.pct)}`; };
  function coinLive(c) {
    const q = lvQ(c.mint || (S.stack[S.stack.length - 1] || {}).mint), price = q ? q.price : c.price, p = c.position;
    return { price, live: !!q, since: p && p.entry_price && price ? 100 * (price / p.entry_price - 1) : null };
  }
  const xLive = (m) => { const q = lvQ(m, LV_FRESH_OTHER); const h = q && (q.h1 != null ? q.h1 : (LV.dex[m] || {}).h1); return q ? `${priceFmt(q.price)}${h != null ? " · 1h " + pct(h, 0) : ""}` : ""; };
  function tradeLive(r) {
    if (r.kind !== "bought") return "";
    const p = ((S.state && S.state.positions) || []).find((x) => x.mint === r.mint && Math.abs((x.opened_at || 0) - r.ts) < 300); if (!p) return "";
    const L = posLive(p); return L.chg == null ? "" : ` · now ${pct(L.chg, 1)}`;
  }
  function lvMints() {
    const pri = [], oth = [], add = (a, m) => { if (typeof m === "string" && MINT_RE.test(m) && !pri.includes(m) && !oth.includes(m)) a.push(m); };
    ((S.state && S.state.positions) || []).forEach((p) => add(pri, p.mint));
    const top = S.stack[S.stack.length - 1]; if (top && top.kind === "coin") add(pri, top.mint);
    if (S.tab === "home" && !S.stack.length) (((S.files["x_trends"] || {}).rows) || []).slice(0, 20).forEach((r) => add(oth, r.mint));
    return { pri, oth };
  }
  async function lvFetch(url, ms = 4000) {
    const ac = new AbortController(), tm = setTimeout(() => ac.abort(), ms);
    try {
      const r = await fetch(url, { mode: "cors", cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", signal: ac.signal });
      if (!r.ok) throw Object.assign(new Error("http " + r.status), { status: r.status });
      return await r.json();
    } finally { clearTimeout(tm); }
  }
  async function lvDex(mints) {
    const out = {}, chunks = [];
    for (let i = 0; i < mints.length; i += 30) chunks.push(mints.slice(i, i + 30));
    const ep = LV.ep; LV.ep = (LV.ep + 1) % DEXQ.length;           // alternate the two DexScreener endpoints; if one refuses, try the other right away
    await Promise.all(chunks.map(async (ch) => {
      let j; const bust = "?_=" + Date.now() + Math.floor(Math.random() * 1000);
      try { j = await lvFetch(DEXQ[ep] + ch.join(",") + bust); } catch (e) { j = await lvFetch(DEXQ[(ep + 1) % DEXQ.length] + ch.join(",") + bust); }
      const best = {}, other = {};
      for (const pr of Array.isArray(j) ? j : (j && j.pairs) || []) {   // same pick as the desk: the biggest pumpswap pool, else the biggest pool of any dex
        const m = pr && pr.baseToken && pr.baseToken.address, px = +pr.priceUsd; if (!ch.includes(m) || !(px > 0)) continue;
        const liq = (pr.liquidity && pr.liquidity.usd) || 0, tgt = pr.dexId === "pumpswap" ? best : other;
        if (!tgt[m] || liq > tgt[m].liq) tgt[m] = { price: px, liq, h1: pr.priceChange && pr.priceChange.h1 != null ? +pr.priceChange.h1 : null };
      }
      for (const m of Object.keys(other)) if (!best[m]) best[m] = other[m];
      Object.assign(out, best);
    }));
    return out;
  }
  async function lvJup(mints) {
    const out = {}, j = await lvFetch(JUPQ + mints.slice(0, 50).join(","));
    for (const m of mints) { const px = j && j[m] && +j[m].usdPrice; if (px > 0) out[m] = { price: px }; }
    return out;
  }
  async function lvTick() {
    if (LV.busy || document.hidden || !S.state || !S.dp) return;
    const { pri, oth } = lvMints(), now = Date.now(); LV.pri = pri.length > 0;
    const dexMints = pri.concat(oth.filter((m) => !LV.dex[m] || now - LV.dex[m].t >= LV_OTHER_EVERY));
    const dexDue = dexMints.length && now >= LV.dexSkip && now - LV.dexAt >= (pri.length ? LV_DEX_EVERY : LV_OTHER_EVERY), jupDue = pri.length && now >= LV.jupSkip;
    if (!dexDue && !jupDue) return;
    LV.busy = true; let jup = {};
    try {
      const jobs = [];
      if (dexDue) { LV.dexAt = now; jobs.push(lvDex(dexMints).then((g) => { const t = Date.now(); LV.dexFails = 0; LV.okAt = t; for (const m of Object.keys(g)) LV.dex[m] = Object.assign({ t }, g[m]); },
        () => { LV.dexSkip = Date.now() + Math.min(10000, 2500 * 2 ** Math.min(3, LV.dexFails++)); })); }
      if (jupDue) jobs.push(lvJup(pri).then((g) => { LV.jupFails = 0; LV.okAt = Date.now(); jup = g; },
        () => { LV.jupSkip = Date.now() + Math.min(10000, 2500 * 2 ** Math.min(3, LV.jupFails++)); }));
      await Promise.all(jobs);
      const t = Date.now();
      for (const m of pri.concat(oth)) {
        const d = LV.dex[m] && t - LV.dex[m].t < 30000 ? LV.dex[m] : null, j = jup[m];
        if (j && (!d || Math.abs(j.price / d.price - 1) < 0.15)) { LV.px[m] = { price: j.price, h1: d ? d.h1 : null, t }; LV.last = t; LV.src = "Jupiter"; }
        else if (d) { LV.px[m] = { price: d.price, h1: d.h1, t: d.t }; LV.last = Math.max(LV.last, d.t); LV.src = "DexScreener"; }
      }
    } catch {} finally { LV.busy = false; }
    lvPaint();
  }
  function lvLoop() {
    clearTimeout(LV.timer);
    if (document.hidden) return;                        // tab hidden: no polling at all
    const t0 = Date.now();
    lvTick().finally(() => { clearTimeout(LV.timer); LV.timer = setTimeout(lvLoop, Math.max(300, LV_EVERY - (Date.now() - t0))); });
  }
  let lvStarted = false;
  function lvStart() {
    // iOS home-screen apps freeze JS when you leave; visibilitychange often does not fire on resume, but pageshow/focus do.
    if (!lvStarted) {
      lvStarted = true;
      document.addEventListener("visibilitychange", () => { if (document.hidden) clearTimeout(LV.timer); else { LV.grace = Date.now() + 6000; lvLoop(); } });
      addEventListener("pageshow", () => { LV.grace = Date.now() + 6000; lvLoop(); });
      addEventListener("focus", () => { LV.grace = Date.now() + 6000; lvLoop(); });
    }
    lvLoop();
  }
  // the chip is a real clock in Europe/Berlin, ticking every second: "Live · 1:50:23 PM" (green while prices are fresh, amber Delayed after a real miss)
  const lvClock = () => {
    try { return new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Berlin", hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true }).format(new Date()).replace(/\u202f/g, " "); }
    catch { return ""; }
  };
  function lvChip() {
    const now = Date.now(), age = LV.okAt ? now - LV.okAt : null, limit = LV.pri ? LV_LATE : 16000, clock = lvClock();
    document.querySelectorAll("[data-lvchip]").forEach((el) => {
      let cls, html;
      if (age == null) { const late = now - LV.t0 > 15000 && LV.pri; cls = late ? " late" : ""; html = `<i></i>${late ? "Delayed" : "Live"} · ${clock}`; }
      else if (age <= limit || now < LV.grace) { cls = " on"; html = `<i></i>Live · ${clock}`; }
      else { cls = " late"; html = `<i></i>Delayed · ${clock}`; }
      if (el.dataset.h !== html) { el.dataset.h = html; el.innerHTML = html; }
      el.className = "lvchip" + cls; el.title = cls === " on" ? "Prices from " + (LV.src || "DexScreener / Jupiter") + ", refreshed every few seconds" : "Live prices paused or slow: showing the desk's last published prices";
    });
  }
  function lvPaint() {
    lvChip(); const st = S.state; if (!st) return;
    const set = (el, t) => { if (!el || el.textContent === t) return; if (window.Yobel) Yobel.countText(el, t); else el.textContent = t; };
    for (const p of st.positions || []) {
      const row = document.querySelector(`.prow[data-mint="${p.mint}"]`); if (!row) continue;
      const L = posLive(p), up = (L.chg || 0) >= 0;
      set($(".pval", row), money(L.value)); const c = $(".pchg", row); if (c) { set(c, `${L.pnl == null ? "–" : signedMoney(L.pnl)} · ${pct(L.chg, 1)}`); c.className = (up ? "up" : "down") + " pchg"; }
      set($(".plv", row), riskPlv(p, L)); row.classList.toggle("gain", up); row.classList.toggle("loss", !up);
    }
    const H = heroLive(st), hc = $("#hchg");
    if (hc) { set(hc, heroChg(H)); hc.className = "chg " + ((H.pct || 0) >= 0 ? "up" : "down"); }
    set($("#hmult"), H.mult != null ? H.mult.toFixed(2) + "×" : "");
    set($("#hpos"), H.n ? money(H.val) : "$0.00"); const hp = $("#hpnl"); if (hp) { set(hp, H.n ? signedMoney(H.pnl) : "–"); hp.className = H.pnl >= 0 ? "up" : "down"; }
    const bal = $("#bal"); if (bal && H.bal != null) tween(bal, H.bal);
    const top = S.stack[S.stack.length - 1];
    if (top && top.kind === "coin") { const c = S.files["coin/" + top.mint]; if (c) { const L = coinLive(Object.assign({ mint: top.mint }, c));
      set($("#cprice"), priceFmt(L.price)); const pp = c.position; if (pp && L.live && pp.tokens != null) set($("#cpval"), "now " + money(pp.tokens * L.price)); const td = $("#ctoday"); if (td && L.since != null) { td.innerHTML = `<span class="${L.since >= 0 ? "up" : "down"}">${L.since >= 0 ? "▲" : "▼"} ${Math.abs(L.since).toFixed(2)}% since entry</span>`; } } }
    document.querySelectorAll("[data-lvx]").forEach((el) => set(el, xLive(el.dataset.lvx)));
    document.querySelectorAll("[data-lvt]").forEach((el) => { const r = ((S.files["activity/0"] || {}).rows || []).find((x) => String(x.id) === el.dataset.lvt); if (r) set(el, tradeLive(r)); });
  }

  // ---------- router ----------
  function go(tab) { if ((tab === "account" || tab === "arb") && tab !== S.tab) ctlPoll().then(() => { if (S.tab === tab) render(true); });
    const moved = tab !== S.tab || S.stack.length; S.tab = tab; S.stack = []; document.querySelectorAll("#tabbar button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab)); render(); scrollTo(0, 0); if (moved) slideIn();
    if (tab === "arb") { arbStartTick(); arbKick(); } else arbStopTick(); }
  function slideIn() { const v = $("#view"); if (!v || reduce()) return; v.classList.remove("vin"); void v.offsetWidth; v.classList.add("vin"); clearTimeout(slideIn.t); slideIn.t = setTimeout(() => v.classList.remove("vin"), 320); }
  function push(view) { S.stack.push(view); history.pushState({ d: S.stack.length }, ""); render(); scrollTo(0, 0); slideIn(); }
  addEventListener("popstate", () => { if (document.getElementById("rpv")) return; if (S.stack.length) { S.stack.pop(); render(); } });
  document.querySelectorAll("#tabbar button").forEach((b) => b.addEventListener("click", () => go(b.dataset.tab)));

  // ---------- shared pieces ----------
  const ICON = {
    search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    bell: '<svg viewBox="0 0 24 24"><path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15z"/><path d="M10 20a2 2 0 0 0 4 0"/></svg>',
    back: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
    pause: '<svg viewBox="0 0 24 24"><path d="M9 5v14M15 5v14"/></svg>',
    play: '<svg viewBox="0 0 24 24"><path d="M8 5l11 7-11 7z"/></svg>',
    shield: '<svg viewBox="0 0 24 24"><path d="M12 2 4 5v6c0 5 3.4 9.4 8 11 4.6-1.6 8-6 8-11V5z"/></svg>',
  };
  const backBar = (label) => `<div class="navbar"><button class="back" data-act="back">${ICON.back}${esc(label)}</button></div>`;
  const fomoA0 = (u, label = "Open on FOMO") => (fomoLink(u) ? `<a class="fomo" href="${esc(fomoLink(u))}" target="_blank" rel="noopener noreferrer">${label}</a>` : "");
  // 30 Nov: Jupiter Ultra is the active venue -> coin buttons open the token on Jupiter (jup.ag/tokens/<mint>); FOMO venue -> FOMO as before
  const jupVenue = () => !!(S.state && S.state.venue && S.state.venue.active === "jupiter_ultra");
  const jupUrl = (m) => (!S.viewer && typeof m === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(m) ? "https://jup.ag/tokens/" + m : null);
  const coinHref = (u, m) => (jupVenue() ? jupUrl(m) : fomoLink(u));
  const venueName = () => (jupVenue() ? "Jupiter" : "FOMO");
  const fomoA = (u, label = "Open on FOMO", m = null) => {
    if (jupVenue() && jupUrl(m)) return `<a class="fomo jup" href="${esc(jupUrl(m))}" target="_blank" rel="noopener noreferrer">${label === "FOMO" ? "Jupiter" : "Open on Jupiter"}</a>`;
    return fomoA0(u, label);
  };
  const paperPill = () => (S.state && S.state.mode === "PAPER" ? '<span class="pill paper">PAPER</span>' : "");
  const roNote = (what) => `<div class="ro">${esc(what)} · via Telegram (STEP 11)</div>`;
  const sk = (h, w = "100%", r = 12, mt = 10) => `<div class="sk pulse" style="height:${h}px;width:${w};border-radius:${r}px;margin-top:${mt}px"></div>`;
  const bots = () => Object.fromEntries(((S.state && S.state.bots) || []).map((b) => [b.name, b]));
  const color = (n) => (bots()[n] || {}).color || "#8e8e93";
  function offlineRow() {
    const el = $("#offline"); const showErr = S.err && S.err !== "nodata" ? true : S.err === "nodata" && S.state;
    if (!showErr || !S.dp) { el.hidden = true; return; }
    const n = Math.max(0, Math.ceil((S.retryAt - Date.now()) / 1000));
    el.hidden = false; el.textContent = `Desk on standby · checking again in ${n}s · last update ${S.lastIxT ? hm(S.lastIxT) : "never"}`;
  }
  // maintenance strip: deskctl writes data/.maint.json, the desk publishes it in state.maint
  function maintRow() {
    // Update notice (MEM-24): "Updating…" stays while it runs; "Updated ✓" shows ~5.5 s, fades, never comes back for the same update;
    // tap or swipe closes it early; if the app is opened >2 min after the update it stays silent. "Update not confirmed" stays until tapped.
    let el = $("#maint");
    const mark = (key) => { S.maintSeen = key; try { localStorage.setItem("desk.maintSeen", key); } catch {} };
    const dismiss = (key) => { mark(key); const e = $("#maint"); if (!e) return; e.classList.add("out"); clearTimeout(e._h); e._h = setTimeout(() => { e.hidden = true; e.classList.remove("out"); }, 420); };
    if (!el) { el = document.createElement("div"); el.id = "maint"; el.className = "maint"; el.hidden = true; el.setAttribute("role", "status"); document.body.appendChild(el);
      let x0 = 0, y0 = 0; el.onclick = () => { if (el.dataset.k !== "updating") dismiss(el.dataset.ts); };
      el.addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
      el.addEventListener("touchend", (e) => { const t = e.changedTouches[0]; if (el.dataset.k !== "updating" && (Math.abs(t.clientX - x0) > 40 || t.clientY - y0 > 28)) dismiss(el.dataset.ts); }, { passive: true }); }
    const m = S.state && S.state.maint;
    if (!m) { el.hidden = true; return; }
    const key = String(m.ts);
    if (m.state !== "updating") {
      if (S.maintSeen === key || localStorage.getItem("desk.maintSeen") === key) { if (!el.classList.contains("out")) el.hidden = true; return; }
      if (m.state === "done" && S.maintShown !== key) {
        if (Date.now() / 1000 - m.ts > 120) { mark(key); el.hidden = true; return; }
        S.maintShown = key; clearTimeout(S.maintT); S.maintT = setTimeout(() => dismiss(key), 5500);
      }
    }
    const left = m.eta_ts ? Math.ceil((m.eta_ts * 1000 - Date.now()) / 60000) : null;
    const txt = m.state === "updating" ? `🛠️ Updating… ${m.what || "Devout Keeper"} · ${left == null ? "back soon" : left > 0 ? `back in ~${left} min` : "almost done"}`
      : m.state === "done" ? `Updated ✓${m.version ? " · " + m.version : ""}` : "⚠️ Update not confirmed · the desk is being checked";
    if (el.classList.contains("out")) return;
    el.className = "maint " + m.state; el.dataset.k = m.state; el.dataset.ts = key;
    if (el.textContent !== txt) el.textContent = txt; el.hidden = false;
  }
  // the unread dot on the bell: shows a few seconds, then clears itself (marks the feed as seen) and fades
  function dotTick() {
    const d = document.querySelector(".pphead .iconbtn .dot"); if (!d) { S.dotAt = 0; return; }
    if (!S.dotAt) S.dotAt = Date.now();
    if (Date.now() - S.dotAt > 6000) { const r = ((S.files["activity/0"] || {}).rows || [])[0]; if (r) localStorage.setItem("desk.seen", String(r.ts)); d.style.transition = "opacity .4s"; d.style.opacity = "0"; setTimeout(() => d.remove(), 450); S.dotAt = 0; }
  }
  function badgeTick() { const b = $("#mbadge"); if (b) { const h = modeBadge(); if (b.dataset.h !== h) { b.innerHTML = h; b.dataset.h = h; } } }
  let lvUiTimer = 0;
  function lvUiTick() { offlineRow(); liveLabel(); badgeTick(); maintRow(); dotTick(); lvPaint(); }
  function lvUiArm() { lvUiTick(); clearInterval(lvUiTimer); lvUiTimer = setInterval(lvUiTick, 1000); }
  lvUiArm();   // start on load, do not wait for the first price or start()
  document.addEventListener("visibilitychange", () => { if (!document.hidden) lvUiArm(); });
  addEventListener("pageshow", lvUiArm);
  addEventListener("focus", lvUiArm);

  // ---------- views ----------
  function viewGate(kind) {
    if (kind === "nolink") return `<div class="gate"><div class="ico">${ICON.shield}</div><h1>Open your desk link</h1>
      <p>This ${DeskCrypto.isStandalone() ? "home-screen app" : "browser"} has no desk link yet. Open the private link from Grok Bot in Safari, then tap Share → Add to Home Screen on that page: the icon keeps the link.</p>
      <p class="ter">Added the icon before this fix? Delete it and add it again from the link.</p></div>`;
    return `<div class="gate"><div class="ico">${ICON.search}</div><h1>No data at this link</h1>
      <p>Nothing is published for this link right now. If the desk just started, give it 15 seconds.</p>
      <p>If it stays empty, the link is wrong or old: open the link from Grok Bot again.</p>
      <p class="ter">Checking again in <span id="gaten">${Math.max(0, Math.ceil((S.retryAt - Date.now()) / 1000))}</span>s</p></div>`;
  }
  function viewLoading() {
    return `<div class="navbar">${sk(34, "34px", 17, 0)}<div style="flex:1"></div>${sk(24, "90px", 8, 0)}</div>
      ${sk(66, "70%", 14, 12)}${sk(20, "40%", 8)}${sk(200, "100%", 12, 16)}${sk(44, "100%", 10)}
      <div class="sk pulse" style="aspect-ratio:16/9;border-radius:22px;margin-top:16px"></div>
      ${sk(24, "40%", 8, 26)}<div style="display:flex;gap:10px">${sk(170, "76%", 16)}${sk(170, "24%", 16)}</div>`;
  }

  // ---------- Devout Keeper: home ----------
  // Header mark: tilted-crown chrome heart (icons/mark.webp + mark@2x.webp).
  const MARK_SRC = "icons/mark.webp?v=44";
  const LOGO = `<img src="${MARK_SRC}" srcset="icons/mark.webp?v=44 1x, icons/mark@2x.webp?v=44 2x" class="pplogo" alt="Devout Keeper" width="40" height="40">`;
  const STAR = (window.Yobel && Yobel.STAR) || "\u2726";
  const yoTag = () => (window.Yobel ? Yobel.tagline() : "late night grind");
  // desk up = fresh data from the last poll; otherwise the badge says STANDBY (never "offline")
  const deskUp = () => !!S.state && !S.err;
  const modeBadge = () => { const m = S.state && S.state.mode; if (S.state && !deskUp()) return '<span class="mbadge standby"><i></i>STANDBY</span>'; return m === "LIVE" ? '<span class="mbadge live"><i></i>LIVE</span>' : m === "PAPER" ? '<span class="mbadge paper">PAPER</span>' : ""; };
  const LIGHT = { running: ["ok", "OK"], paused: ["paused", "Paused"], stale: ["stale", "Stale"], degraded: ["degraded", "Degraded"], off: ["off", "Off"] };
  function botStrip() {
    return `<div class="botstrip">${BOT_ORDER.map((n) => { const b = bots()[n] || { name: n, title: n, status: "off" };
      const [cls, lab] = LIGHT[b.status] || LIGHT.off;
      const sub = b.status === "stale" && b.age_s != null ? Math.round(b.age_s / 60) + "m" : (b.status === "degraded" ? "Degraded" : lab);
      return `<button class="bchip ${cls}" data-act="tab" data-tab="bots" title="${esc(b.title || n)} · ${esc(b.status || "off")}${b.detail ? " · " + esc(b.detail) : ""}"><i class="light"></i><span class="bn">${esc(b.title || n[0].toUpperCase() + n.slice(1))}</span><span class="bs">${esc(sub)}</span></button>`; }).join("")}</div>`;
  }
  const isTP = (r) => r.kind === "sold" && /take ?profit|\btp\b/i.test((r.subtitle || "") + " " + (r.reason || ""));
  const venueBadge = (x) => (x && x.venue === "jupiter_ultra") ? '<span class="tag jup">Jupiter Ultra</span>' : "";
  // Sell is allowed on FOMO positions and on desk-managed Jupiter Ultra positions. Never on a viewer link.
  const canSellPos = (p) => !!(p && !S.viewer && (p.venue !== "jupiter_ultra" || p.managed));
  const sellBtn = (p) => canSellPos(p) ? `<button class="btn red sm sellnow" data-act="sell" data-mint="${esc(p.mint)}" data-sym="${esc(p.symbol || "")}">Sell…</button>` : "";
  const showPosRisk = (p) => !!(p && (p.venue !== "jupiter_ultra" || p.managed));
  const riskSub = (p) => {
    const bits = [money(p.size_usd) + " in"];
    if (showPosRisk(p) && p.stop_price) bits.push("stop " + priceFmt(p.stop_price));
    if (p.opened_at) bits.push(hm(p.opened_at));
    return bits.join(" · ");
  };
  const riskPlv = (p, L) => {
    if (!showPosRisk(p)) return "";
    const bits = [stopLine(p, L)];
    if (p.tp_done) bits.push("TP hit");
    else bits.push("TP armed");
    bits.push(p.trail_active ? "trailing" : "trail ready");
    return bits.filter(Boolean).join(" · ");
  };
  const openPos = (mint) => ((S.state && S.state.positions) || []).find((x) => x.mint === mint && !x.closed_at) || null;
  const rememberLookup = (rows) => { if (!S.lookup) S.lookup = {}; (rows || []).forEach((x) => { if (x && x.mint) S.lookup[x.mint] = x; }); };
  const lookupRow = (mint) => (S.lookup && S.lookup[mint]) || null;
  function kickLookup(mint) {
    if (!mint || !canCtl()) return;
    if (!S.lookup) S.lookup = {};
    if (!S.lookupBusy) S.lookupBusy = {};
    if (S.lookup[mint] || S.lookupBusy[mint]) return;
    S.lookupBusy[mint] = true;
    api("/api/lookup", { q: mint }, 15000).then((r) => {
      const rows = (r && r.j && r.j.results) || [];
      rememberLookup(rows);
      const row = rows.find((x) => x.mint === mint);
      if (!S.lookup[mint]) S.lookup[mint] = row || { mint, missing: true };
    }).catch(() => { if (!S.lookup[mint]) S.lookup[mint] = { mint, missing: true }; })
      .finally(() => { S.lookupBusy[mint] = false; const top = S.stack[S.stack.length - 1]; if (top && top.kind === "coin" && top.mint === mint) render(true); });
  }
  function fomoLeftoverLine(st) {
    const fb = st && st.fomo_balance, val = fb ? (fb.value != null ? fb.value : fb.cash) : 0;
    if (!(val > 0)) return "";
    return `<div class="ro fomo-left">FOMO leftover ${money(val)} (stale)</div>`;
  }
  const isManual = (x) => {
    if (!x) return false;
    const flag = String(x.flag || "").toLowerCase().replace(/[ _]+/g, "-");
    if (flag === "manual-test" || flag === "manual" || flag === "dustin-requested" || flag === "dustin") return true;
    const blob = [x.flag, x.title, x.subtitle, x.reason, x.tag].filter(Boolean).join(" ").toLowerCase();
    return /manual[_ -]?test|dustin[- ]requested|\bdustin-requested\b/.test(blob) || /(^|[^a-z])manual([^a-z]|$)/.test(blob);
  };
  const manualFromIx = (r) => {
    if (!r || !r.mint) return false;
    const ix = ((S.files["replay/index"] || {}).trades) || [];
    return ix.some((t) => t.mint === r.mint && isManual(t) && (!r.ts || !t.t_open || (r.ts >= t.t_open - 180 && r.ts <= (t.t_close || t.t_open) + 180)));
  };
  const rowManual = (r) => isManual(r) || manualFromIx(r);
  const manualBadge = (r) => rowManual(r) ? '<span class="tag manual">Manual</span>' : "";
  const tradeTag = (r) => r.kind === "bought" ? '<span class="tag buy">BUY</span>' : r.kind === "stopped" ? '<span class="tag stop">STOP</span>'
    : isTP(r) ? '<span class="tag tp">TAKE PROFIT</span>' : /trail/i.test(r.subtitle || "") ? '<span class="tag sell">TRAIL</span>' : '<span class="tag sell">SELL</span>';
  function tradeRow(r) {
    const k = r.kind, cls = k === "bought" ? "buy" : k === "stopped" ? "stop" : isTP(r) ? "tp" : "sell";
    const val = String(r.value || ""), neg = /^-/.test(val);
    return `<div class="trow ${cls}" data-act="coin" data-mint="${esc(r.mint)}" data-aid="${esc(r.id)}">
      <div class="tsym">${sym((r.title || "").split(" ").slice(1).join(" ") || null, r.mint)}</div>
      <div class="tmid">${tradeTag(r)}${manualBadge(r)}${venueBadge(r)}<span class="tsub">${esc((r.subtitle || "").replace(/^Executor · \d\d:\d\d$/, "Executor"))}</span></div>
      <div class="tval ${k === "bought" ? "" : neg ? "down" : "up"}">${esc(val.split(" · ")[0])}<small>${hm(r.ts)}<span data-lvt="${esc(r.id)}">${esc(tradeLive(r))}</span></small></div></div>`;
  }
  function feedRow(r) {
    const k = r.kind, cls = k === "bought" ? "buy" : k === "stopped" ? "stop" : k === "sold" ? (isTP(r) ? "tp" : "sell") : "skip";
    return `<div class="frow ${cls}" data-act="${k === "rejected" ? "audit" : "coin"}" data-mint="${esc(r.mint)}"><i></i><span class="ft trunc"><b>${esc(r.title)}</b>${manualBadge(r)}${venueBadge(r)} <span class="mut">${esc(r.subtitle || "")}</span></span><span class="fv">${esc(k === "rejected" ? "skip" : String(r.value || "").split(" · ")[0])}</span><span class="fts">${hm(r.ts)}</span></div>`;
  }
  // where a coin came from: the trending scout's two lists (gmgn.py; tags gmgn_trend / gmgn_hot)
  function srcTag(s) { return s === "gmgn_trend" ? '<span class="tag src">TREND 1H</span>' : s === "gmgn_hot" ? '<span class="tag src">HOT</span>' : ""; }
  function reTag(x) { return (x && (x.reentry || x.flag === "reentry")) ? '<span class="tag re">Re-entry</span>' : ""; }
  function posCard(p) {
    const L = posLive(p), upp = (L.chg || 0) >= 0;
    const tags = (p.starship ? '<span class="tag ss">✦ STARSHIP</span>' : "") + reTag(p) + manualBadge(p) + venueBadge(p) + (p.tp_done ? '<span class="tag tp">TP HIT</span>' : "") + (p.trail_active ? '<span class="tag sell">TRAILING</span>' : "");
    return `<div class="prow ${upp ? "gain" : "loss"}" data-act="coin" data-mint="${esc(p.mint)}">
      <div class="pic">${sym(p.symbol, p.mint).slice(0, 1)}</div>
      <div class="ptx"><div class="psym">${sym(p.symbol, p.mint)} ${tags}</div><div class="psub">${riskSub(p)}</div><div class="psub plv">${esc(riskPlv(p, L))}</div></div>
      <div class="ppl"><div class="pval">${money(L.value)}</div><div class="${upp ? "up" : "down"} pchg">${L.pnl == null ? "–" : signedMoney(L.pnl)} · ${pct(L.chg, 1)}</div></div>${sellBtn(p)}</div>`;
  }
  // 30 Nov: Home card while Jupiter Ultra is the primary venue (replaces the FOMO screen frame; FOMO venue -> frame is back)
  function jupCard(st) {
    const j = st.jupiter || {}, v = st.venue || {}, f = j.last_fill, ps = j.positions || (j.position ? [j.position] : []);
    const stc = j.status === "Active" ? "on" : j.status === "Funded" ? "ok" : "off";
    let pv = 0, pnl = 0, anyL = false;
    const rows = ps.map((p) => { const L = posLive(p); pv += L.value || 0; if (L.pnl != null) pnl += L.pnl; if (L.live) anyL = true;
      const risk = showPosRisk(p) ? `<div class="jrisk">${esc(riskPlv(p, L))}</div>` : "";
      return `<div class="jrow jpos" data-act="coin" data-mint="${esc(p.mint)}"><span class="jk">${sym(p.symbol, p.mint)}</span><span class="trunc">${money(L.value)} · <span class="${(L.pnl || 0) >= 0 ? "up" : "down"}">${L.pnl == null ? "–" : signedMoney(L.pnl)} · ${pct(L.chg, 1)}</span>${risk}</span>${sellBtn(p)}${p.tx_sig ? `<a class="jsig" href="https://solscan.io/tx/${encodeURIComponent(p.tx_sig)}" target="_blank" rel="noopener noreferrer">tx ↗</a>` : ""}</div>`; }).join("");
    // live equity: USDC + SOL gas value + open positions at the live price (falls back to the desk's last reading)
    const eq = j.usdc != null ? j.usdc + (j.sol_usd || 0) + (ps.length ? pv : 0) : j.total;
    const fv = f ? (f.kind === "bought" ? "Bought" : f.kind === "stopped" ? "Stopped out" : "Sold") : "";
    const fillPos = f && (ps.find((p) => p.mint === f.mint) || openPos(f.mint));
    const fillWhen = f && f.ts ? (typeof trWhen !== "undefined" ? trWhen.format(new Date(f.ts * 1000)) : hm(f.ts)) : "";
    const fillLine = f ? `<span class="trunc">${fv} ${sym(f.symbol, f.mint)}${manualBadge(f)}${f.value != null ? " · " + money(Math.abs(f.value)) : ""}${fillWhen ? " · " + fillWhen : ""}</span>${sellBtn(fillPos)}${f.tx_sig ? `<a class="jsig" href="https://solscan.io/tx/${encodeURIComponent(f.tx_sig)}" target="_blank" rel="noopener noreferrer">tx ↗</a>` : ""}`
      : `<span class="mut">No Jupiter fills yet</span>`;
    const links = (j.portfolio_url ? `<a class="jlink" href="${esc(j.portfolio_url)}" target="_blank" rel="noopener noreferrer">View on Jupiter Portfolio ↗</a>` : "")
      + (j.solscan_url ? `<a class="jlink alt" href="${esc(j.solscan_url)}" target="_blank" rel="noopener noreferrer">Solscan ↗</a>` : "");
    return `<h2 class="sec">Jupiter Portfolio <span class="fn">${anyL ? '<span class="fn live"><i></i>live</span> · ' : ""}${j.ts ? "wallet read " + ago(j.ts) : ""}</span></h2>
      <div class="jcard glass">
        <div class="jtop"><div class="jlogo">J</div><div class="jtx"><div class="jt1">Jupiter Ultra</div><div class="jt2">${esc(v.label || "Jupiter Ultra")}${j.stale ? " · reading is stale" : ""}</div></div>
          <span class="jst ${stc}"><i></i>${esc(j.status || "Checking")}</span></div>
        <div class="jeq"><span>Total equity</span><b>${money(eq)}</b></div>
        <div class="jbal"><div><span>USDC cash</span><b>${money(j.usdc)}</b></div>
          <div><span>SOL gas</span><b>${j.sol != null ? Number(j.sol).toFixed(4) : "–"}</b><em>${j.sol_usd != null ? money(j.sol_usd) : ""}</em></div>
          <div><span>Positions</span><b>${money(ps.length ? pv : 0)}</b><em class="${pnl >= 0 ? "up" : "down"}">${ps.length ? signedMoney(pnl) : ""}</em></div></div>
        ${rows || `<div class="jrow"><span class="jk">Positions</span><span class="mut">Idle — hunting</span></div>`}
        <div class="jrow"><span class="jk">Last fill</span>${fillLine}</div>
        ${links ? `<div class="jlinks">${links}</div>` : ""}
      </div>`;
  }
  const ago = (ts) => { if (!ts) return "–"; const m = Math.max(0, (Date.now() / 1000 - ts) / 60); return m < 1 ? "just now" : m < 60 ? Math.round(m) + "m ago" : m < 1440 ? Math.round(m / 60) + "h ago" : Math.round(m / 1440) + "d ago"; };
  function frameNote(scr) {
    return scr.trade_live ? '<span class="fn live"><i></i>Updating every 15s · trade live</span>' : `<span class="fn">Updating every ${scr.published_every_s || 60}s</span>`;
  }

  function xTrendsCard() {
    const d = S.files["x_trends"], rows = (d && d.rows) || [];
    if (!rows.length) return `<h2 class="sec">X trends</h2><div class="empty glass"><b>No trending tickers right now</b>Names mentioned on X in the last couple of hours will show up here, with the desk's verdict.</div>`;
    const arrow = (r) => r.dir === "up" ? '<span class="up">↑</span>' : r.dir === "down" ? '<span class="down">↓</span>' : '<span class="mut">→</span>';
    const men = (r) => (r.mentions != null ? r.mentions : "–");
    const verdict = (r) => {
      if (r.verdict === "bought") {
        const head = r.open ? "Open" : "Bought";
        const p = [r.pnl_usd != null ? signedMoney(r.pnl_usd) : null, r.pnl_pct != null ? pct(r.pnl_pct) : null].filter(Boolean).join(" · ");
        return p ? head + " " + p : head;
      }
      if (r.verdict === "killed") return "Killed" + (r.reason ? " · " + esc(r.reason) : "");
      if (r.verdict === "passed") return "Passed";
      return "Not scanned";
    };
    return `<h2 class="sec">X trends <span class="count">· ${rows.length}</span></h2>
      <div class="xlist tlist glass">${rows.map((r) => `<div class="row xrow" data-act="coin" data-mint="${esc(r.mint)}"><div class="ic">${sym(r.symbol, r.mint).slice(0, 1)}</div><div class="tx"><div class="t1">${sym(r.symbol, r.mint)} <span class="dir">${men(r)} ${arrow(r)}</span>${r.hype ? '<span class="tag hype">⚠ safety</span>' : ""}</div><div class="t2">First ${hm(r.first_ts)} · ${verdict(r)}</div></div><div class="rv"><span class="lvx" data-lvx="${esc(r.mint)}">${esc(xLive(r.mint))}</span>${fomoA(r.link, "FOMO", r.mint)}</div></div>`).join("")}</div>`;
  }

  function viewHome() {
    const st = S.state, a = (S.files["activity/0"] || { rows: [] }).rows, chart = S.files["chart/" + S.range];
    const up = ((heroLive(st).pct) || 0) >= 0, unseen = a.length && a[0].ts > +(localStorage.getItem("desk.seen") || 0);
    const lastO = st.last_order, scr = st.screen || {};
    const trades = a.filter((r) => r.kind === "bought" || r.kind === "sold" || r.kind === "stopped");
        const pos = st.positions || [], H = heroLive(st), J = st.jupiter || {};
    const running = (st.bots || []).filter((b) => b.status === "running" || b.status === "degraded").length;
    return `
      <header class="pphead">
        <div class="brand">${LOGO}<div><div class="bname">Devout Keeper</div><div class="btag"><b>${yoTag()}</b> · ${running}/5 online</div></div></div>
        <div class="navsp"></div>${S.viewer ? '<span class="vbadge">👀 VIEW ONLY</span>' : ""}<span id="mbadge">${modeBadge()}</span>
        ${canCtl() ? `<button class="iconbtn ${pausedNow().size ? "paused" : ""}" data-act="bots" aria-label="Pause or resume bots">${pausedNow().size ? ICON.play : ICON.pause}${pausedNow().size ? '<i class="dot amber"></i>' : ""}</button>` : ""}
        ${window.Yobel && Yobel.fsShow() ? '<button class="iconbtn yo-fsbtn" data-act="fs" aria-label="Full screen" title="Full screen (F)"><svg viewBox="0 0 24 24"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg></button>' : ""}
        <button class="iconbtn" data-act="search" aria-label="Search">${ICON.search}</button>
        <button class="iconbtn" data-act="tab" data-tab="activity" aria-label="Activity">${ICON.bell}${unseen ? '<i class="dot"></i>' : ""}</button>
      </header>
      <div id="searchbox"></div>
      <div class="home">
        <section class="hero glass" id="hero">
          <div class="hlab">Total balance <span class="ter">· ${esc(balSrc(st))}</span><span class="lvchip off" data-lvchip></span></div>
          <div class="balance"><span id="bal" class="tw"></span></div>
          <div class="hrow">
            ${H.pct != null ? `<span class="chg ${up ? "up" : "down"}" id="hchg">${heroChg(H)}</span><span class="mut" id="hsince">${sinceNight()}</span>` : '<span class="mut">Waiting for the first balance reading</span>'}
            ${H.mult != null ? `<span class="pill mult" id="hmult">${H.mult.toFixed(2)}×</span>` : ""}
          </div>
          <div class="hstats${jupOn(st) ? " h4" : ""}">
            <div><span>${jupOn(st) ? "USDC" : "Cash"}</span><b>${jupOn(st) && !jupBal(st) ? money(J.usdc) : money(st.cash)}</b></div>
            ${jupOn(st) ? `<div><span>SOL gas</span><b>${J.sol != null ? Number(J.sol).toFixed(4) + " SOL" : "–"}</b></div>` : ""}
            <div><span>Positions</span><b id="hpos">${H.n ? money(H.val) : "$0.00"}</b></div>
            <div><span>Open P&amp;L</span><b id="hpnl" class="${H.pnl >= 0 ? "up" : "down"}">${H.n ? signedMoney(H.pnl) : "–"}</b></div>
          </div>
          <div class="chartbox"><canvas id="bchart"></canvas>${(!chart || (chart.points || []).length < 2) ? `<div class="chartnote">${chart ? "Waiting for the first trade" : ""}</div>` : ""}
            <button class="rpbtn" data-act="replay" aria-label="Replay trades">Replay</button></div>
          <div class="ranges">${["LIVE", "1H", "4H", "1D", "1W", "ALL"].map((r) => `<button data-act="range" data-r="${r}" class="${r === S.range ? "on" : ""}">${r}</button>`).join("")}</div>
          ${balTrades(chart)}
        </section>
        <section class="a-bots">${botStrip()}</section>
        ${arbHomeCard()}
        <section class="a-pos">
          ${canCtl() ? ssHomeCard() : ""}
          <h2 class="sec">Open positions <span class="count">· ${pos.length}</span></h2>
          ${S.demo ? `<div class="plist">${demoRow()}</div>` : ""}
          ${pos.length ? `<div class="plist">${pos.map(posCard).join("")}</div>` : S.demo ? "" : '<div class="empty glass"><b>No open positions</b>Risk is watching for the next entry.</div>'}
          ${whyCard(pos.length)}
        </section>
        ${jupOn(st) ? `<section class="a-frame">${jupCard(st)}</section>` : `<section class="a-frame"${S.viewer ? " hidden" : ""}>
          <h2 class="sec">FOMO screen ${frameNote(scr)}</h2>
          <div class="live glass">
            <div class="frame" id="liveframe" data-act="full">
              <img alt=""><img alt="">
              ${S.screenUrl ? "" : '<div class="nof">No frame yet</div>'}
              ${scr.paused ? '<div class="paused"><div>Paused · private<br><span class="ter" style="font-size:13px">a login or withdraw form is open, no frames</span></div></div>' : ""}
              <div class="tl" id="livetl"></div>
              <div class="tr" id="livetr"></div>
            </div>
            <div class="last">${lastO ? lastOrderLine(lastO) : '<span class="mut">No orders yet</span>'}</div>
          </div>
        </section>`}
        <section class="a-trades">
          <h2 class="sec">Recent trades<button class="more" data-act="replay">Replay</button><button class="more" data-act="tab" data-tab="activity" style="margin-left:16px">See all</button></h2>
          ${trades.length ? `<div class="tlist glass">${trades.slice(0, 8).map(tradeRow).join("")}</div>` : '<div class="empty glass"><b>Waiting for the first trade</b>Scanner and Analyst are working; trades show up here.</div>'}
        </section>
        <section class="a-xtr">${xTrendsCard()}</section>
        <section class="a-guide"><button class="guidecard glass" data-act="guide"><img src="icons/icon-192.png?v=44" alt=""><span class="gt"><b>Devout Keeper — how it works</b><span>The 5 bots, safety rules and Starship, in plain English</span></span><span class="go">›</span></button></section>
        <section class="a-feed">
          <h2 class="sec">Live feed <span class="count">· buys, sells, skips</span></h2>
          ${a.length ? `<div class="feed glass">${a.slice(0, 12).map(feedRow).join("")}</div>` : '<div class="empty glass">Nothing yet tonight</div>'}
        </section>
      </div>`;
  }

  // ---------- Devout Keeper: balance tween (ease-out 900 ms; reduced motion = set) ----------
  function tween(el, to) {
    if (to == null || isNaN(to)) { el.textContent = "–"; el.dataset.n = ""; return; }
    const from = el.dataset.n === undefined || el.dataset.n === "" ? null : +el.dataset.n;
    el.dataset.n = String(to);
    if (from == null || reduce() || Math.abs(from - to) < 0.005) { el.textContent = money(to); return; }
    el.classList.remove("tick-up", "tick-down"); void el.offsetWidth; el.classList.add(to > from ? "tick-up" : "tick-down");
    const t0 = performance.now(), D = 900; cancelAnimationFrame(el._raf);
    const step = (t) => { const k = Math.min(1, (t - t0) / D), e = 1 - Math.pow(1 - k, 3);
      el.textContent = money(from + (to - from) * e); if (k < 1) el._raf = requestAnimationFrame(step); };
    el._raf = requestAnimationFrame(step);
  }

  // ---------- Devout Keeper: trade effects, from diffing activity rows + positions between polls ----------
  // buy -> silver pulse; winning close (take profit, or a stop / exit in profit) -> chrome burst + silver edge; loss -> rose pulse + shake; sell -> silver ring
  const FX = { seen: null, pos: null, queue: [] };
  // ---------- trade sounds (mp3, sounds/): buy.mp3 on a new buy, win.mp3 on a take profit or a close in profit, loss.mp3 on a close at a loss ----------
  // Driven only by fxDiff's NEW events (the first snapshot only seeds the known ids, so opening the app is silent), each event once, never while the
  // app is hidden, never for an event older than 2 min (no stale burst after the phone wakes up). On / off: Account -> Sound -> Trade sounds (default on).
  const SFX = { files: { buy: "sounds/buy.mp3", win: "sounds/win.mp3", loss: "sounds/loss.mp3" }, el: {}, unlocked: false, busy: false };
  const sfxOn = () => localStorage.getItem("desk.sfx") !== "0";
  function sfxLoad() { for (const [k, u] of Object.entries(SFX.files)) if (!SFX.el[k]) { try { const a = new Audio(); a.preload = "auto"; a.src = u; a.load(); SFX.el[k] = a; } catch {} } }
  function sfxUnlock() {      // first tap / touch: a silent play+pause of each clip lets iOS / Chrome play them later without a gesture
    sfxLoad(); if (SFX.unlocked || SFX.busy) return; SFX.busy = true;
    Promise.all(Object.values(SFX.el).map((a) => { try { a.muted = true; const p = a.play(); const back = (ok) => { try { a.pause(); a.currentTime = 0; } catch {} a.muted = false; return ok; };
      return p && p.then ? p.then(() => back(true), () => back(false)) : Promise.resolve(back(true)); } catch { a.muted = false; return Promise.resolve(false); } }))
      .then((rs) => { SFX.unlocked = rs.length > 0 && rs.every(Boolean); SFX.busy = false; }, () => { SFX.busy = false; });
  }
  ["pointerdown", "touchstart", "click"].forEach((ev) => addEventListener(ev, sfxUnlock, { passive: true }));
  sfxLoad();
  function sfxPlay(k, force) {
    if (!force && (!sfxOn() || document.hidden)) return;
    const a = SFX.el[k]; if (!a) return;
    try { a.muted = false; a.currentTime = 0; const p = a.play(); if (p && p.catch) p.catch(() => {}); } catch {}
  }
  function sfxKind(e) {       // event -> clip: buy / win / loss / null
    if (e.kind === "buy") return "buy";
    if (e.kind === "tp") return "win";
    if (e.kind === "stop" || e.kind === "sell") return e.sgn === "+" ? "win" : e.sgn === "-" ? "loss" : null;
    return null;
  }
  function sfxEvents(out, nowS) {
    const ks = [];
    for (const e of out) { if (e.ts && (nowS || Date.now() / 1000) - e.ts > 120) continue; const k = sfxKind(e); if (k && !ks.includes(k)) ks.push(k); }
    ks.slice(0, 3).forEach((k, i) => setTimeout(() => sfxPlay(k), i * 900));
    return ks;
  }
  function fxDiff(state, act) {
    const rows = (act && act.rows) || [], pos = Object.fromEntries(((state && state.positions) || []).map((p) => [p.mint, p]));
    if (!act) return;                                    // activity not loaded yet: diff on the next poll
    if (FX.seen === null) { FX.seen = new Set(rows.map((r) => r.id)); FX.pos = pos; return; }   // first load: remember, no effects
    const out = [], hit = new Set();
    for (const r of rows.slice().reverse()) {
      if (FX.seen.has(r.id)) continue; FX.seen.add(r.id);
      const kind = r.kind === "bought" ? "buy" : r.kind === "stopped" ? "stop" : r.kind === "sold" ? (isTP(r) ? "tp" : "sell") : null;
      if (kind) { out.push({ kind, mint: r.mint, aid: r.id, ts: r.ts, sgn: String(r.value || "").trim().charAt(0), win: (r.kind === "sold" || r.kind === "stopped") && !/^-/.test(String(r.value || "")) }); hit.add(kind + r.mint); }
    }
    for (const [m, p] of Object.entries(pos)) {
      const o = FX.pos[m];
      if (!o && !hit.has("buy" + m)) out.push({ kind: "buy", mint: m });
      else if (o && !o.tp_done && p.tp_done && !hit.has("tp" + m)) out.push({ kind: "tp", mint: m });
    }
    FX.pos = pos; FX.queue.push(...out);
    try { sfxEvents(out); } catch {}
  }
  function fxPlay() {
    if (!FX.queue.length) return;
    if (S.tab !== "home" || S.stack.length) { FX.queue.length = 0; return; }   // only play on Home, never replay old ones later
    const q = FX.queue.splice(0).slice(-3); const calm = reduce();
    q.forEach((e, i) => setTimeout(() => {
      const fk = e.kind === "tp" || (e.win && e.kind !== "buy") ? "tp" : e.kind;
      const targets = [...document.querySelectorAll(`.prow[data-mint="${CSS.escape(e.mint || "")}"]`), ...document.querySelectorAll(`.trow[data-aid="${CSS.escape(String(e.aid ?? "-"))}"]`)];
      const hero = $("#hero"); const all = targets.length ? targets : hero ? [hero] : [];
      if (e.kind !== "buy" && hero && !all.includes(hero)) all.push(hero);
      all.forEach((el) => { el.classList.remove("fx-buy", "fx-tp", "fx-stop", "fx-sell"); void el.offsetWidth; el.classList.add("fx-" + fk); setTimeout(() => el.classList.remove("fx-" + fk), 2400); });
      banner(e);
      const vis = all.find((el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; });
      if (!calm) {
        const row = targets.find((el) => el === vis) || vis || hero;
        const shake = () => { const v = $("#view"); if (v) { v.classList.remove("pp-shake"); void v.offsetWidth; v.classList.add("pp-shake"); setTimeout(() => v.classList.remove("pp-shake"), 600); } };
        arcade(fk, fk === "tp" ? (hero || row) : row, fk === "stop" ? shake : null);
      }
    }, i * 700));
  }
  function banner(e) {
    const t = e.win && e.kind === "stop" ? "Stop hit, in profit" : e.win && e.kind === "sell" ? "Exit in profit" : { buy: "Bought", tp: "Take profit", stop: "Stopped out", sell: "Exit" }[e.kind];
    const p = (S.state.positions || []).find((x) => x.mint === e.mint);
    const r = ((S.files["activity/0"] || {}).rows || []).find((x) => x.id === e.aid || (e.aid == null && x.mint === e.mint));
    const s = (p && p.symbol) || (r && (r.title || "").split(" ").slice(1).join(" ")) || (e.mint || "").slice(0, 4);
    const el = document.createElement("div"); el.className = "ppban " + (e.win && e.kind !== "buy" ? "tp" : e.kind);
    el.innerHTML = `<b>${esc(t)}</b> ${esc(s)}${r && r.value ? ` <span>${esc(String(r.value).split(" · ")[0])}</span>` : ""}`;
    document.body.appendChild(el); setTimeout(() => el.classList.add("out"), 2600); setTimeout(() => el.remove(), 3200);
  }
  // ---------- theme effects (yobel.js): a chrome burst on a winning close, silver pulses on buy / exit, rose on a loss ----------
  const warmFx = () => true;
  function arcade(kind, anchor, onImpact) { if (window.Yobel) Yobel.burst(kind, anchor, onImpact); }

  function lastOrderLine(o) {
    const verb = o.side === "buy" ? "Bought" : "Sold";
    const ok = o.status === "done", v = ok ? "verified" : esc(o.status);
    const c = (x, l) => `<span class="ck ${x == null ? "" : x ? "ok" : "no"}" title="${l}">${x == null ? "·" : x ? "✓" : "✕"}</span>`;
    return `<span class="trunc">${verb} ${sym(o.symbol, o.mint)} · ${money(o.fill_usd ?? o.usd)} · ${v}</span><span class="checks">${c(o.screen_ok, "screen")}${c(o.api_ok, "api")}${c(o.chain_ok, "chain")}</span>`;
  }
  function liveLabel() {
    const tl = $("#livetl"), tr = $("#livetr"); if (!tl || !S.state) return;
    const scr = S.state.screen || {}, ft = scr.frame_ts, fresh = ft && Date.now() / 1000 - ft < 5;
    tl.innerHTML = scr.paused ? '<span class="gdot"></span>Paused · private' : !ft || !S.screenUrl ? '<span class="gdot"></span>No frame yet' : fresh ? '<span class="rdot"></span>Live · Bot\'s computer' : `<span class="gdot"></span>Last frame ${hms(ft)}`;
    const ln = S.state.lane || {}, holder = scr.lane || ln.bot, text = scr.status && scr.status !== "Idle" ? scr.status : ln.text || "Idle";
    tr.innerHTML = holder && text !== "Idle" ? `<span style="color:${color(holder)}">${esc(text)}</span>` : '<span class="mut">Idle</span>';
  }
  function botCard(b, full) {
    const st = `<span class="sdot ${esc(b.status || "off")}"></span>`;
    let body = "";
    if (b.name === "scanner") {
      const FEED_LAB = {migration:"migrate", x_trend:"X", jup_recent:"Jupiter", launchlab:"LaunchLab", near_grad:"near-grad", smart_money:"smart money", helius_pool:"new pools"};
      const feedOrder = ["migration","x_trend","jup_recent","launchlab","near_grad","smart_money","helius_pool"];
      const feeds = b.feeds || {};
      const feedKeys = feedOrder.filter((k) => k in feeds).concat(Object.keys(feeds).filter((k) => !feedOrder.includes(k)));
      const feedBits = feedKeys.map((k) => {
        const v = feeds[k], n = v && typeof v === "object" ? `${v.admitted ?? 0}/${v.seen ?? 0}` : v;
        const sum = v && typeof v === "object" ? (v.seen||0)+(v.admitted||0)+(v.flagged||0) : v;
        return sum ? `${FEED_LAB[k] || k} ${n}` : null;
      }).filter(Boolean);
      const feedLine = feedBits.length ? `<div class="line mut">${feedBits.join(" · ")}</div>` : "";
      body = `<div class="big">${b.pools ?? 0} pools</div>` + feedLine + (b.feed || []).slice(0, full ? 8 : 3).map((f) => f.verdict === "kill"
        ? `<div class="line"><span class="killed trunc">${sym(f.symbol, f.mint)}</span><span class="trunc">${esc(f.reason || "")}</span></div>`
        : `<div class="line"><span class="trunc">${sym(f.symbol, f.mint)}</span><span class="r" style="color:#d5dbe3">→ Analyst</span></div>`).join("") || '<div class="line">No pools yet tonight</div>';
    } else if (b.name === "analyst") {
      const l = b.last; const layers = (l && l.layers) || [];
      body = `<div class="big">${b.taken_apart ?? 0} taken apart</div>` + (l ? `<div style="display:flex;align-items:center;gap:12px"><div style="flex:1;min-width:0">
        <div class="line"><span class="trunc">${sym(l.symbol, l.mint)}</span>${l.smart_pts ? `<span class="r">🧠 Smart +${esc(l.smart_pts)}</span>` : ""}${l.social_pts != null ? `<span class="r">Social +${esc(l.social_pts)}</span>` : ""}</div>
        <div class="strips">${Array.from({ length: 8 }, (_, i) => { const x = layers[i]; return `<i class="${x && x.pass === 1 ? "ok" : x && x.pass === 0 ? "no" : ""}"></i>`; }).join("")}</div></div>
        <div style="width:56px">${Charts.ring(l.score, b.pass_score).replace('class="ring"', 'class="ring" style="width:56px;height:56px"')}</div></div>` : '<div class="line">Nothing audited yet</div>');
    } else if (b.name === "brain") {
      const s = b.last_size;
      body = `<div class="big">Sizing</div>${s ? `<div class="line">${money(s.usd)} · ${s.pct_of_cash != null ? Math.round(s.pct_of_cash) : "–"}% of cash <span class="r">${sym(s.symbol, s.mint)}</span></div>` : '<div class="line">No size yet</div>'}
        <div class="line">${esc(b.rule)}</div><div class="line">${esc(b.rule_below)}</div>`;
    } else if (b.name === "executor") {
      const o = b.last_order;
      const barTxt = !o ? `Waiting for a dip -${b.dip_pct ?? 15}%` : o.status === "clicking" ? `Clicking ${o.side === "buy" ? "Buy" : "Sell"}...` : o.status === "done" ? `✓ ${o.side === "buy" ? "Bought" : "Sold"} · verified` : `${esc(o.side)} ${esc(o.status)}`;
      body = `<div class="big">${b.trades ?? 0} trades</div><div class="line">${barTxt}</div><div class="bar"><b style="width:${o && o.status === "done" ? 100 : o ? 55 : 8}%"></b></div>`;
    } else if (b.name === "risk") {
      body = `<div class="big">${b.guarding ? "Guarding" : "Nothing open"}</div><div class="line"><span class="pill mono red">stop -${b.stop_pct ?? 25}%</span><span class="pill mono ok">trail ${b.trail_pct ?? 40}%</span></div>
        <div class="line">${b.guarding ? b.guarding + " open position" + (b.guarding > 1 ? "s" : "") : "Watching for positions"}</div>`;
    }
    return `<div class="card bot" ${full ? "" : `data-act="tab" data-tab="bots"`}><div class="head">${st}<span style="color:${esc(b.color || "#ffffff")}">${esc(b.title || b.name)}</span><span class="ter" style="margin-left:auto;font-weight:400;font-size:13px">${esc(b.status || "off")}</span></div>${body}</div>`;
  }
  function actRow(r) {
    const k = r.kind, col = k === "bought" ? "#d5dbe3" : k === "sold" ? (isTP(r) ? "#3ddc8a" : "#c5cdd6") : k === "stopped" ? "#ff4d6d" : "#8e8e93";
    const rv = k === "rejected" ? `<span class="mut">Skipped</span>` : esc(r.value || "");
    const act = k === "rejected" ? "audit" : "coin";
    return `<div class="row" data-act="${act}" data-mint="${esc(r.mint)}"><div class="ic" style="color:${col}">${esc((r.title || "?").split(" ").pop().slice(0, 1))}</div>
      <div class="tx"><div class="t1">${esc(r.title)}${manualBadge(r)}${venueBadge(r)}</div><div class="t2">${esc(r.subtitle || "")} · ${hm(r.ts)}</div></div>
      <div class="rv">${rv}<small>${fomoA(r.link, undefined, r.mint)}</small></div></div>`;
  }
  function posRow(p) {
    const jup = p.venue === "jupiter_ultra";
    return `<div class="row" data-act="coin" data-mint="${esc(p.mint)}"><div class="ic">${sym(p.symbol, p.mint).slice(0, 1)}</div>
      <div class="tx"><div class="t1">${sym(p.symbol, p.mint)}${venueBadge(p)}</div><div class="t2">${money(p.size_usd)} in${jup ? "" : " · stop " + priceFmt(p.stop_price)}</div></div>
      <div class="rv">${money(p.value_usd)}<small class="${(p.change_pct || 0) >= 0 ? "up" : "down"}">${pct(p.change_pct)}</small></div></div>`;
  }

  // ---------- Skips (skips.py): why coins were looked at but not bought ----------
  function skipCounts(rows, n) {
    if (!rows || !rows.length) return '<div class="t2" style="padding:6px 0">No skips</div>';
    const max = Math.max(...rows.map((r) => r.coins)) || 1;
    return rows.slice(0, n).map((r) => `<div class="row" style="min-height:40px;padding:6px 0"><div class="tx"><div class="t1" style="font-size:15px">${esc(r.label)}${r.rug ? ' <span class="tag">🛡️ rug safety</span>' : ""}</div>
      <div style="height:6px;border-radius:3px;background:var(--c3,#333333);margin-top:4px"><div style="height:6px;border-radius:3px;width:${Math.round((100 * r.coins) / max)}%;background:var(--accent,#c5cdd6)"></div></div></div><div class="rv">${r.coins}</div></div>`).join("");
  }
  function skipCard() {
    const s = S.files["skips"];
    if (s === undefined) return sk(120);
    if (!s) return "";
    return `<div class="card" style="margin-bottom:12px" data-act="skips"><div class="grp" style="margin:0 0 4px">🔎 Skips · last hour ${s.mode === "starship" ? "· ✦ Starship rules" : ""}</div>${skipCounts(s.last_hour, 4)}
      <div class="row" style="min-height:40px"><div class="tx"><div class="t2">Tonight: ${s.tonight.reduce((a, r) => a + r.coins, 0)} skips · ${s.recent.length} recent coins</div></div><span class="ter">›</span></div></div>`;
  }
  // Home: why the bots are not buying right now. Reads the skips file the desk already publishes (top reasons, last hour).
  // the trending scout: what its two lists sent into the pipeline in the last hour (skips.py scout())
  function scoutLine(sc) {
    const t = (sc && sc.gmgn_trend) || {}, h = (sc && sc.gmgn_hot) || {}, n = (t.admitted || 0) + (h.admitted || 0);
    if (!sc) return "";
    const mode = sc.mode && sc.mode !== "off" ? `<div class="t2" style="padding:2px 0 4px">🎯 Scout-only mode: only coins from the trending scout can be bought${sc.held ? ` · ${sc.held} coin${sc.held === 1 ? "" : "s"} from other feeds held back this hour` : ""}</div>` : "";
    return mode + `<div class="t2" style="padding:2px 0 8px">Trending scout: ${n ? `${n} coin${n === 1 ? "" : "s"} sent to the bots this hour (${(t.passed || 0) + (h.passed || 0)} passed the scanner)` : "watching the trending lists, nothing sent this hour"}</div>`;
  }
  function whyCard(open) {
    const s = S.files["skips"]; if (!s || !s.last_hour) return "";
    const n = s.last_hour.reduce((a, r) => a + r.coins, 0), ix = ((S.files["replay/index"] || {}).trades) || [];
    const last = ix.slice().sort((a, b) => b.t_open - a.t_open)[0], m = last ? Math.max(0, (Date.now() / 1000 - last.t_open) / 60) : null;
    const ago = m == null ? "" : m < 60 ? Math.round(m) + " min ago" : m < 2880 ? (m / 60).toFixed(m < 600 ? 1 : 0) + " h ago" : Math.round(m / 1440) + " days ago";
    return `<h2 class="sec">${open ? "Why not more" : "Why no trade"} <span class="count">· last hour</span></h2>
      <div class="card glass whycard" data-act="skips">${n ? `<div class="t2" style="margin-bottom:2px">${n} coin${n === 1 ? "" : "s"} skipped. Top reasons:</div>${skipCounts(s.last_hour, 3)}` : '<div class="t2">No coins reached the filters in the last hour. Nothing to skip, nothing to buy.</div>'}
        <div class="row" style="min-height:40px"><div class="tx"><div class="t2">${last ? `Last buy: ${esc(last.symbol || last.mint.slice(0, 4))}${last.src === "gmgn_trend" ? " (trending 1h)" : last.src === "gmgn_hot" ? " (hot list)" : ""} · ${ago}` : "No trades yet"}</div></div><span class="ter">All skips ›</span></div>
        ${scoutLine(s.scout)}</div>`;
  }
  function viewSkips() {
    const s = S.files["skips"];
    if (!s) return `<h1 class="title">Skips</h1>${s === undefined ? sk(200) : '<div class="empty"><b>No skip log yet</b>Every coin the bots look at but do not buy shows up here.</div>'}`;
    return `<h1 class="title">Skips</h1><div class="card" style="margin-bottom:12px"><div class="grp" style="margin:0 0 4px">Last hour</div>${skipCounts(s.last_hour, 8)}</div>
      <div class="card" style="margin-bottom:12px"><div class="grp" style="margin:0 0 4px">Tonight (since ${hm(s.night_start)})</div>${skipCounts(s.tonight, 12)}</div>
      <div class="grp">Recent skipped coins</div>${s.recent.length ? `<div class="list">${s.recent.map((r) => `<div class="row" data-act="skip" data-mint="${esc(r.mint)}"><div class="tx"><div class="t1">${sym(r.symbol, r.mint)} <span class="mut" style="font-size:13px">${esc(r.bot)}${r.mode === "starship" ? " · ✦" : ""}</span>${srcTag(r.src)}</div>
        <div class="t2">${esc(r.reasons.map((x) => x.text).slice(0, 2).join(" · "))} · ${hm(r.ts)}</div></div><span class="ter">›</span></div>`).join("")}</div>` : '<div class="empty">No coins skipped in the last 24 h</div>'}
      <div class="t2" style="padding:12px 4px">Kept ${s.keep_days} days · 🛡️ = rug-safety filter (kept strict)</div>`;
  }
  function viewSkip(mint) {
    const s = S.files["skips"], r = s && s.recent.find((x) => x.mint === mint);
    if (!r) return `<h1 class="title">Skip</h1><div class="empty">Not in the recent skip log</div>`;
    return `<h1 class="title">${sym(r.symbol, r.mint)}</h1><div class="card"><div class="grp" style="margin:0 0 4px">Skipped ${hm(r.ts)} by ${esc(r.bot)}${r.mode === "starship" ? " · ✦ Starship rules" : ""}</div>
      ${r.smart ? `<div class="row" style="min-height:40px"><div class="tx"><div class="t1" style="font-size:15px">🧠 Smart money</div><div class="t2">${r.smart} watchlist wallet${r.smart > 1 ? "s" : ""} bought this coin early</div></div></div>` : ""}
      ${r.reasons.map((x) => `<div class="row" style="min-height:44px"><div class="tx"><div class="t1" style="font-size:15px">✗ ${esc(x.label)}${x.rug ? ' <span class="tag">🛡️</span>' : ""}</div><div class="t2">${esc(x.text)}</div></div>
        <div class="rv">${x.value != null && x.threshold != null ? `${esc(fmtSkip(x.value, x.filter))} <span class="mut">${esc(x.op || "")} ${esc(fmtSkip(x.threshold, x.filter))}</span>` : ""}</div></div>`).join("")}</div>
      <div class="t2" style="padding:12px 4px;word-break:break-all">${esc(r.mint)}</div>${S.files["coin/" + mint] !== undefined || (S.ix && S.ix.files["coin/" + mint]) ? `<button class="loadmore" data-act="coin" data-mint="${esc(mint)}">Open coin</button>` : ""}`;
  }
  function fmtSkip(v, f) {
    if (f === "liquidity") return "$" + Math.round(v).toLocaleString();
    if (["top10", "h1_spike", "holders_growth", "dev_wallet", "lp_locked", "insiders", "liquidity_pulled"].includes(f)) return Math.round(v) + "%";
    if (f === "pool_age") return v.toFixed(1) + " min";
    return String(Math.round(v * 100) / 100);
  }
  function viewBots() {
    return `<h1 class="title">Bots</h1>${skipCard()}${BOT_ORDER.map((n) => {
      const b = bots()[n] || { name: n, title: n }, dec = S.files["bots/" + n];
      const locked = n === "risk" && b.locked;
      const rows = dec ? dec.rows : null;
      return `<div class="card" style="margin-bottom:12px">${botCard(b, true).replace(/^<div class="card bot" >/, '<div class="bot">')}
        <div class="row" style="padding:10px 0;min-height:52px"><div class="tx"><div class="t1">${locked ? "Locked · position open" : ({ running: "Running", stale: "Stale · last beat " + (b.age_s != null ? Math.round(b.age_s / 60) + "m ago" : "–"), degraded: "Degraded" + (b.detail ? " · " + esc(b.detail) : ""), paused: "Paused", off: "Off" }[b.status] || "Off")}</div><div class="t2">${locked ? "Risk can't be paused with a position open" : "Pause · via Telegram (STEP 11)"}</div></div>
          <span class="switch ${b.status === "running" || b.status === "stale" ? "on" : ""}" role="switch" aria-checked="${b.status === "running" || b.status === "stale"}" aria-disabled="true"></span></div>
        <div class="grp" style="margin:6px 0">Last 20 decisions</div>
        ${rows == null ? sk(44) : rows.length ? `<div class="list plain" style="background:var(--c2)">${rows.slice(0, 20).map((r) => `<div class="row" style="min-height:48px" data-act="${n === "analyst" || n === "scanner" ? "audit" : "coin"}" data-mint="${esc(r.mint)}">
          <div class="tx"><div class="t1" style="font-size:15px">${sym(r.symbol, r.mint)} <span class="${/kill|reject/.test(r.decision) ? "down" : "mut"}" style="font-size:13px">${esc(r.decision)}</span></div><div class="t2">${esc(r.reason || "")} · ${hm(r.ts)}</div></div>
          <div class="rv">${fomoA(r.link, undefined, r.mint)}</div></div>`).join("")}</div>` : '<div class="empty" style="background:var(--c2);padding:16px">No decisions yet tonight</div>'}
        <button class="loadmore" data-act="settings" data-grp="${n}">Settings</button></div>`;
    }).join("")}`;
  }

  // skipped coins in the Activity feed (skips.py): one compact row per coin (newest 30, last 24 h), from the "skips" file,
  // never from the activity pages, so trades stay on top and publish size stays small. Filter: All | Trades | Skips.
  function skipActRow(r) {
    const x = r.reasons[0] || {}, more = r.reasons.length > 1 ? ` +${r.reasons.length - 1}` : "";
    return `<div class="row" style="min-height:44px" data-act="skip" data-mint="${esc(r.mint)}"><div class="ic" style="color:#8e8e93;opacity:.7">·</div>
      <div class="tx"><div class="t1" style="font-size:15px">${sym(r.symbol, r.mint)} <span class="mut" style="font-size:13px">${esc(x.label || "")}${r.mode === "starship" ? " · ✦" : ""}${r.smart ? " · 🧠 smart money" : ""}</span>${srcTag(r.src)}</div>
      <div class="t2">${esc(x.text || "")}${more} · ${hm(r.ts)}</div></div><div class="rv"><span class="mut">Skipped</span></div></div>`;
  }
  // Trades tab (MEM-24): closed trades only, from replay/index (pnl_usd = the corrected realized P&L). All: |P&L| desc; Wins: best first; Losses: worst first.
  const trF = () => { const f = localStorage.getItem("desk.trf"); return f === "wins" || f === "losses" ? f : "all"; };
  const trEx = () => localStorage.getItem("desk.trx") === "1";
  const trSigned = (v) => (v >= 0 ? "+" : "-") + "$" + Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const trWhen = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
  const trDur = (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? h + "h " + m + "m" : m ? m + "m " + (s % 60) + "s" : s + "s"; };
  function viewTrades() {
    const a0 = S.files["activity/0"]; if (a0 && a0.rows && a0.rows[0]) localStorage.setItem("desk.seen", String(a0.rows[0].ts));
    if (localStorage.getItem("desk.actlog") === "1") return `<button class="back" data-act="actlog">${ICON.back}Trades</button>` + viewActivity();
    const ix = S.files["replay/index"];
    if (ix === undefined) return `<h1 class="title">Trades</h1>${sk(60)}${sk(60)}${sk(60)}`;
    const raw = ((ix && ix.trades) || []).filter((t) => t.t_close && t.pnl_usd != null && isFinite(t.pnl_usd));
    const hideMan = trEx(), all = hideMan ? raw.filter((t) => !isManual(t)) : raw;
    const f = trF(), wins = all.filter((t) => t.pnl_usd > 0), loss = all.filter((t) => t.pnl_usd < 0);
    const list = (f === "wins" ? wins : f === "losses" ? loss : all).slice().sort((a, b) => (b.t_close || b.t_open || 0) - (a.t_close || a.t_open || 0));   // newest first
    const net = all.reduce((x, t) => x + t.pnl_usd, 0), wr = all.length ? Math.round(100 * wins.length / all.length) : 0;
    const chip = (k, l, n) => `<button class="trchip${f === k ? " on" : ""}" data-act="trf" data-f="${k}">${l} <i>${n}</i></button>`;
    const row = (t) => { const up = t.pnl_usd >= 0, sy = t.symbol || String(t.mint || "").slice(0, 4);
      return `<div class="row trrow" data-act="coin" data-mint="${esc(t.mint)}"><div class="ic" style="color:${up ? "#3ddc8a" : "#ff5c7a"}">${esc(sy.slice(0, 1))}</div>
        <div class="tx"><div class="t1">${esc(sy)}${t.starship ? ` <span class="tag ss">${STAR}</span>` : ""}${reTag(t)}${manualBadge(t)}${srcTag(t.src)}${venueBadge(t)}</div><div class="t2">${trWhen.format(new Date(t.t_close * 1000))} · held ${trDur(t.t_close - t.t_open)} · ${money(t.size, 0)} in</div><div class="t2 trwhy">${esc(t.reason || "closed")}</div></div>
        <div class="rv"><b class="${up ? "up" : "down"}">${trSigned(t.pnl_usd)}</b><small class="${up ? "up" : "down"}">${t.pnl_pct != null ? (t.pnl_pct >= 0 ? "+" : "") + Math.round(t.pnl_pct) + "%" : ""}</small></div></div>`; };
    const body = list.length ? `<div class="list">${list.map(row).join("")}</div>` : `<div class="empty"><b>${all.length ? "None here yet" : "No closed trades yet"}</b>${all.length ? (f === "wins" ? "No winning trades in the last 7 days." : "No losing trades in the last 7 days.") : "Trades appear here when a position is closed with a realized win or loss."}</div>`;
    const open = ((S.state && S.state.positions) || []);
    const openBlock = open.length ? `<div class="tropen"><div class="grp">Open positions <span class="ter">· ${open.length}</span></div><div class="list">${open.map((p) => {
      const L = posLive(p);
      return `<div class="row" data-act="coin" data-mint="${esc(p.mint)}"><div class="ic">${sym(p.symbol, p.mint).slice(0, 1)}</div>
        <div class="tx"><div class="t1">${sym(p.symbol, p.mint)}${manualBadge(p)}${venueBadge(p)}</div><div class="t2">${money(p.size_usd)} in · now ${money(L.value)}</div></div>
        <div class="rv"><small class="${(L.chg || 0) >= 0 ? "up" : "down"}">${pct(L.chg, 1)}</small>${sellBtn(p)}</div></div>`;
    }).join("")}</div></div>` : "";
    const nMan = raw.filter(isManual).length;
    return `<h1 class="title">Trades</h1>${openBlock}<div class="trsum"><span>${all.length} closed · ${wr}% won${hideMan && nMan ? " · manual hidden" : ""}</span><b class="${net >= 0 ? "up" : "down"}">${all.length ? trSigned(net) : "–"}</b></div>
      <div class="trchips">${chip("all", "All", all.length)}${chip("wins", "Wins", wins.length)}${chip("losses", "Losses", loss.length)}${nMan ? `<button class="trchip trx${hideMan ? " on" : ""}" data-act="trx">Hide manual <i>${nMan}</i></button>` : ""}</div>${body}
      <button class="loadmore trlog" data-act="actlog">Full activity log</button>`;
  }
  // ---- Total balance card (MEM-26): the finished trades behind the balance, each one taps straight into its Replay
  const nightFmt = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Berlin", hour: "numeric", minute: "2-digit", hour12: true });
  // what the green/red change under the balance really measures (api.py _night_start_value): balance now minus the balance at the
  // first reading after the last night_start (22:00 desk time), or the $100 paper start cash if there is no reading yet
  function sinceNight() {
    const ch = S.files["chart/LIVE"] || S.files["chart/" + S.range] || S.files["chart/1D"] || {}, ns = ch.night_start, now = Date.now() / 1000;
    return ns && now - ns < 90000 ? "since " + nightFmt.format(new Date(ns * 1000)).replace(/\u202f/g, " ") : "since tonight's start";
  }
  function balTrades(chart) {
    const ix = S.files["replay/index"]; if (!ix || !ix.trades) return "";
    const t0 = chart && chart.points && chart.points.length ? chart.points[0][0] : 0;
    const all = ix.trades.filter((t) => t.t_close && t.pnl_usd != null && isFinite(t.pnl_usd) && t.t_close >= t0).sort((a, b) => b.t_close - a.t_close);
    const head = (n, net) => `<div class="hbth"><b>Trades behind this balance</b>${n ? `<span class="${net >= 0 ? "up" : "down"}">${n} · ${trSigned(net)}</span>` : ""}</div>`;
    if (!all.length) return `<div class="hbt">${head(0, 0)}<div class="hbtn">No finished trades in this view yet. Pick a longer range to see more.</div></div>`;
    const net = all.reduce((x, t) => x + t.pnl_usd, 0);
    const row = (t) => { const up = t.pnl_usd >= 0, sy = t.symbol || String(t.mint || "").slice(0, 4);
      return `<button class="hbtr" data-act="rpid" data-id="${t.id}" aria-label="Replay ${esc(sy)}"><span class="ic" style="color:${up ? "#3ddc8a" : "#ff5c7a"}">${esc(sy.slice(0, 1))}</span>
        <span class="tx"><span class="t1">${esc(sy)}${t.starship ? ` <span class="tag ss">${STAR}</span>` : ""}${reTag(t)}${manualBadge(t)}${srcTag(t.src)}${venueBadge(t)}</span><span class="t2">${trWhen.format(new Date(t.t_close * 1000))} · held ${trDur(t.t_close - t.t_open)}</span></span>
        <span class="rv"><b class="${up ? "up" : "down"}">${trSigned(t.pnl_usd)}</b><small class="go">Replay ›</small></span></button>`; };
    return `<div class="hbt">${head(all.length, net)}<div class="hbtl">${all.slice(0, 5).map(row).join("")}</div>
      <div class="hbtf"><button data-act="replay">See the whole night</button><button data-act="tab" data-tab="activity">${all.length > 5 ? `All ${all.length} trades ›` : "Trades tab ›"}</button></div></div>`;
  }
  function viewActivity() {
    const pages = []; for (let i = 0; i < 10 && S.files["activity/" + i]; i++) pages.push(S.files["activity/" + i]);
    const rows = pages.flatMap((p) => p.rows), more = pages.length && pages[pages.length - 1].next_before;
    if (!S.files["activity/0"]) return `<h1 class="title">Activity</h1>${sk(60)}${sk(60)}${sk(60)}`;
    localStorage.setItem("desk.seen", String(rows[0] ? rows[0].ts : Date.now() / 1000));
    const f = localStorage.getItem("desk.actf") || "all", sks = (S.files["skips"] && S.files["skips"].recent) || [];
    const open = localStorage.getItem("desk.skopen") === "1";
    const chip = (k, l) => `<button class="loadmore" style="display:inline-block;width:auto;margin:0 6px 10px 0;padding:6px 14px;${f === k ? "font-weight:700;outline:2px solid currentColor" : "opacity:.7"}" data-act="actf" data-f="${k}">${l}</button>`;
    const chips = `<div>${chip("all", "All")}${chip("trades", "Trades")}${chip("skips", "Skips" + (sks.length ? " " + sks.length : ""))}</div>`;
    const trades = rows.length ? `<div class="list">${rows.map(actRow).join("")}</div>${more ? `<button class="loadmore" data-act="more">Load more</button>` : ""}`
      : '<div class="empty"><b>No trades yet tonight</b>Bought, sold, stopped and Analyst-rejected coins show up here.</div>';
    const skl = (n) => sks.length ? `<div class="list">${sks.slice(0, n).map(skipActRow).join("")}</div>` : '<div class="empty">No coins skipped in the last 24 h</div>';
    let body;
    if (f === "trades") body = trades;
    else if (f === "skips") body = skl(sks.length);
    else body = `${trades}<div class="grp" style="margin-top:14px" data-act="skopen">🔎 Skipped coins ${sks.length ? "· " + sks.length : ""} <span class="ter">${open ? "▾" : "▸"}</span></div>${open ? skl(sks.length) : sks.length ? skl(3) + (sks.length > 3 ? `<button class="loadmore" data-act="skopen">Show all ${sks.length}</button>` : "") : skl(0)}`;
    return `<h1 class="title">Activity</h1>${chips}${body}`;
  }

  function viewCoin(mint) {
    const c = S.files["coin/" + mint];
    if (c === undefined) return backBar("Back") + sk(34, "60%") + sk(20, "40%", 8) + sk(48, "50%", 12, 16) + sk(220) + `<div class="stats">${sk(52, "auto", 14, 0).repeat(3)}</div>`;
    if (c === null) return viewCoinLookup(mint);
    const p = c.position, CL = coinLive(Object.assign({ mint }, c)), since = CL.since;
    return `${backBar("Back")}
      <div class="coinhead"><div class="nm">${esc(c.name || c.symbol)}</div>${paperPill()}</div>
      <div class="sub">${sym(c.symbol, mint)} · ${esc(c.chain)} · ${age(c.created_at)} <span class="shield">${ICON.shield}${esc(c.shield)}</span><span class="lvchip off" data-lvchip></span></div>
      <div class="price" id="cprice">${priceFmt(CL.price)}</div>
      ${since != null ? `<div class="today" id="ctoday"><span class="${since >= 0 ? "up" : "down"}">${since >= 0 ? "▲" : "▼"} ${Math.abs(since).toFixed(2)}% since entry</span></div>` : `<div class="today mut" style="font-size:15px">Price ${c.price_ts ? "at " + hm(c.price_ts) : "–"}</div>`}
      <div class="chartbox" style="height:220px;margin-top:10px"><canvas id="cchart"></canvas>${(c.candles || []).length ? "" : '<div class="chartnote">No price data yet</div>'}</div>
      <div class="stats"><div><span>Market cap</span><b>${compact(c.market_cap_usd)}</b></div><div><span>Liquidity</span><b>${compact(c.liquidity_usd)}</b></div><div><span>Holders</span><b>${c.holders != null ? c.holders.toLocaleString() : "–"}</b></div></div>
      ${p ? `<div class="card poscard"><div class="tx" style="flex:1"><div class="t1">Your position · ${money(p.size_usd)} in · Executor</div><div class="t2 mut" style="font-size:13px;margin-top:3px"><span id="cpval">now ${money(CL.live && p.tokens != null ? p.tokens * CL.price : p.value_usd)}</span> · stop ${priceFmt(c.exit_line)}</div></div></div>` : `<div class="card poscard"><span class="mut">No open position</span></div>`}
      <div class="btns">${coinHref(c.link, mint) ? `<a class="btn" href="${esc(coinHref(c.link, mint))}" target="_blank" rel="noopener noreferrer">Open on ${venueName()}</a>` : ""}
        ${p ? (canSellPos(Object.assign({ symbol: c.symbol }, p)) ? `<button class="btn red" data-act="sell" data-mint="${esc(mint)}" data-sym="${esc(c.symbol || "")}">Sell…</button>` : "")
            : canCtl() && String(c.chain || "solana").toLowerCase() === "solana" ? `<button class="btn primary" data-act="buy" data-mint="${esc(mint)}" data-sym="${esc(c.symbol || "")}">Buy…</button>` : ""}</div>
      <div class="btns" style="margin-top:8px"><button class="btn" data-act="audit" data-mint="${esc(mint)}">Audit</button>${hasReplay(mint) ? `<button class="btn" data-act="rptrade" data-mint="${esc(mint)}">Replay trade</button>` : ""}${canCtl() ? `<button class="btn" data-act="why" data-mint="${esc(mint)}">Why? (Analyst)</button>` : ""}</div>
      <div id="whybox"></div>`;
  }

  function viewCoinLookup(mint) {
    const p = openPos(mint) || ((S.state && S.state.positions) || []).find((x) => x.mint === mint) || null;
    const lk = lookupRow(mint);
    kickLookup(mint);
    if (!lk && (S.lookupBusy && S.lookupBusy[mint]) && canCtl()) {
      return backBar("Back") + `<div class="coinhead"><div class="nm">${esc((p && p.symbol) || mint.slice(0, 8))}</div>${paperPill()}</div>`
        + sk(20, "40%", 8) + sk(48, "50%", 12, 16) + `<div class="stats">${sk(52, "auto", 14, 0).repeat(3)}</div>`
        + `<div class="ro">Looking up this mint on DexScreener…</div>`;
    }
    const name = (lk && !lk.missing && (lk.name || lk.symbol)) || (p && p.symbol) || mint.slice(0, 8);
    const sy = (lk && lk.symbol) || (p && p.symbol);
    const px = (lk && lk.price_usd) || (p && p.price);
    const CL = coinLive({ mint, price: px, position: p });
    const link = (lk && lk.link) || (p && p.link);
    const missing = !lk || lk.missing;
    return `${backBar("Back")}
      <div class="coinhead"><div class="nm">${esc(name)}</div>${paperPill()}</div>
      <div class="sub">${sym(sy, mint)} · Solana${lk && lk.pool_age_min != null ? " · pool " + ageS(lk.pool_age_min) : ""} · DexScreener lookup</div>
      <div class="price">${px != null ? priceFmt(px) : "–"}</div>
      ${missing ? `<div class="empty"><b>${canCtl() ? "No DexScreener quote yet" : "Not in tonight's published list"}</b>You can still open the venue or trade this mint.</div>` : ""}
      <div class="stats"><div><span>Price</span><b>${usdS(lk && lk.price_usd)}</b></div><div><span>Liquidity</span><b>${usdS(lk && lk.liquidity_usd)}</b></div><div><span>24h volume</span><b>${usdS(lk && lk.volume_h24)}</b></div></div>
      ${p ? `<div class="card poscard"><div class="tx" style="flex:1"><div class="t1">Your position · ${money(p.size_usd)} in · Executor</div><div class="t2 mut" style="font-size:13px;margin-top:3px">${esc(riskPlv(p, posLive(p)) || ("now " + money(CL.live && p.tokens != null && px ? p.tokens * px : p.value_usd)))}</div></div></div>` : `<div class="card poscard"><span class="mut">No open position</span></div>`}
      <div class="btns">${coinHref(link, mint) || jupUrl(mint) ? `<a class="btn" href="${esc(coinHref(link, mint) || jupUrl(mint))}" target="_blank" rel="noopener noreferrer">Open on ${venueName()}</a>` : ""}
        ${p ? (canSellPos(Object.assign({ symbol: sy }, p)) ? `<button class="btn red" data-act="sell" data-mint="${esc(mint)}" data-sym="${esc(sy || "")}">Sell…</button>` : "")
            : canCtl() ? `<button class="btn primary" data-act="buy" data-mint="${esc(mint)}" data-sym="${esc(sy || "")}">Buy…</button>` : ""}</div>`;
  }

  function viewAudit(mint) {
    const a = S.files["audit/" + mint];
    if (a === undefined) return backBar("Back") + sk(34, "60%") + Array.from({ length: 8 }, () => sk(56, "100%", 14, 8)).join("");
    if (a === null) return backBar("Back") + `<div class="empty"><b>No audit for this coin</b>Scanner cut it before Analyst took it apart.</div>${S.files["coin/" + mint] ? `<button class="loadmore" data-act="coin" data-mint="${esc(mint)}">Open coin</button>` : ""}`;
    const s = a.score, ls = a.layers || [];
    const passed = ls.filter((l) => l.pass === 1).length;
    return `${backBar("Back")}
      <div class="coinhead"><div class="nm">${esc(a.name || a.symbol)}</div>${paperPill()}</div>
      <div class="sub">${sym(a.symbol, mint)} · Solana <span class="shield">${ICON.shield}${passed}/8</span> ${fomoA(a.link, undefined, mint)}</div>
      <div class="score">${Charts.ring(s && s.score, 70)}<div><div class="t1" style="font-size:17px;font-weight:600">${s ? (s.pass ? "Passed" : "Rejected") : "Not scored"}</div><div class="mut" style="font-size:14px;margin-top:4px">${esc((s && s.reason) || (s ? "" : "a red layer stops it before the score"))}</div></div></div>
      <div class="discs">${ls.map((l, i) => `<div class="disc"><span class="beam" style="animation-delay:${i * 0.35}s"></span>
        <span class="d" data-st="${l.pass === 1 ? "ok" : l.pass === 0 ? "no" : "na"}" style="transition-delay:${i * 0.35 + 0.3}s">${l.layer}</span>
        <span class="nm">${esc(l.name)}</span><span class="val ${l.pass === 0 ? "down" : l.pass === 1 ? "" : "ter"}">${esc(l.value_text)}</span></div>`).join("")}</div>
      <div class="social">${esc(a.social_line || "Social: off")}${a.smart_line ? " · 🧠 " + esc(a.smart_line) : ""}</div>`;
  }

  // ---- VIEWER mode Account: read only. No mode switch, no controls, no settings, no Dustin notification prefs; only this
  // phone's own trade alerts (buy / sell / take profit / stop / Starship), which go away when the link is revoked.
  function viewViewerAccount() {
    const st = S.state || {}, v = S.vw || {};
    const pushRow = pushEnv() !== "ok" ? `<div class="row"><div class="tx"><div class="t1">Trade alerts</div><div class="t2">${pushEnv() === "a2hs" ? "On iPhone: Share → Add to Home Screen, open it from the icon, then turn alerts on here." : "This browser can't show push notifications."}</div></div></div>`
      : `<div class="row"><div class="tx"><div class="t1">Trade alerts on this phone</div><div class="t2">${v.sub ? "On: buys, sells, take profits, stops" : "Off · buys, sells, take profits and stops only"}</div></div>
          <button class="sw ${v.sub ? "on" : ""}" data-act="vpush" aria-pressed="${!!v.sub}" aria-label="Trade alerts"><i></i></button></div>`;
    return `<h1 class="title">Account</h1>
      <div class="vonly glass"><div class="t1">👀 VIEW ONLY</div><div class="t2">You're watching Devout Keeper with a read-only link: balance, charts, replay, positions, history and bot activity. No controls, no settings, nothing here can trade.</div></div>
      <div class="grp">Desk</div><div class="list plain">
        <div class="row"><div class="tx"><div class="t1">Mode</div><div class="t2">${esc(st.mode || "–")}${st.mode === "LIVE" ? " · real money" : ""}</div></div></div>
        <div class="row"><div class="tx"><div class="t1">${jupOn(st) ? "USDC · Jupiter Ultra" : "Cash"}</div><div class="t2">${money(jupOn(st) && !jupBal(st) ? (st.jupiter || {}).usdc : st.cash)}</div></div></div></div>
      <div class="grp">Notifications</div><div class="list plain">${pushRow}</div><div class="ro p2msg" id="vmsg"></div>
      <div class="grp">Guide</div><div class="list plain"><button class="row" data-act="guide" style="width:100%;text-align:left"><div class="tx"><div class="t1">Devout Keeper — how it works</div><div class="t2">The 5 bots, safety rules and Starship, in plain English</div></div><span class="ter">›</span></button></div>
      <div class="ter" style="font-size:12px;text-align:center;margin:20px 0">Last update ${hm(S.lastIxT)} · view only</div>`;
  }
  async function vFetch(path, body) {
    const tok = await DeskCrypto.viewerApiToken(S.vk || "");
    const ac = new AbortController(), tm = setTimeout(() => ac.abort(), 12000);
    try {
      const r = await fetch(API + path, { method: "POST", mode: "cors", cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", signal: ac.signal,
        headers: { Authorization: "Viewer " + tok, "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
      let j = {}; try { j = await r.json(); } catch {} return { status: r.status, j };
    } catch { return { status: 0, j: {} }; } finally { clearTimeout(tm); }
  }
  async function viewerHello() {
    const r = await vFetch("/api/viewer/hello", {}); S.vw = Object.assign(S.vw || {}, { key: r.j.vapid_public_key, revoked: r.status === 401 });
    try { const sub = await localSub(); S.vw.sub = !!(sub && localStorage.getItem("desk.vsub") === sub.endpoint); } catch {}
    if (S.tab === "account") render(true);
  }
  async function viewerPush() {
    const vm = (t) => { const m = $("#vmsg"); if (m) m.textContent = t; };
    if (!S.vw || !S.vw.key) { await viewerHello(); if (!S.vw.key) return vm(S.vw.revoked ? "This viewer link was turned off." : "Can't reach the desk right now."); }
    if (S.vw.sub) {
      const sub = await localSub(); const ep = sub && sub.endpoint; if (sub) { try { await sub.unsubscribe(); } catch {} }
      if (ep) await vFetch("/api/viewer/unsubscribe", { endpoint: ep }); localStorage.removeItem("desk.vsub"); S.vw.sub = false; render(true); return vm("Trade alerts are off on this phone.");
    }
    let perm; try { perm = PF() ? await PF().requestPermission() : await Notification.requestPermission(); } catch { perm = "default"; }
    if (perm !== "granted") return vm("Not allowed. Tap again and choose Allow.");
    let sub; try { const reg = await swReg(); sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(S.vw.key) })); }
    catch (e) { return vm("This phone couldn't turn alerts on (" + (e.name || "error") + ")."); }
    const j = sub.toJSON ? sub.toJSON() : sub, r = await vFetch("/api/viewer/subscribe", { subscription: j });
    if (r.status !== 200) return vm(r.status === 401 ? "This viewer link was turned off." : (r.j.message || "The desk said no."));
    localStorage.setItem("desk.vsub", j.endpoint); S.vw.sub = true; haptic("success"); render(true); vm("Trade alerts are on: buys, sells, take profits, stops.");
  }

  // ---------- Paper arb (standalone /home/bot/arb): read-only snapshot from the published bundle or /api/status ----------
  function arbData() {
    const live = S.ctl && S.ctl.st === "ok" && S.ctl.s && S.ctl.s.arb;
    if (live && typeof live === "object" && live.available !== false) return live;
    const f = S.files["arb"];
    if (f && typeof f === "object" && f.available !== false) return f;
    return live || f || null;
  }
  function arbEdge(v, d) { if (v == null || isNaN(v)) return "–"; const n = Number(v); const abs = Math.abs(n); const s = (n >= 0 ? "+" : "-") + "$" + abs.toLocaleString("en-US", { minimumFractionDigits: d || 4, maximumFractionDigits: d || 4 }); return s; }
  function arbBps(v) { if (v == null || isNaN(v)) return "–"; const n = Number(v); return (n >= 0 ? "+" : "") + n.toFixed(1) + " bps"; }
  function arbDur(s) { if (s == null || isNaN(s)) return "–"; s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? h + "h " + m + "m" : m ? m + "m" : s + "s"; }
  function arbState(a) {
    if (!a || a.available === false) return { lab: "Waiting", cls: "mut", sub: "No snapshot yet" };
    if (a.kill_switch) return { lab: "Killed", cls: "bad", sub: a.kill_reason || "kill switch" };
    if (a.stop_reason === "daily_loss_cap") return { lab: "Loss cap", cls: "bad", sub: "Daily paper loss cap hit" };
    if (a.paused) return { lab: "Paused", cls: "warn", sub: a.kill_reason || "paused" };
    if (a.running) return { lab: "Running", cls: "ok", sub: a.paper_only === false ? "paper_only off" : "paper only" };
    return { lab: "Down", cls: "bad", sub: "No recent tick" };
  }
  function arbHomeCard() {
    const a = arbData(), st = arbState(a), pnl = (a && a.pnl) || {};
    const line = !a || a.available === false
      ? "Paper-only module · waiting for the first status tick"
      : `${st.lab} · today ${arbEdge(pnl.today_usd, 4)} · ${pnl.total_n ?? 0} paper trade${pnl.total_n === 1 ? "" : "s"} · last tick ${hm(a.last_tick_ts)}`;
    return `<section class="a-arb"><div class="card glass" data-act="tab" data-tab="arb" style="margin:0 0 16px"><div class="row" style="min-height:48px"><div class="tx"><div class="t1">Paper arb <span class="pill ${st.cls}">${esc(st.lab)}</span></div><div class="t2">${esc(line)}</div></div><span class="ter">›</span></div></div></section>`;
  }
  function arbAccountLine() {
    const a = arbData(), st = arbState(a), pnl = (a && a.pnl) || {};
    return a && a.available !== false ? `${st.lab} · today ${arbEdge(pnl.today_usd, 4)}` : "Paper-only module · status";
  }
  function arbDurMs(ms) {
    if (ms == null || isNaN(Number(ms))) return "";
    const n = Number(ms);
    if (n < 1000) return Math.round(n) + "ms";
    const s = n / 1000;
    return (s < 10 ? s.toFixed(1) : s < 60 ? s.toFixed(0) : s.toFixed(0)) + "s";
  }
  function arbPx(v) {
    if (v == null || isNaN(Number(v))) return "–";
    const n = Number(v);
    if (n >= 1) return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
    if (n <= 0) return "$" + n.toFixed(4);
    const z = Math.max(0, -Math.floor(Math.log10(n)) - 1);
    return "$" + n.toFixed(Math.min(8, z + 4));
  }

  function arbLandLine(a) {
    const land = (a && a.land) || {};
    const bits = [];
    bits.push(land.state === "LIVE ON" ? "LIVE ON" : "LIVE OFF");
    if (land.dry_run) bits.push("dry-run");
    if (land.sim_n) bits.push("sim " + (land.sim_pass_rate != null ? Math.round(land.sim_pass_rate * 100) + "%" : "n/a") + " of " + land.sim_n);
    if (land.would_land != null) bits.push("would-land " + land.would_land);
    if (land.wallet_short) bits.push("wallet " + land.wallet_short);
    else if (land.wallet_pubkey_set) bits.push("wallet set");
    else bits.push("no arb wallet");
    return bits.join(" · ");
  }
  function arbChainLine(a) {
    const ch = (a && a.chain) || {};
    if (!ch || ch.enabled === false) return "";
    const bits = [];
    bits.push(ch.rpc_ok ? "chain" : "chain (rpc off)");
    if (ch.scans_per_sec != null && !isNaN(Number(ch.scans_per_sec))) bits.push(Number(ch.scans_per_sec).toFixed(Number(ch.scans_per_sec) < 10 ? 1 : 0) + " scans/s");
    if (ch.candidates_per_hour != null && !isNaN(Number(ch.candidates_per_hour))) bits.push(Number(ch.candidates_per_hour).toFixed(Number(ch.candidates_per_hour) < 10 ? 1 : 0) + " cand/hr");
    if (ch.confirmed_per_hour != null && !isNaN(Number(ch.confirmed_per_hour))) bits.push(Number(ch.confirmed_per_hour).toFixed(Number(ch.confirmed_per_hour) < 10 ? 1 : 0) + " confirmed/hr");
    if (ch.pools != null) bits.push(ch.pools + " pools");
    const venues = ch.venues || {};
    const on = Object.keys(venues).filter(k => venues[k] && venues[k].enabled);
    if (on.length) bits.push("venues " + on.map(k => k.replace("orca_","").replace("raydium_","").replace("meteora_","")).join(","));
    else if (venues && Object.keys(venues).length) bits.push("venues pending");
    const q = (a && a.quote) || {};
    if (q.meme_share != null && !isNaN(Number(q.meme_share))) bits.push(Math.round(Number(q.meme_share) * 100) + "% meme quotes");
    if (q.meme_fills != null) bits.push(q.meme_fills + " meme fills");
    if (q.meme_pnl_usd != null && !isNaN(Number(q.meme_pnl_usd))) bits.push((Number(q.meme_pnl_usd) >= 0 ? "+" : "") + Number(q.meme_pnl_usd).toFixed(2) + " meme");
    return bits.join(" · ");
  }
  function viewArb() {
    const a = arbData(), st = arbState(a);
    if (!a || a.available === false) {
      return `<h1 class="title">Arb</h1><div class="empty glass"><b>Waiting for paper-arb status</b>The module is separate from the desk. Status shows up here once a tick is published (or when this phone is linked to the desk).</div>`;
    }
    const pnl = a.pnl || {}, cap = a.loss_cap || {}, br = a.bankroll || {}, th = a.throughput || {};
    const snapTrades = Array.isArray(a.trades) ? a.trades : [];
    const list = (Array.isArray(S.arbList) && S.arbList.length) ? S.arbList : snapTrades;
    const paper = (br && br.paper_usd != null) ? br.paper_usd : null;
    const start = (br && br.start_usd != null) ? br.start_usd : null;
    const runPnl = (br && br.run_pnl_usd != null) ? br.run_pnl_usd : pnl.total_usd;
    const today = pnl.today_usd;
    const big = paper != null ? paper : runPnl;
    const totalN = pnl.total_n, todayN = pnl.today_n;
    const avgD = arbDurMs(th.avg_duration_ms);
    const perH = th.per_hour;
    const tmin = th.target_min_per_hour, tmax = th.target_max_per_hour;
    const thru = (perH == null || isNaN(Number(perH)))
      ? ""
      : `${Number(perH).toFixed(Number(perH) < 10 ? 1 : 0)}/hr vs ${tmin != null ? tmin : 300}–${tmax != null ? tmax : 2300} target`;
    const killBtn = canCtl() ? (S.arbArm
      ? `<button class="btn ${a.kill_switch ? "primary" : "red"}" data-act="arbkill" data-on="${a.kill_switch ? "0" : "1"}" style="width:auto;margin-top:10px;padding:8px 14px;font-size:13px">${a.kill_switch ? "Confirm: resume" : "Confirm: pause"}</button>`
      : `<button class="btn" data-act="arbkill" data-on="${a.kill_switch ? "0" : "1"}" style="width:auto;margin-top:10px;padding:8px 14px;font-size:13px">${a.kill_switch ? "Resume" : "Pause"}</button>`) : "";
    const more = (S.arbMore || (list.length >= 20 && snapTrades.length >= 20))
      ? `<button class="btn" data-act="arbmore" style="width:100%;margin-top:8px" ${S.arbLoading ? "disabled" : ""}>${S.arbLoading ? "Loading…" : "Load more"}</button>`
      : (list.length ? "" : "");
    const rows = list.filter((r) => r && r.status !== "near_miss" && r.status !== "gross_only" && r.status !== "sim_fast");
    const body = rows.length
      ? `<div class="tlist glass" id="arbtlist">${rows.map(arbTradeRow).join("")}</div>${more}`
      : `<div class="empty glass"><b>No paper trades yet</b>A trade shows up here when after-cost net is ≥ 0. That same number is the money count above.</div>`;
    const started = start != null ? `Started ${money(start, 2)}${br.reset_ts ? " at " + hms(br.reset_ts) : ""}` : "";
    return `<h1 class="title">Arb</h1>
      <div class="arbview">
        <style>
          .arb-money{text-align:center;padding:22px 16px 16px}
          .arb-money .big{font-size:40px;font-weight:750;letter-spacing:-0.03em;line-height:1.1;font-variant-numeric:tabular-nums}
          .arb-money .sub{margin-top:8px;font-size:15px}
          .arb-money .meta{margin-top:6px;font-size:13px}
          .arb-flash-up{animation:arbFlashUp 0.8s ease}
          .arb-flash-dn{animation:arbFlashDn 0.8s ease}
          @keyframes arbFlashUp{0%{background:rgba(50,200,120,.35)}100%{background:transparent}}
          @keyframes arbFlashDn{0%{background:rgba(220,60,80,.3)}100%{background:transparent}}
          @media (prefers-reduced-motion:reduce){.arb-flash-up,.arb-flash-dn{animation:none}}
          .arb-row{cursor:pointer}
          .arb-x{display:none;padding:0 16px 10px;font-size:12px}
          .arb-row.open .arb-x{display:block}
        </style>
        <section class="hero glass arb-money" id="arbmoney">
          <div class="hlab">Paper arb <span class="pill ${st.cls}">${esc(st.lab)}</span>${a.paper_only !== false ? ' <span class="pill">paper only</span>' : ""}</div>
          <div id="arbtotal" class="big ${(big || 0) >= 0 ? "up" : "down"}" data-v="${big == null ? "" : String(big)}">${paper != null ? money(paper, 2) : arbEdge(big, 4)}</div>
          <div class="sub">Paper balance · P&amp;L this run <span id="arbrun" class="${(runPnl || 0) >= 0 ? "up" : "down"}">${arbEdge(runPnl, 4)}</span> · today <span id="arbtoday" class="${(today || 0) >= 0 ? "up" : "down"}">${arbEdge(today, 4)}</span></div>
          <div class="meta mut" id="arbmeta">${started}${started && thru ? " · " : ""}${esc(thru)}${avgD ? " · avg " + avgD : ""}${todayN != null ? " · " + todayN + " today" : ""}</div>
          <div class="meta mut">${arbWalletLine(br)}</div>
          <div class="meta mut" id="arbchain">${esc(arbChainLine(a))}</div>
          <div class="meta mut" id="arbland">${esc(arbLandLine(a))}</div>
        </section>
        <h2 class="sec">Trades <span class="count">· official fills, newest first</span></h2>
        ${body}
        <div style="text-align:center">${killBtn}</div>
        <div class="ter" style="font-size:12px;text-align:center;margin:16px 0 8px">Paper balance is start + after-cost official fills of this run — not the real wallet. Tap a row for venues. Not live arb.</div>
      </div>`;
  }
  function arbTradeRow(r) {
    if (!r) return "";
    const meme = (r.group === "meme") ? ' <span class="pill">meme</span>' : "";
    const lane = (r.lane === "chain") ? ' <span class="pill">chain</span>' : "";
    const dur = arbDurMs(r.duration_ms);
    const en = r.entry || {}, ex = r.exit || {};
    const legs = (en.in_usd != null || ex.out_usd != null)
      ? `ENTRY ${money(en.in_usd, 2)} @ ${arbPx(en.price)} → EXIT ${money(ex.out_usd, 2)} @ ${arbPx(ex.price)}`
      : "";
    const open = String(S.arbOpenId || "") === String(r.id == null ? "" : r.id);
    const more = `Venues ${esc(en.venue || r.buy_venue || "–")} → ${esc(ex.venue || r.sell_venue || "–")}${dur ? " · quote " + dur : ""}${r.quote_ms != null && r.quote_ms !== r.duration_ms ? " · quote " + arbDurMs(r.quote_ms) : ""}${en.out_amt != null ? " · bought " + Number(en.out_amt).toPrecision(6) : ""}${ex.in_amt != null ? " · sold " + Number(ex.in_amt).toPrecision(6) : ""}${(en.tx_sig || r.tx_sig) ? " · entry tx " + esc(String(en.tx_sig || r.tx_sig).slice(0, 8)) + "…" : ""}${ex.tx_sig ? " · exit tx " + esc(String(ex.tx_sig).slice(0, 8)) + "…" : ""}`;
    return `<div class="row arb-row${open ? " open" : ""}" style="min-height:56px;flex-wrap:wrap" data-act="arbrow" data-arbid="${esc(r.id == null ? "" : String(r.id))}"><div class="tx"><div class="t1">${esc(r.pair || "?")}${meme}${lane}${dur ? ' <span class="mut" style="font-size:13px">· ' + dur + "</span>" : ""}</div><div class="t2">${hms(r.ts)} · ${money(r.size_usd)}${legs ? " · " + legs : ""}</div></div><div class="rv"><span class="${(r.net_usd || 0) >= 0 ? "up" : "down"}">${arbEdge(r.net_usd, 4)}</span></div><div class="arb-x mut t2">${more}</div></div>`;
  }
  function arbWalletLine(br) {
    try {
      br = br || ((arbData() || {}).bankroll) || {};
      const snap = br.wallet_usd_at_start != null ? br.wallet_usd_at_start : br.start_usd;
      const pk = br.wallet_pubkey ? String(br.wallet_pubkey).slice(0, 4) + "…" + String(br.wallet_pubkey).slice(-4) : "";
      if (snap != null && !isNaN(Number(snap))) {
        return `Real wallet at start ${money(Number(snap), 2)}${pk ? " · " + pk : ""} (not this paper balance)`;
      }
      const ac = S.files && S.files.account;
      const s = S.ctl && S.ctl.s;
      const v = (ac && (ac.equity_usd ?? ac.balance_usd ?? ac.cash_usd ?? ac.equity ?? ac.balance))
        ?? (s && (s.wallet_usd ?? s.balance_usd ?? s.equity_usd));
      if (v == null || isNaN(Number(v))) return "";
      return `Shared wallet ${money(Number(v))} (not this paper balance)`;
    } catch (e) { return ""; }
  }

  async function arbKillToggle(on) {
    if (!canCtl() || S.viewer) return;
    if (!S.arbArm) { S.arbArm = true; render(true); return; }
    S.arbArm = false;
    const r = await api("/api/arb_kill", { on: !!on }, 15000);
    if (r.status === 200 && r.j && r.j.ok) {
      S.ctl.s = S.ctl.s || {};
      if (r.j.arb) S.ctl.s.arb = r.j.arb;
      toast(on ? "Paper arb paused" : "Paper arb resumed");
    } else toast(apiErr(r));
    render(true);
  }

  function arbFetch(kind, body) {
    if (S.viewer) return vFetch("/api/viewer/arb_" + kind, body || {});
    if (kind === "status" && !body) return api("/api/arb_status");
    return api("/api/arb_" + kind, body || {});
  }
  function arbMerge(rows) {
    const cur = Array.isArray(S.arbList) ? S.arbList.slice() : [];
    const seen = new Set(cur.map((r) => r && r.id).filter((x) => x != null));
    const incoming = (rows || []).filter((r) => r && r.status !== "near_miss" && r.status !== "gross_only" && r.status !== "sim_fast");
    for (const r of incoming) {
      if (r.id == null || !seen.has(r.id)) { cur.push(r); if (r.id != null) seen.add(r.id); }
    }
    cur.sort((a, b) => (b.id || 0) - (a.id || 0) || (b.ts || 0) - (a.ts || 0));
    S.arbList = cur;
  }
  async function arbKick() {
    if (S.arbKickBusy) return;
    S.arbKickBusy = true;
    try {
      if (S.viewer || ctlAuth()) {
        const r = await arbFetch("status");
        if (r && r.status === 200 && r.j && r.j.arb) {
          S.ctl = S.ctl || {}; S.ctl.s = S.ctl.s || {}; S.ctl.st = S.ctl.st || (S.viewer ? "ok" : S.ctl.st);
          if (r.j.arb) S.ctl.s.arb = r.j.arb;
          arbMerge(r.j.arb.trades);
        }
        if (!S.arbList || !S.arbList.length) {
          const t = await arbFetch("trades", { limit: 50 });
          if (t && t.status === 200 && t.j && Array.isArray(t.j.rows)) {
            arbMerge(t.j.rows);
            S.arbMore = !!t.j.has_more;
            S.arbBefore = t.j.next_before_id;
          }
        }
      }
    } catch (e) {}
    finally { S.arbKickBusy = false; if (S.tab === "arb") render(true); }
  }
  async function arbMore() {
    if (S.arbLoading) return;
    S.arbLoading = true; render(true);
    try {
      const t = await arbFetch("trades", { limit: 50, before_id: S.arbBefore || null });
      if (t && t.status === 200 && t.j && Array.isArray(t.j.rows)) {
        arbMerge(t.j.rows);
        S.arbMore = !!t.j.has_more;
        S.arbBefore = t.j.next_before_id;
      }
    } catch (e) {}
    S.arbLoading = false; render(true);
  }
  function arbPaintMoney(a, prevPnl, prevBr) {
    const el = document.getElementById("arbtotal");
    if (!el || !a) return;
    const br = a.bankroll || {}, pnl = a.pnl || {}, th = a.throughput || {};
    const paper = br.paper_usd, runPnl = br.run_pnl_usd != null ? br.run_pnl_usd : pnl.total_usd;
    const big = paper != null ? paper : runPnl;
    const was = (prevBr && prevBr.paper_usd != null) ? prevBr.paper_usd : (prevPnl && prevPnl.total_usd);
    el.textContent = paper != null ? money(paper, 2) : arbEdge(big, 4);
    el.classList.remove("up", "down", "arb-flash-up", "arb-flash-dn");
    el.classList.add((big || 0) >= 0 ? "up" : "down");
    if (was != null && big != null && Number(big) !== Number(was)) {
      el.classList.add(Number(big) > Number(was) ? "arb-flash-up" : "arb-flash-dn");
    }
    const td = document.getElementById("arbtoday");
    if (td) {
      td.textContent = arbEdge(pnl.today_usd, 4);
      td.classList.remove("up", "down");
      td.classList.add((pnl.today_usd || 0) >= 0 ? "up" : "down");
    }
    const rn = document.getElementById("arbrun");
    if (rn) {
      rn.textContent = arbEdge(runPnl, 4);
      rn.classList.remove("up", "down");
      rn.classList.add((runPnl || 0) >= 0 ? "up" : "down");
    }
    const meta = document.getElementById("arbmeta");
    if (meta) {
      const start = br.start_usd;
      const started = start != null ? ("Started " + money(start, 2) + (br.reset_ts ? " at " + hms(br.reset_ts) : "")) : "";
      const perH = th.per_hour, tmin = th.target_min_per_hour, tmax = th.target_max_per_hour;
      const thru = (perH == null || isNaN(Number(perH))) ? "" : (Number(perH).toFixed(Number(perH) < 10 ? 1 : 0) + "/hr vs " + (tmin != null ? tmin : 300) + "–" + (tmax != null ? tmax : 2300) + " target");
      const avgD = arbDurMs(th.avg_duration_ms);
      const todayN = pnl.today_n;
      meta.textContent = started + (started && thru ? " · " : "") + thru + (avgD ? " · avg " + avgD : "") + (todayN != null ? " · " + todayN + " today" : "");
    }
    const ch = document.getElementById("arbchain");
    if (ch) ch.textContent = arbChainLine(a);
    const ld = document.getElementById("arbland");
    if (ld) ld.textContent = arbLandLine(a);
  }
  async function arbTick() {
    if (S.tab !== "arb" || document.hidden) return;
    if (!(S.viewer || ctlAuth())) return;
    try {
      const r = await arbFetch("status");
      if (r && r.status === 200 && r.j && r.j.arb && r.j.arb.available !== false) {
        S.ctl = S.ctl || {}; S.ctl.s = S.ctl.s || {};
        const prevPnl = (S.ctl.s.arb && S.ctl.s.arb.pnl) || {};
        const prevBr = (S.ctl.s.arb && S.ctl.s.arb.bankroll) || {};
        S.ctl.s.arb = r.j.arb;
        arbPaintMoney(r.j.arb, prevPnl, prevBr);
        const ids = new Set((S.arbList || []).map((x) => x && x.id).filter((x) => x != null));
        const fresh = (Array.isArray(r.j.arb.trades) ? r.j.arb.trades : []).filter((x) => x && x.id != null && !ids.has(x.id) && x.status !== "near_miss" && x.status !== "gross_only" && x.status !== "sim_fast");
        if (fresh.length) {
          arbMerge(fresh);
          const list = document.getElementById("arbtlist");
          if (list && S.tab === "arb") {
            // Prepend new rows without resetting scroll.
            const html = fresh.sort((a, b) => (b.id || 0) - (a.id || 0)).map(arbTradeRow).join("");
            list.insertAdjacentHTML("afterbegin", html);
          }
        }
      }
    } catch (e) {}
  }
  function arbStartTick() {
    if (S.arbTimer) return;
    S.arbTimer = setInterval(arbTick, 2000);
    arbTick();
  }
  function arbStopTick() {
    if (S.arbTimer) { clearInterval(S.arbTimer); S.arbTimer = 0; }
  }


  function viewAccount() {
    if (S.viewer) return viewViewerAccount();
    const ac = S.files.account, se = S.files.settings, st = S.state;
    if (!ac) return `<h1 class="title">Account</h1>${sk(36)}${sk(60)}${sk(60)}${sk(200)}`;
    const groups = se ? se.groups : {};
    const setRow = (r) => {
      const v = r.type === "bool" ? r.value : r.value, num = r.type === "int" || r.type === "float";
      const k = r.key.split(".").slice(1).join(".");
      if (!num) return `<div class="set"><div class="top"><span class="k">${esc(k)}</span><span class="mut">${esc(r.key === "desk.withdraw_address" ? (v ? "set" : "not set") : r.key === "desk.rpc_url" ? (String(v).includes("helius") ? "Helius" : "public RPC") : v)}</span></div></div>`;
      return `<div class="set"><div class="top"><span class="k">${esc(k)}</span><input type="number" value="${esc(v)}" disabled></div>
        <input type="range" min="${esc(r.min)}" max="${esc(r.max)}" step="${r.type === "int" ? 1 : "any"}" value="${esc(v)}" disabled></div>`;
    };
    const md = curMode();
    return `<h1 class="title">Account</h1>
      <div class="modeseg" role="radiogroup" aria-label="Trading mode">
        <button role="radio" aria-checked="${md === "PAPER"}" class="${md === "PAPER" ? "on paper" : ""}" data-act="mode" data-m="PAPER">🧪 PAPER</button>
        <button role="radio" aria-checked="${md === "LIVE"}" class="${md === "LIVE" ? "on live" : ""}" data-act="mode" data-m="LIVE">🟢 LIVE</button></div>
      <div class="ro">Mode from the desk: <b>${esc(md)}</b>. ${md === "LIVE" ? "Real money." : "No real money."}</div>
      ${ctlRow()}
      <div class="grp">Cash</div><div class="list plain"><div class="row"><div class="tx"><div class="t1">${money(ac.mode !== "PAPER" && jupOn(S.state) && ac.cash_source !== "jupiter_ultra" ? (S.state.jupiter || {}).usdc : ac.cash)}</div><div class="t2">${ac.mode === "PAPER" ? `PAPER start cash ${money(ac.paper_start_cash)}` : jupOn(S.state) ? "USDC in the Jupiter Ultra trading wallet" : "from FOMO /balances"}</div></div></div></div>
      ${fomoLeftoverLine(st)}
      ${canCtl() ? `<div class="grp">Control</div><div class="list plain">
        <button class="row" data-act="settingsv" style="width:100%;text-align:left"><div class="tx"><div class="t1">Settings</div><div class="t2">Stop, take profit, trail, sizes… same as /set, with confirm</div></div><span class="ter">›</span></button>
        <div class="row"><div class="tx"><div class="t1">👀 Viewer link</div><div class="t2">${viewerLine()}</div></div></div>
        <button class="row ssrow" data-act="starship" style="width:100%;text-align:left"><span class="ssico">${STAR}</span><div class="tx"><div class="t1">Starship Mode</div><div class="t2">${ssAccountLine()}</div></div><span class="ter">›</span></button>
        <button class="row" data-act="window" style="width:100%;text-align:left"><div class="tx"><div class="t1">Trading window &amp; buy timer</div><div class="t2">${winAccountLine()}</div></div><span class="ter">›</span></button>
        <button class="row" data-act="bots" style="width:100%;text-align:left"><div class="tx"><div class="t1">Pause / resume bots</div><div class="t2">${pausedNow().size ? "Paused: " + esc([...pausedNow()].join(", ")) : "All running"}</div></div><span class="ter">›</span></button>
        <button class="row" data-act="tab" data-tab="arb" style="width:100%;text-align:left"><div class="tx"><div class="t1">Paper arb</div><div class="t2">${arbAccountLine()}</div></div><span class="ter">›</span></button>
        <button class="row" data-act="social" style="width:100%;text-align:left"><div class="tx"><div class="t1">Social</div><div class="t2">Invite a friend · withdraw</div></div><span class="ter">›</span></button>
        <button class="row" data-act="report" style="width:100%;text-align:left"><div class="tx"><div class="t1">Morning report</div><div class="t2">Last night's Page</div></div><span class="ter">›</span></button>
      </div>` : ""}
      ${S.tg ? `<div class="grp">Home Screen</div>${tgHomeRow()}` : ""}
      <div class="yoabout"><div class="yh"><img src="icons/icon-192.png?v=44" alt=""><div><b>Devout Keeper</b><div class="yt">The heart stays on the sleeve</div></div></div>
        <p>A keeper holds the post. Devout means you stay in it — honestly, not untouched. The heart stays visible, even after it's been marked. Calm under pressure. Proof the night can be done.</p></div>
      <div class="grp">Sound</div><div class="list plain"><button class="row" data-act="sfx" style="width:100%;text-align:left"><div class="tx"><div class="t1">Trade sounds</div><div class="t2">A sound for every buy, win and loss while the app is open · on by default</div></div><span class="switch ${sfxOn() ? "on" : ""}"></span></button><button class="row" data-act="sfxtest" style="width:100%;text-align:left"><div class="tx"><div class="t1">Play test sounds</div><div class="t2">Buy, then win, then loss</div></div><span class="ter">›</span></button><button class="row" data-act="yosound" style="width:100%;text-align:left"><div class="tx"><div class="t1">Tone on a win</div><div class="t2">A soft tone when a trade closes in profit · off by default</div></div><span class="switch ${window.Yobel && Yobel.soundOn() ? "on" : ""}"></span></button></div>
      <div class="grp">Guide</div><div class="list plain"><button class="row" data-act="guide" style="width:100%;text-align:left"><div class="tx"><div class="t1">Devout Keeper — how it works</div><div class="t2">The 5 bots, safety rules and Starship, in plain English</div></div><span class="ter">›</span></button></div>
      <div class="grp">Effects</div><div class="list plain"><button class="row" data-act="fxdemo" style="width:100%;text-align:left"><div class="tx"><div class="t1">Trade effects</div><div class="t2">Preview buy, take profit, stop loss and exit on Home · no trade</div></div><span class="ter">›</span></button></div>
      <div class="grp">Notifications</div><div class="list plain">
        ${canCtl() ? `<button class="row" data-act="notif" style="width:100%;text-align:left"><div class="tx"><div class="t1">Notifications</div><div class="t2">Push to this phone · which events · quiet hours · Telegram alerts</div></div><span class="ter">›</span></button>`
          : `<div class="row"><div class="tx"><div class="t1">Notifications</div><div class="t2">Open your Devout Keeper link with the control token to set up push</div></div></div>`}
        <div class="row"><div class="tx"><div class="t1">Telegram</div><div class="t2">${ac.pushes && ac.pushes.telegram ? "connected" : "not connected"}</div></div></div>
        <div class="row"><div class="tx"><div class="t1">Watch in Grok Bot</div><div class="t2">Open the Grok Bot app to watch the bot's computer live</div></div></div>
      </div>
      ${canCtl() ? "" : `<div class="grp" style="margin-top:28px">Settings · read-only without the control token; Telegram: "set stop to -20%"</div>
      ${["scanner", "analyst", "social", "brain", "executor", "risk", "desk", "browser"].filter((g) => groups[g]).map((g) => `<div class="grp" id="set-${g}">${esc(g[0].toUpperCase() + g.slice(1))}</div><div class="list plain">${groups[g].map(setRow).join("")}</div>`).join("")}`}
      <div class="ter" style="font-size:12px;text-align:center;margin:20px 0">Last update ${hm(S.lastIxT)} · ${esc(st ? st.mode : "")}${S.tg ? " · in Telegram" : ""}</div>`;
  }

  // ---------- render ----------
  let lastHtmlKey = "";
  function render(fromPoll) {
    offlineRow();
    const view = $("#view"), top = S.stack[S.stack.length - 1];
    if (!S.dp) { view.innerHTML = viewGate("nolink"); return; }
    if (!S.state) { view.innerHTML = S.firstTry ? viewLoading() : viewGate("nodata"); return; }
    const key = top ? top.kind + (top.mint || "") : S.tab;
    if (fromPoll && document.activeElement && document.activeElement.tagName === "INPUT") return; // don't wipe the search field
    const y = scrollY;
    let html = "";
    if (top && top.kind === "coin") { ensure("coin/" + top.mint); html = viewCoin(top.mint); }
    else if (top && top.kind === "audit") { ensure("audit/" + top.mint); html = viewAudit(top.mint); }
    else if (top && top.kind === "settings") html = viewSettings();
    else if (top && top.kind === "hotwallet") html = viewHotWallet();
    else if (top && top.kind === "social") { ensure("account"); html = viewSocial(); }
    else if (top && top.kind === "notif") html = viewNotif();
    else if (top && top.kind === "window") html = viewWindow();
    else if (top && top.kind === "starship") html = viewStarship();
    else if (top && top.kind === "skips") { ensure("skips"); html = viewSkips(); }
    else if (top && top.kind === "skip") { ensure("skips"); html = viewSkip(top.mint); }
    else if (S.tab === "home") { ensure("x_trends"); ensure("skips"); html = viewHome(); }
    else if (S.tab === "bots") { BOT_ORDER.forEach((n) => ensure("bots/" + n)); ensure("skips"); html = viewBots(); }
    else if (S.tab === "activity") { ensure("skips"); ensure("replay/index"); html = S.files["replay/index"] === null ? viewActivity() : viewTrades(); }
    else if (S.tab === "arb") { ensure("arb"); html = viewArb(); }
    else if (S.tab === "account") { ensure("account"); ensure("settings"); html = viewAccount(); }
    const oldBal = $("#bal");     // keep the odometer node across renders so changed digits roll
    view.innerHTML = html;
    const newBal = $("#bal"); if (oldBal && newBal && oldBal.dataset.n) newBal.replaceWith(oldBal);
    if (key === lastHtmlKey && fromPoll) scrollTo(0, y); lastHtmlKey = key;
    after();
  }
  function ensure(name) {
    if (!S.ix) { if (S.files[name] === undefined && !S.cached) S.files[name] = undefined; return; }
    const v = S.ix.files[name];
    if (!v) { S.files[name] = null; return; }
    if (S.ver[name] === v || S.loadingFile[name]) return;
    S.loadingFile[name] = true;
    getFile(name).then(() => { S.loadingFile[name] = false; render(); }, () => { S.loadingFile[name] = false; });
  }
  let prevChart = null;
  function after() {
    const bal = $("#bal");
    if (bal && S.state) tween(bal, heroLive(S.state).bal);
    lvChip();
    const bc = $("#bchart"); if (bc) { const ch = S.files["chart/" + S.range]; Charts.line(bc, ch, prevChart); prevChart = ch; }
    const top = S.stack[S.stack.length - 1];
    const cc = $("#cchart"); if (cc && top) { const c = S.files["coin/" + top.mint]; if (c) Charts.candles(cc, c.candles, c.exit_line, c.position && c.position.entry_price); }
    document.querySelectorAll(".disc .d").forEach((d) => requestAnimationFrame(() => d.classList.add(d.dataset.st)));
    if (reduce()) document.querySelectorAll(".disc .d").forEach((d) => { d.style.transitionDelay = "0s"; d.classList.add(d.dataset.st); });
    paintScreen(); liveLabel(); fxPlay(); tgBack();
  }

  const VIEWER_BLOCK = new Set(["pushon", "pushoff", "pushtest", "evsw", "quietsw", "maintloud", "quietsave", "tgsw", "notif", "mode", "bots", "window", "starship", "settingsv", "setkey", "social", "arbkill",
    "buy", "sell", "why", "report", "hotwallet", "hwcopy", "hwrefresh", "hwwithdraw", "hwexport", "sstoggle", "ssfor", "sscap", "wtimer", "wtoggle", "wsave", "wcancel", "wstopat", "invite", "pausebot", "confirm"]);
  // ---------- actions ----------
  document.addEventListener("click", async (e) => {
    const t = e.target.closest("[data-act]"); if (!t || e.target.closest("a")) return;
    const act = t.dataset.act;
    if (S.viewer && VIEWER_BLOCK.has(act)) return;      // viewer mode: no control ever starts from a tap (belt and braces)
    if (act === "tab") go(t.dataset.tab);
    else if (act === "back") history.back();
    else if (act === "range") { S.range = t.dataset.r; await getFile("chart/" + S.range).catch(() => {}); render(); }
    else if (act === "coin" && t.dataset.mint) push({ kind: "coin", mint: t.dataset.mint });
    else if (act === "skips") push({ kind: "skips" });
    else if (act === "trf") { localStorage.setItem("desk.trf", t.dataset.f); render(); }
    else if (act === "trx") { localStorage.setItem("desk.trx", localStorage.getItem("desk.trx") === "1" ? "0" : "1"); render(); }
    else if (act === "actlog") { localStorage.setItem("desk.actlog", localStorage.getItem("desk.actlog") === "1" ? "0" : "1"); render(); scrollTo(0, 0); }
    else if (act === "actf") { localStorage.setItem("desk.actf", t.dataset.f); render(); }
    else if (act === "skopen") { localStorage.setItem("desk.skopen", localStorage.getItem("desk.skopen") === "1" ? "0" : "1"); render(); }
    else if (act === "skip" && t.dataset.mint) push({ kind: "skip", mint: t.dataset.mint });
    else if (act === "audit" && t.dataset.mint) push({ kind: "audit", mint: t.dataset.mint });
    else if (act === "settings") { go("account"); setTimeout(() => { const g = document.getElementById("set-" + t.dataset.grp); if (g) g.scrollIntoView(); }, 300); }
    else if (act === "more") { for (let i = 0; i < 10; i++) if (!S.files["activity/" + i]) { await getFile("activity/" + i).catch(() => {}); break; } render(); }
    else if (act === "search") openSearch();
    else if (act === "full") openFull();
    else if (act === "sell" && S.viewer) return;
    else if (act === "sell") { if (canCtl()) openTrade("sell", t.dataset.mint, t.dataset.sym); else openSell(t.dataset.mint); }
    else if (act === "buy") openTrade("buy", t.dataset.mint, t.dataset.sym);
    else if (act === "why") loadWhy(t.dataset.mint);
    else if (act === "bots") openBots();
    else if (act === "window") { push({ kind: "window" }); loadWindow(); }
    else if (act === "wtimer") winTimer(t.dataset.k, t.dataset.m === "c" ? "c" : +t.dataset.m);
    else if (act === "wstopat") { const v = ($("#wstop") || {}).value; if (v) winUntil("allow", v); else toast("Pick a time"); }
    else if (act === "wcancel") winCancel();
    else if (act === "wtoggle") winToggle();
    else if (act === "wsave") winSave();
    else if (act === "starship") { push({ kind: "starship" }); loadStarship(); loadSettings(true); }
    else if (act === "sstoggle") ssToggle();
    else if (act === "sscap") ssCap();
    else if (act === "ssfor") ssLaunch(t.dataset.h === "c" ? "c" : t.dataset.h === "0" ? null : +t.dataset.h);
    else if (act === "report") openReport();
    else if (act === "settingsv") { push({ kind: "settings" }); loadSettings(true); }
    else if (act === "hotwallet" && hwOwner()) { push({ kind: "hotwallet" }); loadHotWallet(); }
    else if (act === "hwrefresh" && hwOwner()) { S.hw.w = null; render(true); loadHotWallet(); }
    else if (act === "hwcopy" && S.hw.w && S.hw.w.address) { try { await navigator.clipboard.writeText(S.hw.w.address); toast("Deposit address copied"); } catch { toast(S.hw.w.address); } }
    else if (act === "hwwithdraw" && hwOwner()) hwWithdraw();
    else if (act === "hwexport" && hwOwner()) hwExport();
    else if (act === "setkey") openSet(t.dataset.k);
    else if (act === "social") { push({ kind: "social" }); loadSocial(true); }
    else if (act === "notif") { push({ kind: "notif" }); loadNotif(true); }
    else if (act === "vpush" && S.viewer) viewerPush();
    else if (act === "pushon") pushEnable();
    else if (act === "pushoff") pushDisable();
    else if (act === "pushtest") pushTest();
    else if (act === "evsw") prefSwitch({ events: { [t.dataset.e]: !(S.nf && S.nf.prefs && S.nf.prefs.events[t.dataset.e]) } });
    else if (act === "quietsw") prefSwitch({ quiet: { on: !(S.nf && S.nf.prefs && S.nf.prefs.quiet.on) } });
    else if (act === "quietsave") { const a = $("#qstart"), b = $("#qend"); if (a && b) prefSwitch({ quiet: { start: a.value, end: b.value } }, "Quiet hours saved"); }
    else if (act === "tgsw") tgSwitch();
    else if (act === "maintloud") prefSwitch({ maint_loud: !(S.nf && S.nf.prefs && S.nf.prefs.maint_loud) });
    else if (act === "p2invite") { const l = S.social && S.social.invite && S.social.invite[0]; if (l) { if (navigator.share) { try { await navigator.share({ title: "FOMO", url: l.url }); } catch {} } else { try { await navigator.clipboard.writeText(l.url); toast("Link copied"); } catch { toast(l.url); } } } }
    else if (act === "invite") invite();
    else if (act === "closesheet") closeSheet();
    else if (act === "fxdemo") fxDemo();
    else if (act === "fs") { const r = window.Yobel ? Yobel.fullscreen() : "unsupported"; if (r === "unsupported") toast("On iPhone: tap Share, then Add to Home Screen, for full screen"); }
    else if (act === "sfx") { localStorage.setItem("desk.sfx", sfxOn() ? "0" : "1"); sfxUnlock(); if (sfxOn()) sfxPlay("buy", true); render(true); }
    else if (act === "sfxtest") { sfxUnlock(); ["buy", "win", "loss"].forEach((k, i) => setTimeout(() => sfxPlay(k, true), i * 1100)); }
    else if (act === "yosound") { if (window.Yobel) { Yobel.setSound(!Yobel.soundOn()); render(true); } }
    else if (act === "mode") openMode(t.dataset.m);
    else if (act === "replay") Replay.open();
    else if (act === "rptrade") Replay.open({ mint: t.dataset.mint });
    else if (act === "rpid") Replay.open({ id: Number(t.dataset.id) });
    else if (act === "guide") openGuide();
    else if (act === "arbkill") arbKillToggle(t.dataset.on === "1");
    else if (act === "arbmore") arbMore();
    else if (act === "arbrow") { S.arbOpenId = (String(S.arbOpenId || "") === String(t.dataset.arbid || "") ? null : (t.dataset.arbid || null)); render(true); }
  });
  function toast(msg) { const el = $("#toast"); el.textContent = msg; el.classList.remove("out"); el.hidden = false; el.onclick = () => { el.hidden = true; }; clearTimeout(toast.t); clearTimeout(toast.u); const ms = Math.max(2200, Math.min(6000, 1400 + String(msg).length * 55)); toast.t = setTimeout(() => { el.classList.add("out"); toast.u = setTimeout(() => { el.hidden = true; el.classList.remove("out"); }, 400); }, ms); }
  async function invite() {
    const u = fomoLink(S.files.account && S.files.account.invite_url); if (!u) return;
    if (navigator.share) { try { await navigator.share({ title: "FOMO", url: u }); return; } catch (e) { if (e.name === "AbortError") return; } }
    try { await navigator.clipboard.writeText(u); toast("Link copied"); } catch { toast(u); }
  }
  // Search: coins the desk saw (instant, from the published data) + LIVE SEARCH (2026-11-15): any Solana mint or ticker
  // through the desk's /api/lookup (DexScreener, cached 30 s). Read only: no Buy button here, search never buys.
  function openSearch() {
    const box = $("#searchbox"); if (!box) return;
    box.innerHTML = `<div class="search">${ICON.search}<input id="q" placeholder="Name, ticker ($GTA6) or any mint" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search"></div><div id="qres"></div><div id="qlive"></div>`;
    const q = $("#q"); q.focus(); let tm = null, seq = 0;
    const local = () => {
      const s = q.value.trim().toLowerCase().replace(/^\$/, ""), rows = ((S.files.coins || {}).rows || []);
      const hit = s ? rows.filter((r) => (r.mint || "").toLowerCase() === s || (r.symbol || "").toLowerCase().includes(s) || (r.name || "").toLowerCase().includes(s)).slice(0, 8) : [];
      $("#qres").innerHTML = !s ? "" : hit.length ? `<div class="grp">Seen by the desk</div><div class="list" style="margin-bottom:12px">${hit.map((r) => `<div class="row" data-act="coin" data-mint="${esc(r.mint)}"><div class="ic">${sym(r.symbol, r.mint).slice(0, 1)}</div><div class="tx"><div class="t1">${esc(r.name || r.symbol)}</div><div class="t2">${sym(r.symbol, r.mint)} · ${esc(r.mint.slice(0, 6))}…${r.source ? " · via " + esc(r.source) : ""}</div></div><div class="rv">${fomoA(r.link, undefined, r.mint)}</div></div>`).join("")}</div>`
        : canCtl() ? "" : `<div class="empty" style="margin-bottom:12px">No coin the desk saw tonight matches "${esc(q.value)}"</div>`;
    };
    const live = async () => {
      const v = q.value.trim(), my = ++seq, el = $("#qlive"); if (!el) return;
      if (!canCtl() || v.length < 2) { el.innerHTML = ""; return; }
      el.innerHTML = `<div class="grp">All of Solana</div>${sk(56)}${sk(56)}`;
      const r = await api("/api/lookup", { q: v }, 15000); if (my !== seq || !$("#qlive")) return;
      $("#qlive").innerHTML = lookupHtml(r, v);
    };
    q.addEventListener("input", () => { local(); clearTimeout(tm); tm = setTimeout(live, 650); });
    q.addEventListener("keydown", (e) => { if (e.key === "Enter") { clearTimeout(tm); live(); } });
  }
  const usdS = (v) => v == null ? "–" : v >= 1e6 ? "$" + (v / 1e6).toFixed(2) + "M" : v >= 1e3 ? "$" + (v / 1e3).toFixed(1) + "K" : v >= 1 ? "$" + Math.round(v) : "$" + Number(v).toPrecision(3);
  const ageS = (m) => m == null ? "–" : m < 120 ? Math.round(m) + "m" : m < 2880 ? Math.round(m / 60) + "h" : Math.round(m / 1440) + "d";
  function deskVerdict(d) {
    if (!d) return `<span class="lkv mut">desk: never seen</span>`;
    if (d.rug) return `<span class="lkv bad">⛔ rug list: desk never buys it</span>`;
    const b = []; if (d.scan) b.push(`Scanner ${esc(d.scan)}${d.reason ? " (" + esc(d.reason) + ")" : ""}`);
    if (d.score != null) b.push(`score ${esc(d.score)}${d.score_pass ? " ✓" : ""}`); if (d.source) b.push("via " + esc(d.source));
    return `<span class="lkv ${d.scan === "pass" ? "ok" : d.scan === "kill" ? "bad" : ""}">desk: ${b.length ? b.join(" · ") : "seen"}</span>`;
  }
  function lookupHtml(r, v) {
    if (r.status !== 200 || !r.j.ok) return `<div class="grp">All of Solana</div><div class="empty" style="margin-bottom:12px">${esc((r.j && r.j.message) || apiErr(r))}</div>`;
    const rows = r.j.results || [];
    if (!rows.length) return `<div class="grp">All of Solana</div><div class="empty" style="margin-bottom:12px">No Solana coin on DexScreener matches "${esc(v)}"</div>`;
    rememberLookup(rows);
    return `<div class="grp">All of Solana <span class="ter">· DexScreener · by liquidity × volume · search never buys</span></div><div class="list lklist" style="margin-bottom:12px">${rows.map((x) => `
      <div class="row lkrow" data-act="coin" data-mint="${esc(x.mint)}"><div class="ic">${sym(x.symbol, x.mint).slice(0, 1)}</div>
        <div class="tx"><div class="t1">${esc(x.symbol || "?")} <span class="mut">${esc(x.name || "")}</span>${x.copycat ? ` <span class="tag sell">COPYCAT?</span>` : x.copies ? ` <span class="tag tp">${esc(x.copies)} copycat${x.copies === 1 ? "" : "s"}</span>` : ""}${x.thin ? ` <span class="tag sell">THIN</span>` : ""}</div>
          <div class="t2">${esc(x.mint.slice(0, 6))}…${esc(x.mint.slice(-4))} · ${usdS(x.price_usd)} · liq ${usdS(x.liquidity_usd)} · vol ${usdS(x.volume_h24)} · ${ageS(x.pool_age_min)}</div>
          <div class="t2">${esc((x.dex || []).join(", ") || "-")}${x.launcher && x.launcher !== "-" ? " · " + esc(x.launcher) : ""} · ${deskVerdict(x.desk)}</div></div>
        <div class="rv">${fomoA(x.link, undefined, x.mint)}</div></div>`).join("")}</div>`;
  }
  // ---------- PAPER / LIVE switch sheet ----------
  // Control endpoint on the desk (Caddy :443 -> 127.0.0.1). Phase 1 only: GET /api/status, POST /api/mode.
  // The token comes from the &t= link (DeskCrypto.appToken), lives only in this device's storage, goes only in the
  // Authorization header to API, and is never shown, logged or put in a URL.
  const API = "https://178-104-3-124.sslip.io";
  S.ctl = { st: "idle", s: null, at: 0 };
  // auth: the &t= token on this device, else (inside Telegram) the Mini App's signed initData, checked by the desk
  function ctlAuth() { const t = DeskCrypto.appToken(); if (t) return "Bearer " + t; const d = S.tg && S.tg.initData; return d ? "tma " + d : null; }
  async function ctlFetch(path, body, ms) {
    const auth = ctlAuth(); if (!auth) { const e = new Error("notoken"); e.code = "notoken"; throw e; }
    const ac = new AbortController(), tm = setTimeout(() => ac.abort(), ms || 12000);
    try {
      const r = await fetch(API + path, { method: body ? "POST" : "GET", mode: "cors", cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", signal: ac.signal,
        headers: Object.assign({ Authorization: auth }, body ? { "Content-Type": "application/json" } : {}), body: body ? JSON.stringify(body) : undefined });
      let j = {}; try { j = await r.json(); } catch {}
      return { status: r.status, j };
    } finally { clearTimeout(tm); }
  }
  async function ctlPoll() {
    if (!ctlAuth()) { S.ctl.st = "notoken"; return; }
    try {
      const { status, j } = await ctlFetch("/api/status");
      S.ctl.st = status === 200 ? (j.desk_up ? "ok" : "deskdown") : status === 401 ? "badtoken" : status === 429 ? "locked" : "down";
      if (status === 200) { S.ctl.s = j; S.ctl.at = Date.now(); }
    } catch { S.ctl.st = "down"; }
  }
  function ctlRow() {
    const c = S.ctl, s = c.s;
    const map = { ok: ["ok", "Connected to desk", s ? `Checked ${hm(c.at / 1000)} · ${s.live_unlocked ? "LIVE unlocked on the server" : "LIVE locked on the server"}` : ""],
      deskdown: ["warn", "Desk unreachable", "The control service answered, but the desk itself isn't running"],
      down: ["bad", "Desk unreachable", "No answer from the desk. Check the connection and try again"],
      badtoken: ["bad", "Desk refused this device", "The control token on this phone is wrong or old. Open the new link"],
      locked: ["bad", "Desk unreachable", "Too many tries: the desk is ignoring this device for a few minutes"],
      notoken: ["mut", "No control token on this device", "Open your Devout Keeper link with the control token to switch mode from here"],
      idle: ["mut", "Checking the desk…", ""] }[c.st] || ["mut", "Checking the desk…", ""];
    let extra = "";
    if (s && c.st === "ok") {
      if (s.switch_pending) extra = `Switching to ${esc(s.switch_pending)}: ${s.open_positions || s.in_flight ? `${s.open_positions} open ${s.running_mode} position${s.open_positions === 1 ? "" : "s"} still managed; the desk restarts into ${esc(s.switch_pending)} when ${s.open_positions === 1 ? "it closes" : "they close"}` : "the desk is restarting now"}`;
      else if (s.hold_until && s.hold_until * 1000 > Date.now()) extra = `LIVE hold: first live buy in ${Math.ceil(s.hold_until - Date.now() / 1000)} s`;
    }
    return `<div class="list plain ctl" id="ctlrow"><div class="row"><span class="cdot ${map[0]}"></span><div class="tx"><div class="t1">${map[1]}</div><div class="t2">${esc(map[2])}</div>${extra ? `<div class="t2 pend">${extra}</div>` : ""}</div></div></div>`;
  }
  async function MODE_SEND(to, confirm) {
    const { status, j } = await ctlFetch("/api/mode", to === "LIVE" ? { mode: to, confirm } : { mode: to });
    return { status, ok: status === 200 && j.ok, mode: j.mode, changed: j.changed, locked: status === 409, error: j.error };
  }

  // ---------- phase 2: every Telegram command has an app twin (the desk runs the SAME Telegram handler) ----------
  // Changes go: preview (the handler's own Yes/No question comes back as a proposal) -> confirm sheet -> /api/confirm with an
  // idempotency key, so a double tap can't order twice. Nothing here decides anything: the desk's checks answer.
  const BOTS5 = ["scanner", "analyst", "brain", "executor", "risk"];
  const canCtl = () => !S.viewer && !!ctlAuth();       // a VIEWER link never controls anything (the server refuses it too)
  function idem() { const a = new Uint8Array(18); crypto.getRandomValues(a); return btoa(String.fromCharCode(...a)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
  async function api(path, body, ms) {
    try { return await ctlFetch(path, body, ms); } catch (e) { return { status: 0, j: { ok: false, error: e.code === "notoken" ? "notoken" : "network" } }; }
  }
  const apiText = (j) => ((j && j.messages) || []).map((m) => m.text).join("\n");
  function apiErr(r) {
    const j = r.j || {};
    if (r.status === 0) return j.error === "notoken" ? "No control token on this device" : "Network error: the desk didn't answer. Nothing changed.";
    if (r.status === 401) return "The desk refused this device. Nothing changed.";
    if (r.status === 429) return "Too many tries: wait a minute. Nothing changed.";
    if (r.status === 503) return j.message || "The desk isn't running right now.";
    if (r.status === 504) return j.message || "The desk is busy. Nothing was done.";
    if (r.status === 409 && j.error === "expired") return "That confirm expired. Start again.";
    return j.message || "Not done. Nothing changed.";
  }
  const nl2br = (t) => esc(t).replace(/\n/g, "<br>");
  function sheet(html) {
    const sh = $("#sheet"); sh.innerHTML = `<div class="in"><div class="grab"></div>${html}<button class="btn" style="width:100%;margin-top:12px" data-act="closesheet">Close</button></div>`;
    sh.hidden = false; sh.onclick = (e) => { if (e.target === sh) closeSheet(); }; return sh;
  }
  function closeSheet() { const sh = $("#sheet"); sh.hidden = true; if (sh.onclose) { const f = sh.onclose; sh.onclose = null; f(); } }
  const setMsg = (t, k) => { const m = $("#p2msg"); if (m) { m.innerHTML = nl2br(t); m.dataset.k = k || ""; } };
  const modeRow = (m) => `<div><span>Mode</span><b class="${m === "LIVE" ? "down" : ""}">${m === "LIVE" ? "🟢 LIVE · real money" : "🧪 PAPER · no real money"}</b></div>`;
  function haptic(k) { try { S.tg && S.tg.HapticFeedback && S.tg.HapticFeedback.notificationOccurred(k); } catch {} }

  // confirm step shared by buy / sell / set / copy: one idempotency key per sheet, the button locks on the first tap
  function confirmStep(pid, label, cls, onDone) {
    const key = idem(), go = $("#p2go"); if (!go) return;
    go.textContent = label; go.className = `btn ${cls}`; go.disabled = false;
    go.onclick = async () => {
      if (go.disabled) return; go.disabled = true; go.classList.add("dis"); go.textContent = "Sending…"; setMsg("Sending to the desk…", "busy");
      const r = await api("/api/confirm", { pid, idem: key }, 30000);
      if (r.status === 200 && r.j.ok) { go.textContent = "Done ✓"; setMsg(apiText(r.j) || "Done.", "ok"); haptic("success"); onDone && onDone(r.j, true); }
      else { go.textContent = "Not done"; setMsg(apiErr(r), "err"); haptic("error"); onDone && onDone(r.j, false); }
    };
  }

  // ---- Buy / Sell (picks, coins, open positions). Brain sizes the buy; Executor keeps its RE-CHECK + amount read-back.
  async function openTrade(kind, mint, label) {
    const name = label || (mint || "").slice(0, 6);
    if (kind === "sell") {
      sheet(`<div class="p2t">Sell ${esc(name)}</div><div class="ro">How much of the position?</div>
        <div class="btns" style="margin-top:10px"><button class="btn" data-p2pct="50">Half</button><button class="btn" data-p2pct="100">All</button></div>
        <div class="ro p2msg" id="p2msg"></div>`);
      document.querySelectorAll("[data-p2pct]").forEach((b) => b.onclick = () => tradePreview("sell", mint, name, +b.dataset.p2pct));
      return;
    }
    tradePreview("buy", mint, name);
  }
  async function tradePreview(kind, mint, name, pct) {
    sheet(`<div class="p2t">${kind === "buy" ? "Buy" : "Sell"} ${esc(name)}</div><div class="mrows" id="p2rows">${sk(36)}${sk(36)}</div>
      <div class="ro p2msg" id="p2msg" data-k="busy">${kind === "buy" ? "Analyst is auditing it (8 layers), then Brain sizes it…" : "Checking the position…"}</div>
      <button class="btn dis" id="p2go" style="width:100%;margin-top:12px" disabled>${kind === "buy" ? "Buy" : "Sell"}</button>`);
    const r = await api(kind === "buy" ? "/api/buy" : "/api/sell", kind === "buy" ? { coin: mint } : { coin: mint, pct }, kind === "buy" ? 110000 : 30000);
    const rows = $("#p2rows"); if (!rows) return;
    const p = r.status === 200 && r.j.proposal;
    if (!p) { rows.innerHTML = ""; setMsg(r.status === 200 ? apiText(r.j) || "The desk said no." : apiErr(r), "err"); $("#p2go").textContent = "Not possible"; return; }
    rows.innerHTML = kind === "buy"
      ? `<div><span>Coin</span><b>${esc(p.symbol)} · ${esc(p.mint.slice(0, 4))}…${esc(p.mint.slice(-4))}</b></div>
         <div><span>Size (Brain)</span><b>${money(p.size_usd)}${p.pct_of_cash != null ? ` · ${Math.round(p.pct_of_cash)}% of cash` : ""}</b></div>
         <div><span>Analyst score</span><b>${p.score != null ? esc(p.score) : "–"}</b></div>${modeRow(p.mode)}`
      : `<div><span>Coin</span><b>${esc(p.symbol)}</b></div><div><span>Sell</span><b>${p.pct === 100 ? "All" : "Half"} (${esc(p.pct)}%)${p.size_usd != null ? ` of ${money(p.size_usd)} in` : ""}</b></div>${modeRow(p.mode)}`;
    setMsg(kind === "buy" ? `Executor re-checks price and liquidity, types ${money(p.size_usd)} and reads the amount back to the cent before it clicks; any mismatch aborts.` : "Executor sells where the position was bought (FOMO, or Jupiter Ultra for the desk's Jupiter positions) and verifies the fill.", "");
    confirmStep(p.pid, kind === "buy" ? `Confirm buy ${money(p.size_usd)}` : `Confirm sell ${p.pct === 100 ? "all" : "half"}`, p.mode === "LIVE" ? "red" : "primary");
  }

  // ---- Why (Analyst reasons) on a coin
  async function loadWhy(mint) {
    const box = $("#whybox"); if (!box) return; box.innerHTML = sk(60);
    const r = await api("/api/why", { coin: mint });
    box.innerHTML = `<div class="card p2why">${r.status === 200 ? nl2br(apiText(r.j)) : esc(apiErr(r))}</div>`;
  }

  // ---- Pause / Resume (header control)
  function pausedNow() {
    if (S.ctl.s && S.ctl.st === "ok" && Array.isArray(S.ctl.s.paused)) return new Set(S.ctl.s.paused);
    return new Set(((S.state && S.state.bots) || []).filter((b) => b.status === "paused").map((b) => b.name.toLowerCase()));
  }
  async function openBots() {
    await ctlPoll(); const pz = pausedNow(); let armed = null;
    const draw = () => {
      const p2 = pausedNow();
      $("#p2bots").innerHTML = BOTS5.map((b) => { const on = p2.has(b), arm = armed === b;
        return `<div class="row"><div class="tx"><div class="t1">${b[0].toUpperCase() + b.slice(1)}</div><div class="t2">${on ? "⏸ paused" : "running"}</div></div>
          <button class="btn sm ${arm ? (on ? "primary" : "red") : ""}" data-p2bot="${b}">${arm ? (on ? "Confirm resume" : "Confirm pause") : on ? "Resume" : "Pause"}</button></div>`; }).join("");
      document.querySelectorAll("[data-p2bot]").forEach((x) => x.onclick = async () => {
        const b = x.dataset.p2bot;
        if (armed !== b) { armed = b; draw(); return; }
        armed = null; x.disabled = true; x.textContent = "…";
        const r = await api("/api/pause", { bot: b, on: !pausedNow().has(b), idem: idem() });
        if (r.status === 200) { if (S.ctl.s) S.ctl.s.paused = r.j.paused; setMsg(apiText(r.j), r.j.changed ? "ok" : "err"); haptic(r.j.changed ? "success" : "warning"); }
        else setMsg(apiErr(r), "err");
        draw(); render(true);
      });
    };
    sheet(`<div class="p2t">Bots</div><div class="ro">Pause or resume a bot. Tap twice: the second tap confirms. Telegram confirms too.</div>
      <div class="list plain p2list" id="p2bots"></div><div class="ro p2msg" id="p2msg">${pz.size ? `Paused now: ${[...pz].join(", ")}` : "All bots running."}</div>`);
    draw();
  }

  // ---- Trading window (/time)
  async function openReport() {
    sheet(`<div class="p2t">Morning report</div><div class="ro p2msg" id="p2msg" data-k="busy">Asking the desk…</div><div id="p2links"></div>`);
    const r = await api("/api/report"); if (r.status !== 200) return setMsg(apiErr(r), "err");
    setMsg(apiText(r.j), ""); const u = ((r.j.messages || [])[0] || {}).text || ""; const m = u.match(/https:\/\/\S+/);
    if (m) $("#p2links").innerHTML = `<a class="btn primary" style="margin-top:12px" href="${esc(m[0])}" target="_blank" rel="noopener noreferrer">Open the morning Page</a>`;
  }

  // ---- Trading window + buy timers (2026-11-15). Same Telegram handlers: /window, /window 22:00-06:30, /time on|off,
  // /pausebuys 2h, /allowbuys 2h, /stopbuys 23:30, /canceltimer. Timers touch NEW buys only; the desk keeps the end time in
  // its db, so a timer survives restarts and ends by itself. Every change: a confirm sheet here, then the desk, then Telegram.
  const romeHM = (ts) => new Date(ts * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome" });
  const fmtLeft = (s) => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return h ? `${h}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}` : `${m}:${String(x).padStart(2, "0")}`; };
  const durTxt = (m) => (m % 60 ? (m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m} min`) : `${m / 60}h`);
  const srvNow = () => Date.now() / 1000 - ((S.win && S.win._skew) || 0);
  async function loadWindow() {
    const r = await api("/api/window"); S.winErr = r.status === 200 ? null : apiErr(r);
    if (r.status === 200 && r.j.window) { S.win = r.j.window; S.win._skew = Date.now() / 1000 - (S.win.server_ts || Date.now() / 1000); }
    if (S.stack.length && S.stack[S.stack.length - 1].kind === "window") render(true);
  }
  function winAccountLine() {
    const s = S.ctl.s || {}, t = s.buy_timer, w = s.window || {};
    const base = s.window_enabled === false ? "OFF · buys 24/7" : `ON · ${esc(w.start || "")}–${esc(w.end || "")} Rome`;
    if (!t) return base + " · no timer";
    if (t.kind === "stopped") return base + " · ⏹ buys stopped by timer";
    return base + ` · ⏱️ ${t.kind === "pause" ? "paused" : "buys"} until ${romeHM(t.until_ts)}`;
  }
  function viewWindow() {
    const w = S.win, head = backBar("Account") + `<h1 class="title">Trading window</h1>`;
    if (!w) return head + (S.winErr ? `<div class="empty"><b>Can't reach the desk</b>${esc(S.winErr)}</div>` : sk(84) + sk(150) + sk(120));
    const t = w.timer, blk = w.buy_block;
    const why = blk ? esc(blk) : !w.enabled ? "Window is off: buys 24/7" : t && t.kind === "allow" && !w.in_hours ? "Allow timer: open outside the window" : `Inside the window ${esc(w.start)}–${esc(w.end)}`;
    const stat = `<div class="wstat ${blk ? "stop" : "go"}"><span class="wdot"></span><div class="tx"><div class="t1">${blk ? "No new buys now" : "New buys allowed now"}</div><div class="t2">${why}</div></div><span class="wnow">${esc(w.now_rome || "")}<small>Rome</small></span></div>`;
    const chip = (k, m, lab) => `<button class="wchip" data-act="wtimer" data-k="${k}" data-m="${m}">${esc(lab)}</button>`;
    const timer = t ? `<div class="wtimer ${esc(t.kind)}">
          <div class="wk">${t.kind === "pause" ? "⏸ New buys paused" : t.kind === "allow" ? "▶️ Buys allowed, then stop" : "⏹ New buys stopped"}</div>
          ${t.until_ts ? `<div class="wcd" data-cd="${t.until_ts}">${fmtLeft(t.until_ts - srvNow())}</div>
          <div class="t2">until <b>${romeHM(t.until_ts)}</b> Rome time · then ${t.kind === "pause" ? "buys are allowed again" : "new buys stop until you tap Resume buys"}</div>`
            : `<div class="t2">since ${romeHM(t.started_ts)} Rome time · no end time</div>`}
          <button class="btn ${t.kind === "stopped" ? "primary" : ""}" data-act="wcancel" style="width:100%;margin-top:12px">${t.kind === "stopped" ? "▶️ Resume buys" : "Cancel timer"}</button></div>`
      : `<div class="list plain wpick">
          <div class="row col"><div class="t1">Pause new buys for</div><div class="wchips">${chip("pause", 30, "30m")}${chip("pause", 60, "1h")}${chip("pause", 120, "2h")}${chip("pause", 240, "4h")}${chip("pause", 480, "8h")}${chip("pause", "c", "Custom")}</div>
            <div class="t2">Then back to normal by itself.</div></div>
          <div class="row col"><div class="t1">Allow buys only for the next</div><div class="wchips">${chip("allow", 60, "1h")}${chip("allow", 120, "2h")}${chip("allow", 240, "4h")}${chip("allow", 480, "8h")}${chip("allow", "c", "Custom")}</div>
            <div class="t2">Opens buys even outside the window; when it ends, new buys stop until you tap Resume.</div></div>
          <div class="row qrow"><label>Stop buys at <input type="time" id="wstop" value=""></label><button class="btn sm" data-act="wstopat">Set</button></div></div>`;
    return head + stat + `<div class="grp">Buy timer</div>${timer}
      <div class="grp">Window</div><div class="list plain wwin">
        <div class="row"><div class="tx"><div class="t1">Trading window</div><div class="t2">${w.enabled ? `ON · new buys only ${esc(w.start)}–${esc(w.end)} · sell-all at ${esc(w.end)}` : `OFF · buys 24/7 · saved hours ${esc(w.start)}–${esc(w.end)}`}</div></div>
          <button class="sw ${w.enabled ? "on" : ""}" data-act="wtoggle" aria-pressed="${!!w.enabled}" aria-label="Trading window"><i></i></button></div>
        <div class="row qrow"><label>From <input type="time" id="wa" value="${esc(w.start)}"></label><label>to <input type="time" id="wb" value="${esc(w.end)}"></label><button class="btn sm" data-act="wsave">Save</button></div></div>
      <div class="p2note">Hours are <b>Rome time</b> (the server runs UTC; summer/winter time is handled). ${w.enabled ? `With the window ON the desk <b>sells every open position at ${esc(w.end)}</b>.` : "Saving hours doesn't turn the window on."}</div>
      <div class="ro" style="margin-top:14px">Sells, stops and take profits always run; timers and the window only stop <b>new</b> buys. A risk stop (the night loss limit, or the trading venue going down) always wins.<br>Telegram: /window · /window hours 22-06 · /pausebuys 2h · /buysfor 3h · /stopbuys 23:30 · /canceltimer</div>`;
  }
  function winTick() {
    document.querySelectorAll("[data-cd]").forEach((el) => {
      const left = +el.dataset.cd - srvNow(); const tx = fmtLeft(left); if (el.textContent !== tx) el.textContent = tx;
      if (left <= 0 && !S.winEndAsk) { S.winEndAsk = true; setTimeout(() => { S.winEndAsk = false; loadWindow(); ctlPoll(); }, 6500); }
    });
  }
  setInterval(winTick, 1000);
  function winDone(j) { if (j && j.window) { S.win = j.window; S.win._skew = Date.now() / 1000 - (S.win.server_ts || Date.now() / 1000); } ctlPoll().then(() => render(true)); render(true); }
  // one confirm sheet for every act (timer start / cancel / window on-off): the 2nd tap sends, one idempotency key per sheet
  function winAct(title, lines, label, cls, path, body) {
    sheet(`<div class="p2t">${esc(title)}</div><div class="mrows">${lines.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("")}</div>
      <div class="ro p2msg" id="p2msg"></div><button class="btn ${cls}" id="p2go" style="width:100%;margin-top:12px">${esc(label)}</button>`);
    const go = $("#p2go"), key = idem();
    go.onclick = async () => {
      if (go.disabled) return; go.disabled = true; go.classList.add("dis"); go.textContent = "Sending…"; setMsg("Sending to the desk…", "busy");
      const r = await api(path, Object.assign({}, body, { idem: key }), 20000);
      if (r.status === 200 && r.j.ok) { go.textContent = "Done ✓"; setMsg(apiText(r.j) || "Done.", "ok"); haptic("success"); winDone(r.j); }
      else { go.textContent = "Not done"; setMsg(apiErr(r), "err"); haptic("error"); }
    };
  }
  function winTimer(kind, m) {
    if (m === "c") {
      sheet(`<div class="p2t">${kind === "pause" ? "Pause new buys" : "Allow buys only for"}…</div><div class="ro">Minutes (5 to 1440), or a Rome time like 01:30.</div>
        <input id="p2val" class="livein p2in" type="text" inputmode="text" placeholder="90 or 01:30" autocomplete="off" autocapitalize="off" spellcheck="false">
        <div class="ro p2msg" id="p2msg"></div><button class="btn primary" id="p2go" style="width:100%;margin-top:12px">Review</button>`);
      $("#p2go").onclick = () => { const v = $("#p2val").value.trim();
        if (/^\d{1,4}$/.test(v) && +v >= 5 && +v <= 1440) return winTimer(kind, +v);
        const c = v.replace(".", ":").match(/^([01]?\d|2[0-3]):([0-5]\d)$/); if (c) return winUntil(kind, `${c[1].padStart(2, "0")}:${c[2]}`);
        setMsg("Type minutes (5–1440) or a time like 01:30", "err"); };
      return;
    }
    const end = srvNow() + m * 60;
    winAct(kind === "pause" ? `Pause new buys for ${durTxt(m)}?` : `Allow buys for the next ${durTxt(m)}?`,
      [["Until", `${romeHM(end)} Rome time`], ["Then", kind === "pause" ? "buys allowed again" : "new buys stop until you tap Resume"], ["Sells / stops", "keep running"], ["Mode", curMode() === "LIVE" ? "🟢 LIVE" : "🧪 PAPER"]],
      kind === "pause" ? `Confirm: pause buys until ${romeHM(end)}` : `Confirm: buys until ${romeHM(end)}`, kind === "pause" ? "red" : "primary", "/api/buytimer", { kind, minutes: m });
  }
  function winUntil(kind, hhmm) {
    winAct(kind === "pause" ? `Pause new buys until ${hhmm}?` : `Stop buys at ${hhmm}?`,
      [["Until", `${hhmm} Rome time (next time it's ${hhmm})`], ["Then", kind === "pause" ? "buys allowed again" : "new buys stop until you tap Resume"], ["Sells / stops", "keep running"]],
      kind === "pause" ? `Confirm: pause buys until ${hhmm}` : `Confirm: stop buys at ${hhmm}`, kind === "pause" ? "red" : "primary", "/api/buytimer", { kind, until: hhmm });
  }
  function winCancel() {
    const t = S.win && S.win.timer; if (!t) return;
    winAct(t.kind === "stopped" ? "Resume new buys?" : "Cancel the buy timer?", [["Timer", t.kind === "pause" ? `paused until ${romeHM(t.until_ts)}` : t.kind === "allow" ? `buys until ${romeHM(t.until_ts)}` : "buys stopped"], ["After", "normal rules (window / 24-7)"]],
      t.kind === "stopped" ? "Confirm: resume buys" : "Confirm: cancel timer", "primary", "/api/buytimer", { kind: "cancel" });
  }
  function winToggle() {
    const w = S.win; if (!w) return; const on = !w.enabled;
    winAct(on ? "Turn the trading window ON?" : "Turn the trading window OFF?",
      on ? [["New buys", `only ${w.start}–${w.end} Rome time`], ["At " + w.end, "the desk sells every open position"], ["Right now", w.in_hours ? "inside the hours: buys go on" : "outside the hours: new buys stop now, no sell-off now"]]
         : [["New buys", "24/7"], ["Sell-off", `none at ${w.end}`], ["Saved hours", `${w.start}–${w.end} (kept)`]],
      on ? "Confirm: window ON" : "Confirm: buys 24/7", "red", "/api/time_set", { on });
  }
  async function winSave() {
    const a = ($("#wa") || {}).value, b = ($("#wb") || {}).value; if (!a || !b) return toast("Pick both times");
    sheet(`<div class="p2t">Window hours</div><div class="ro p2msg" id="p2msg" data-k="busy">Asking the desk…</div><button class="btn dis" id="p2go" style="width:100%;margin-top:12px" disabled>…</button>`);
    const r = await api("/api/window_hours", { start: a, end: b }); const p = r.status === 200 && r.j.proposal;
    if (!p) { const g = $("#p2go"); if (g) { g.textContent = "Not changed"; } return setMsg(r.status === 200 ? apiText(r.j) : apiErr(r), "err"); }
    setMsg(apiText(r.j), ""); confirmStep(p.pid, `Confirm: ${p.new} Rome time`, "red", (j, ok) => { if (ok) winDone(j); });
  }

  // ---- ✦ STARSHIP MODE (2026-11-15). Same Telegram handler: /starship on | off | for 2h. Ships OFF; only Dustin turns it
  // on, through the confirm sheet (LIVE = a real-money warning). Settings edit through the normal /set confirm (openSet).
  async function loadStarship() {
    const r = await api("/api/starship"); S.ssErr = r.status === 200 ? null : apiErr(r);
    if (r.status === 200 && r.j.starship) ssSet(r.j.starship);
    if (S.stack.length && S.stack[S.stack.length - 1].kind === "starship") render(true);
  }
  function ssSet(x) { S.ss = x; S.ss._skew = Date.now() / 1000 - (x.server_ts || Date.now() / 1000); }
  const ssNow = () => Date.now() / 1000 - ((S.ss && S.ss._skew) || 0);
  function ssState() { const c = (S.ctl.s || {}).starship; return S.ss ? { enabled: S.ss.enabled, until_ts: S.ss.until_ts } : c || null; }
  function viewerLine() {
    const v = (S.ctl.s || {}).viewer; if (!v) return "Read-only link to forward · Telegram: /viewer";
    if (!v.active) return "OFF · send /viewer in Telegram to make a read-only link";
    return `ON since ${romeHM(v.created_ts)} Rome · ${v.first_open_ts ? "opened " + romeHM(v.first_open_ts) : "not opened yet"} · ${v.devices || 0} alert device${v.devices === 1 ? "" : "s"} · /viewer revoke`;
  }
  function ssAccountLine() {
    const x = ssState(); if (!x) return "Riskier sniper mode · OFF by default";
    return x.enabled ? `ON${x.until_ts ? " · until " + romeHM(x.until_ts) + " Rome" : " · no timer"} · half size, tight stop` : "OFF · riskier sniper mode for more trades";
  }
  function ssHomeCard() {
    const x = ssState();
    if (!x) { if (!S.ssAsked && ctlAuth()) { S.ssAsked = true; ctlPoll().then(() => { if (S.tab === "home") render(true); }); } return ""; }
    if (!x.enabled) return `<button class="sshome off" data-act="starship"><span class="ssico">${STAR}</span><div class="tx"><div class="t1">Starship Mode <span class="sspill">OFF</span></div><div class="t2">Riskier sniper mode · tap to see it</div></div><span class="ter">›</span></button>`;
    return `<button class="sshome on" data-act="starship"><span class="ssico lift">${STAR}</span><div class="tx"><div class="t1">Starship Mode <span class="sspill on">ON</span></div><div class="t2">${x.until_ts ? `Lands in <b data-sscd="${x.until_ts}">${fmtLeft(x.until_ts - ssNow())}</b> · ${romeHM(x.until_ts)} Rome` : "No timer · until you land it"}${curMode() === "LIVE" ? " · LIVE real money" : ""}</div></div><span class="ter">›</span></button>`;
  }
  function ssPnl(st) {
    const wr = (a) => a.win_rate == null ? "–" : Math.round(a.win_rate) + "%", cell = (a) => `<b class="${a.net_usd > 0 ? "up" : a.net_usd < 0 ? "down" : ""}">${signedMoney(a.net_usd)}</b>`;
    const row = (lab, a, b) => `<tr><th>${lab}</th><td>${a}</td><td>${b}</td></tr>`, s = st.starship, n = st.normal;
    return `<div class="sspnl glass"><table><thead><tr><th></th><th>✦ Starship</th><th>Normal</th></tr></thead><tbody>
      ${row("Trades today", s.today.trades, n.today.trades)}${row("Win rate today", wr(s.today), wr(n.today))}${row("Net P&amp;L today", cell(s.today), cell(n.today))}
      ${row("Trades all-time", s.all.trades, n.all.trades)}${row("Win rate all-time", wr(s.all), wr(n.all))}${row("Net P&amp;L all-time", cell(s.all), cell(n.all))}
      </tbody></table><div class="t2">${st.open} Starship position${st.open === 1 ? "" : "s"} open · ${esc(st.mode)} · today = Rome calendar day · win rate on closed trades</div></div>`;
  }
  function viewStarship() {
    const x = S.ss, head = backBar("Account") + `<h1 class="title">✦ Starship Mode</h1>`;
    if (!x) return head + (S.ssErr ? `<div class="empty"><b>Can't reach the desk</b>${esc(S.ssErr)}</div>` : sk(150) + sk(120) + sk(200));
    const p = x.params, nm = x.normal, live = curMode() === "LIVE";
    const hero = `<div class="sshero ${x.enabled ? "on" : ""}">
        <div class="ssstars"></div><div class="ssmark ${x.enabled ? "lift" : ""}">${STAR}</div>
        <div class="sshead"><div class="t1">${x.enabled ? "Starship is flying" : "Starship is on the pad"}</div>
          <div class="t2">${x.enabled ? (x.until_ts ? `Lands at ${romeHM(x.until_ts)} Rome time` : "No timer: until you land it or the daily loss cap") : "OFF · the desk trades normally"}</div></div>
        <button class="sw ${x.enabled ? "on" : ""} live" data-act="sstoggle" aria-pressed="${!!x.enabled}" aria-label="Starship Mode"><i></i></button>
        ${x.enabled && x.until_ts ? `<div class="sscd" data-sscd="${x.until_ts}">${fmtLeft(x.until_ts - ssNow())}</div>` : ""}
        ${x.enabled && x.buy_block ? `<div class="ssblk">No new buys right now: ${esc(x.buy_block)}. Starship waits too.</div>` : ""}
        <div class="ssbar"><span>Today ${signedMoney(x.day_pnl)}</span><span>loss cap −$${esc(p.day_loss_usd)}</span></div>
        <div class="ssmeter"><i style="width:${Math.min(100, Math.max(0, -x.day_pnl / p.day_loss_usd * 100))}%"></i></div></div>`;
    const chip = (h, lab) => `<button class="wchip" data-act="ssfor" data-h="${h}">${esc(lab)}</button>`;
    const launch = x.enabled ? `<div class="list plain wpick"><div class="row col"><div class="t1">Change the timer</div><div class="wchips">${chip(1, "1h")}${chip(2, "2h")}${chip(4, "4h")}${chip(8, "8h")}${chip(0, "No timer")}${chip("c", "Custom")}</div><div class="t2">Then Starship turns off by itself (survives desk restarts).</div></div></div>`
      : `<div class="list plain wpick"><div class="row col"><div class="t1">Launch for</div><div class="wchips">${chip(1, "1h")}${chip(2, "2h")}${chip(4, "4h")}${chip(8, "8h")}${chip(0, "No timer")}${chip("c", "Custom")}</div><div class="t2">Then it turns off by itself. You confirm first${live ? "; LIVE = real money" : ""}.</div></div></div>`;
    const prow = (k, lab, fmt, nfmt) => `<button class="row" data-act="setkey" data-k="starship.${k}" style="width:100%;text-align:left"><div class="tx"><div class="t1">${lab}</div><div class="t2">${nfmt != null ? "normal " + esc(nfmt) : "starship." + k}</div></div><span class="sv">${esc(fmt)}</span><span class="ter">›</span></button>`;
    const params = `<div class="grp">Exits &amp; size <span class="ter">· tap to change (confirm)</span></div><div class="list plain">
        ${prow("size_pct", "Size", `${p.size_pct}% of normal`, "100%")}${prow("stop_pct", "Stop loss", `−${p.stop_pct}%`, `−${nm["risk.stop_pct"]}%`)}
        ${prow("tp_x", "Take profit at", `${p.tp_x}×`, `${nm["executor.tp_x"]}×`)}${prow("tp_sell_pct", "Take profit sells", `${p.tp_sell_pct}%`, `${nm["executor.tp_sell_pct"]}%`)}
        ${prow("trail_pct", "Trail", `${p.trail_pct}%`, `${nm["executor.trail_pct"]}%`)}${prow("timeout_h", "Dead-money timeout", `${p.timeout_h}h`, `${nm["risk.timeout_h"]}h`)}</div>
      <div class="grp">Caps</div><div class="list plain">${prow("max_open", "Max open Starship positions", String(p.max_open))}
        <div class="row qrow sscap"><label>Daily loss cap $ <input id="sscap" type="number" inputmode="decimal" min="1" max="500" step="1" value="${esc(p.day_loss_usd)}"></label><button class="btn sm" data-act="sscap">Save</button></div></div>
      <div class="p2note">At a realized Starship loss of <b>$${esc(p.day_loss_usd)}</b> in one Rome day, Starship turns itself off and tells you. $1–$500, you confirm every change (change log). Telegram: /starship cap 10</div>
      <div class="grp">Earlier entries</div><div class="list plain">
        ${prow("min_score", "Analyst score cutoff", String(p.min_score), String(nm["analyst.min_score"]))}${prow("min_pool_age_min", "Youngest pool", `${p.min_pool_age_min} min`, `${nm["scanner.min_pool_age_min"]} min`)}
        ${prow("min_liquidity_usd", "Min liquidity", `$${Number(p.min_liquidity_usd).toLocaleString("en-US")}`, `$${Number(nm["scanner.min_liquidity_usd"]).toLocaleString("en-US")}`)}
        ${prow("max_h1_change_pct", "Max 1h spike", `+${p.max_h1_change_pct}%`, `+${nm["scanner.max_h1_change_pct"]}%`)}
        ${prow("dip_pct", "Dip wait", `−${p.dip_pct}% / ${p.dip_wait_min} min`, `−${nm["executor.dip_pct"]}% / ${nm["executor.dip_wait_min"]} min`)}</div>`;
    return head + hero + `<div class="grp">${x.enabled ? "Timer" : "Launch"}</div>${launch}<div class="grp">Starship vs normal</div>${ssPnl(x.stats)}${params}
      <div class="ro" style="margin-top:14px">While ON, every auto buy (Scanner → Analyst → Brain → Executor) is a Starship trade. Manual and copy buys never are. The trading window, buy timers, risk stops and the Executor's re-check + amount read-back all still apply. Open Starship positions keep their tight exits after it lands.<br>Telegram: /starship · /starship on | off · /starship for 2h · /starship settings</div>`;
  }
  setInterval(() => document.querySelectorAll("[data-sscd]").forEach((el) => {
    const left = +el.dataset.sscd - ssNow(), tx = fmtLeft(left); if (el.textContent !== tx) el.textContent = tx;
    if (left <= 0 && !S.ssEndAsk) { S.ssEndAsk = true; setTimeout(() => { S.ssEndAsk = false; loadStarship(); ctlPoll().then(() => render(true)); }, 7000); }
  }), 1000);
  // Daily loss cap: the same /set path as every setting (preview -> confirm sheet -> change_log), $1–$500
  async function ssCap() {
    const v = +(($("#sscap") || {}).value || "").replace(",", ".");
    if (!(v >= 1 && v <= 500)) return toast("Daily loss cap: $1 to $500");
    sheet(`<div class="p2t">✦ Daily Starship loss cap → $${esc(v)}</div><div class="ro">Starship turns itself off at this realized loss per Rome day.</div>
      <div class="ro p2msg" id="p2msg" data-k="busy">Asking the desk…</div><button class="btn dis" id="p2go" style="width:100%;margin-top:12px" disabled>…</button>`);
    const r = await api("/api/set", { key: "starship.day_loss_usd", value: v }); const p = r.status === 200 && r.j.proposal;
    if (!p) { const g = $("#p2go"); if (g) g.textContent = "Not changed"; return setMsg(r.status === 200 ? apiText(r.j) : apiErr(r), "err"); }
    setMsg(apiText(r.j), ""); confirmStep(p.pid, `Confirm: loss cap $${v}`, "red", (j, ok) => { if (ok) { loadStarship(); loadSettings(true); } });
  }
  function ssToggle() { const x = S.ss || ssState(); if (!x) return; if (x.enabled) return ssAsk(false, null); ssLaunch(null); }
  function ssLaunch(h) {
    if (h === "c") {
      sheet(`<div class="p2t">✦ Starship for…</div><div class="ro">Hours, 0.25 to 24 (e.g. 1.5).</div>
        <input id="p2val" class="livein p2in" type="text" inputmode="decimal" placeholder="1.5" autocomplete="off" spellcheck="false">
        <div class="ro p2msg" id="p2msg"></div><button class="btn primary" id="p2go" style="width:100%;margin-top:12px">Review</button>`);
      $("#p2go").onclick = () => { const v = +($("#p2val").value || "").replace(",", "."); if (v >= 0.25 && v <= 24) return ssAsk(true, v); setMsg("Type hours from 0.25 to 24", "err"); };
      return;
    }
    ssAsk(true, h);
  }
  async function ssAsk(on, hours) {
    if (!canCtl()) return toast("No control token on this device");
    const live = curMode() === "LIVE";
    sheet(`<div class="p2t">${on ? "✦ Launch Starship Mode" + (hours ? ` for ${hours}h` : "") + "?" : "Land Starship Mode (OFF)?"}</div>
      ${on && live ? `<div class="p2note live sswarn"><b>⚠️ LIVE · REAL MONEY.</b> Starship buys earlier, riskier coins, more often, with a tight stop: expect more small losses. Half size by default, max ${esc((S.ss && S.ss.params.max_open) || 2)} open, auto-off at the daily loss cap.</div>` : ""}
      <div class="mrows" id="p2rows">${sk(36)}</div><div class="ro p2msg" id="p2msg" data-k="busy">Asking the desk…</div>
      <button class="btn dis" id="p2go" style="width:100%;margin-top:12px" disabled>…</button>`);
    const r = await api("/api/starship_set", on ? (hours ? { on: true, hours } : { on: true }) : { on: false });
    const rows = $("#p2rows"); if (!rows) return; const p = r.status === 200 && r.j.proposal;
    if (!p) { rows.innerHTML = ""; const g = $("#p2go"); if (g) g.textContent = "Not changed"; return setMsg(r.status === 200 ? apiText(r.j) : apiErr(r), "err"); }
    const q = p.params || {};
    rows.innerHTML = on ? `<div><span>Until</span><b>${p.until_ts ? romeHM(p.until_ts) + " Rome time, then OFF" : "you land it (or the loss cap)"}</b></div>
        <div><span>Size</span><b>${esc(q.size_pct)}% of normal</b></div><div><span>Exits</span><b>stop −${esc(q.stop_pct)}% · TP ${esc(q.tp_x)}×</b></div>
        <div><span>Caps</span><b>max ${esc(q.max_open)} open · −$${esc(q.day_loss_usd)}/day</b></div>${modeRow(p.mode)}`
      : `<div><span>New buys</span><b>normal rules again</b></div><div><span>Open Starship</span><b>keep their tight exits</b></div>${modeRow(p.mode)}`;
    setMsg(apiText(r.j), "");
    confirmStep(p.pid, on ? (p.live ? "Confirm: Starship ON · real money" : "Confirm: Starship ON") : "Confirm: Starship OFF", on ? "red" : "primary", (j, ok) => {
      if (ok && j.starship) ssSet(j.starship); ctlPoll().then(() => render(true)); render(true); });
  }


  // ---- 30 Nov: Trading wallet (the desk's own Jupiter Ultra hot wallet). OWNER ONLY: needs the APP_TOKEN on this device
  // (never Telegram initData, never a viewer link). Withdraw = 2 steps (form -> exact review -> send). Export key = type
  // EXPORT -> key shown in memory only (never stored), auto-hidden after 60 s and when you leave the page.
  const hwOwner = () => !S.viewer && !!DeskCrypto.appToken();
  async function hwFetch(path, body, ms) {
    const t = DeskCrypto.appToken(); if (!t || S.viewer) return { status: 401, j: { error: "owner_only" } };
    const ac = new AbortController(), tm = setTimeout(() => ac.abort(), ms || 20000);
    try {
      const r = await fetch(API + path, { method: body ? "POST" : "GET", mode: "cors", cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer", signal: ac.signal,
        headers: Object.assign({ Authorization: "Bearer " + t }, body ? { "Content-Type": "application/json" } : {}), body: body ? JSON.stringify(body) : undefined });
      let j = {}; try { j = await r.json(); } catch {}
      return { status: r.status, j };
    } catch { return { status: 0, j: { error: "unreachable" } }; } finally { clearTimeout(tm); }
  }
  S.hw = { w: null, err: null, key: null, keyTimer: null };
  addEventListener("popstate", () => { if (S.hw.key) { hwHideKey(); closeSheet(); } });
  document.addEventListener("visibilitychange", () => { if (document.hidden && S.hw.key) { hwHideKey(); closeSheet(); } });
  function hwHideKey() { if (S.hw.keyTimer) clearTimeout(S.hw.keyTimer); S.hw.key = null; S.hw.keyTimer = null; const el = $("#hwkey"); if (el) el.remove(); }
  async function loadHotWallet() {
    S.hw.err = null;
    const r = await hwFetch("/api/jupiter/wallet");
    if (r.status === 200) S.hw.w = r.j; else S.hw.err = r.status === 401 ? "This device has no owner control token." : (r.j.error || "Can't reach the desk");
    if (S.stack.length && S.stack[S.stack.length - 1].kind === "hotwallet") render(true);
  }
  const hwNum = (v, d) => v == null ? "…" : Number(v).toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: Math.min(2, d) });
  function viewHotWallet() {
    const head = backBar("Settings") + `<h1 class="title">Trading wallet</h1>`;
    if (!hwOwner()) return head + `<div class="empty"><b>Owner only</b>Open your Devout Keeper link with the control token on this phone.</div>`;
    const w = S.hw.w;
    if (!w) return head + (S.hw.err ? `<div class="empty"><b>Can't load the wallet</b>${esc(S.hw.err)}</div>` : sk(60) + sk(60));
    const venue = w.venue === "jupiter_ultra" ? "Jupiter Ultra (FOMO fallback " + (w.fomo_fallback ? "on" : "off") + ")" : "FOMO";
    return head + `<div class="ro">Devout Keeper's own Solana hot wallet on the server. New LIVE buys run on Jupiter Ultra from here once it holds USDC + a little SOL; until then they stay on FOMO.</div>
      <div class="grp">Deposit address</div><div class="list plain">
        <div class="row"><div class="tx"><div class="t1" style="word-break:break-all;font-family:ui-monospace,monospace;font-size:13px">${esc(w.address || "no wallet yet")}</div><div class="t2">Send USDC (Solana) and ~0.05 SOL for fees</div></div>
        ${w.address ? `<button class="btn" data-act="hwcopy">Copy</button>` : ""}</div></div>
      <div class="grp">Balances</div><div class="list plain">
        <div class="row"><div class="tx"><div class="t1">USDC</div></div><span class="sv">${hwNum(w.usdc, 2)}</span></div>
        <div class="row"><div class="tx"><div class="t1">SOL</div></div><span class="sv">${hwNum(w.sol, 6)}</span></div>
        <div class="row"><div class="tx"><div class="t1">Buys execute on</div></div><span class="sv">${esc(venue)}</span></div>
        <button class="row" data-act="hwrefresh" style="width:100%;text-align:left"><div class="tx"><div class="t1">Refresh balances</div></div><span class="ter">↻</span></button></div>
      <div class="grp">Owner actions</div><div class="list plain">
        <button class="row" data-act="hwwithdraw" style="width:100%;text-align:left"><div class="tx"><div class="t1">Withdraw funds</div><div class="t2">Send USDC or SOL out to an address you choose · 2-step confirm</div></div><span class="ter">›</span></button>
        <button class="row" data-act="hwexport" style="width:100%;text-align:left"><div class="tx"><div class="t1">Export private key</div><div class="t2">For Phantom / Solflare · type EXPORT to confirm · shown once, auto-hides</div></div><span class="ter">›</span></button></div>`;
  }
  function hwWithdraw() {
    if (!hwOwner()) return toast("Owner only");
    sheet(`<div class="p2t">Withdraw funds</div><div class="ro">From Devout Keeper's trading wallet. Double-check the address: Solana transfers can't be undone.</div>
      <div class="btns"><button class="btn primary" data-hwa="USDC">USDC</button><button class="btn" data-hwa="SOL">SOL</button></div><input type="hidden" id="hwasset" value="USDC">
      <input id="hwamt" class="livein p2in" inputmode="decimal" type="text" placeholder="Amount" autocomplete="off">
      <input id="hwdest" class="livein p2in" type="text" placeholder="Destination Solana address" autocomplete="off" autocapitalize="off" spellcheck="false">
      <div class="ro p2msg" id="p2msg"></div><button class="btn primary" id="hwreview" style="width:100%;margin-top:12px">Review withdrawal</button>`);
    document.querySelectorAll("[data-hwa]").forEach((b) => b.onclick = () => { $("#hwasset").value = b.dataset.hwa; document.querySelectorAll("[data-hwa]").forEach((y) => y.classList.toggle("primary", y === b)); });
    $("#hwreview").onclick = () => {
      const asset = $("#hwasset").value, amount = Number(($("#hwamt").value || "").trim().replace(",", ".")), dest = ($("#hwdest").value || "").trim();
      if (!(amount > 0)) return setMsg("Type an amount above 0", "err");
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(dest)) return setMsg("That isn't a Solana address", "err");
      const w = S.hw.w || {}; const avail = asset === "USDC" ? w.usdc : w.sol;
      if (avail != null && amount > avail) return setMsg(`Only ${hwNum(avail, 6)} ${asset} available`, "err");
      sheet(`<div class="p2t">Confirm withdrawal</div><div class="ro">Step 2 of 2. This sends real funds on Solana.</div>
        <div class="list plain"><div class="row"><div class="tx"><div class="t1">Asset</div></div><span class="sv">${esc(asset)}</span></div>
        <div class="row"><div class="tx"><div class="t1">Amount</div></div><span class="sv">${esc(String(amount))}</span></div>
        <div class="row"><div class="tx"><div class="t1">To</div><div class="t2" style="word-break:break-all;font-family:ui-monospace,monospace">${esc(dest)}</div></div></div></div>
        <div class="ro p2msg" id="p2msg"></div><button class="btn red" id="hwsend" style="width:100%;margin-top:12px">Send ${esc(String(amount))} ${esc(asset)}</button>`);
      const go = $("#hwsend");
      go.onclick = async () => {
        go.disabled = true; go.textContent = "Sending…";
        const r = await hwFetch("/api/jupiter/withdraw", { asset, amount, destination: dest, confirm: true }, 90000);
        if (r.status === 200 && r.j.ok) { setMsg(`Sent. Tx ${esc(r.j.signature)}`, "ok"); go.textContent = "Done"; loadHotWallet(); haptic("success"); }
        else if (r.status === 202) { setMsg(`Sent, not confirmed yet. Tx ${esc(r.j.signature || "")}`, "err"); go.textContent = "Sent"; }
        else { setMsg(r.j.message || r.j.error || "The desk said no", "err"); go.disabled = false; go.textContent = "Try again"; }
      };
    };
  }
  function hwExport() {
    if (!hwOwner()) return toast("Owner only");
    sheet(`<div class="p2t">Export private key</div><div class="ro">Anyone with this key controls the trading wallet and its funds. Only import it into your own Phantom / Solflare. Type <b>EXPORT</b> to continue.</div>
      <input id="hwphrase" class="livein p2in" type="text" placeholder="EXPORT" autocomplete="off" autocapitalize="characters" spellcheck="false">
      <div class="ro p2msg" id="p2msg"></div><button class="btn red" id="hwexgo" style="width:100%;margin-top:12px">Show private key</button>`).onclose = hwHideKey;
    const go = $("#hwexgo");
    go.onclick = async () => {
      if (($("#hwphrase").value || "").trim() !== "EXPORT") return setMsg("Type EXPORT exactly", "err");
      go.disabled = true; go.textContent = "Checking…";
      const r = await hwFetch("/api/jupiter/export-key", { confirm: true, confirm_phrase: "EXPORT" });
      if (!(r.status === 200 && r.j.private_key)) { go.disabled = false; go.textContent = "Show private key"; return setMsg(r.status === 429 ? "Too many exports this hour" : (r.j.message || r.j.error || "The desk said no"), "err"); }
      S.hw.key = r.j.private_key; r.j.private_key = null;
      go.remove(); $("#hwphrase").remove();
      setMsg("Shown for 60 s. Phantom / Solflare → Add wallet → Import private key.", "ok");
      const box = document.createElement("div"); box.id = "hwkey";
      box.innerHTML = `<div class="row" style="margin-top:10px"><div class="tx"><div class="t1" style="word-break:break-all;font-family:ui-monospace,monospace;font-size:12px;user-select:all"></div></div></div>
        <div class="btns"><button class="btn" id="hwkcopy">Copy key</button><button class="btn red" id="hwkhide">Hide</button></div>`;
      box.querySelector(".t1").textContent = S.hw.key;        // textContent: never parsed as HTML
      $("#p2msg").after(box);
      $("#hwkcopy").onclick = async () => { try { await navigator.clipboard.writeText(S.hw.key || ""); toast("Key copied. Paste it only into your wallet app"); } catch { toast("Copy failed: select and copy by hand"); } };
      $("#hwkhide").onclick = () => { hwHideKey(); closeSheet(); };
      S.hw.keyTimer = setTimeout(() => { hwHideKey(); closeSheet(); toast("Private key hidden"); }, 60000);
    };
  }
  // ---- Settings (/set): same keys, limits and validation as Telegram (the desk checks; the form only helps)
  async function loadSettings(force) {
    if (S.setList && !force) return; S.setList = S.setList || null; S.setErr = null;
    const r = await api("/api/settings"); if (r.status === 200) S.setList = r.j.settings; else S.setErr = apiErr(r);
    if (S.stack.length && S.stack[S.stack.length - 1].kind === "settings") render(true);
  }
  const showVal = (x) => x.masked ? (x.value ? "set" : "not set") : x.type === "bool" ? (x.value ? "on" : "off") : Array.isArray(x.value) ? x.value.join(", ") : String(x.value);
  function viewSettings() {
    if (!S.setList) return backBar("Account") + `<h1 class="title">Settings</h1>` + (S.setErr ? `<div class="empty"><b>Can't load settings</b>${esc(S.setErr)}</div>` : sk(60) + sk(60) + sk(60));
    const groups = {}; S.setList.forEach((x) => (groups[x.group] = groups[x.group] || []).push(x));
    const order = ["risk", "brain", "executor", "analyst", "scanner", "starship", "social", "desk", "browser"];
    return backBar("Account") + `<h1 class="title">Settings</h1><div class="ro">Same settings and limits as /set in Telegram. Every change asks you to confirm, lands in the change log and Telegram confirms it.</div>
      ${hwOwner() ? `<div class="grp">Trading wallet</div><div class="list plain"><button class="row" data-act="hotwallet" style="width:100%;text-align:left"><div class="tx"><div class="t1">Jupiter Ultra trading wallet</div><div class="t2">Deposit address · balances · withdraw · export key</div></div><span class="ter">›</span></button></div>` : ""}
      ${order.filter((g) => groups[g]).map((g) => `<div class="grp">${esc(g.replace("_", " "))}</div><div class="list plain">${groups[g].map((x) => `<button class="row" data-act="setkey" data-k="${esc(x.key)}" style="width:100%;text-align:left"><div class="tx"><div class="t1">${esc(x.alias || x.key.split(".")[1].replace(/_/g, " "))}</div><div class="t2">${esc(x.key)}${x.range ? " · " + esc(x.range) : ""}</div></div><span class="sv">${esc(showVal(x))}</span><span class="ter">›</span></button>`).join("")}</div>`).join("")}`;
  }
  function openSet(key) {
    const x = (S.setList || []).find((s) => s.key === key); if (!x) return;
    const num = x.type === "int" || x.type === "float";
    const input = x.type === "bool" ? `<div class="btns"><button class="btn ${x.value ? "primary" : ""}" data-p2b="true">On</button><button class="btn ${!x.value ? "primary" : ""}" data-p2b="false">Off</button></div><input type="hidden" id="p2val" value="${x.value ? "true" : "false"}">`
      : `<input id="p2val" class="livein p2in" ${num ? `inputmode="decimal" type="text"` : `type="text"`} value="${x.masked ? "" : esc(showVal(x))}" placeholder="${x.type === "time" ? "HH:MM" : ""}" autocomplete="off" autocapitalize="off" spellcheck="false">`;
    sheet(`<div class="p2t">${esc(x.alias || x.key)}</div><div class="ro">${esc(x.key)} · now <b>${esc(showVal(x))}</b>${x.range ? " · " + esc(x.range) : ""}</div>${input}
      <div class="ro p2msg" id="p2msg"></div><button class="btn primary" id="p2go" style="width:100%;margin-top:12px">Review change</button>`);
    document.querySelectorAll("[data-p2b]").forEach((b) => b.onclick = () => { $("#p2val").value = b.dataset.p2b; document.querySelectorAll("[data-p2b]").forEach((y) => y.classList.toggle("primary", y === b)); });
    const go = $("#p2go");
    go.onclick = async () => {
      const v = $("#p2val").value.trim(); if (!v) return setMsg("Type a value", "err");
      go.disabled = true; go.textContent = "Checking…";
      const r = await api("/api/set", { key, value: v });
      const p = r.status === 200 && r.j.proposal;
      if (!p) { go.disabled = false; go.textContent = "Review change"; return setMsg(r.status === 200 ? apiText(r.j) : apiErr(r), "err"); }
      setMsg(apiText(r.j), ""); const inp = $("#p2val"); if (inp) inp.disabled = true;
      confirmStep(p.pid, "Confirm change", "red", (j, ok) => { if (ok) { loadSettings(true); if (S.ss) loadStarship(); } });
    };
  }

  // ---- Social: invite (links.py SIGNUP_URL from the desk), copy traders on/off (copy_on, same as /copy), withdraw note
  async function loadSocial(force) {
    if (S.social && !force) return;
    const inv = await api("/api/invite");
    S.social = { invite: inv.status === 200 ? ((inv.j.messages || [])[0] || {}).links || [] : null };
    render(true);
  }
  function viewSocial() {
    const so = S.social, inv = so && so.invite && so.invite[0];
    return backBar("Account") + `<h1 class="title">Social</h1>
      <div class="grp">Invite</div><div class="list plain"><div class="row"><div class="tx"><div class="t1">Invite a friend to FOMO</div><div class="t2">${inv ? esc(inv.url.replace(/^https:\/\//, "")) : so ? "–" : "loading…"}</div></div>${inv ? `<button class="btn sm primary" data-act="p2invite">Share</button>` : ""}</div></div>
      <div class="grp">Withdraw</div><div class="list plain">${jupOn(S.state) ? `${hwOwner() ? `<button class="row" data-act="hotwallet" style="width:100%;text-align:left"><div class="tx"><div class="t1">Withdraw from the Jupiter Ultra wallet</div><div class="t2">Owner only · Settings › Jupiter Ultra trading wallet</div></div><span class="ter">›</span></button>` : `<div class="row"><div class="tx"><div class="t1">Withdraw from the Jupiter Ultra wallet</div><div class="t2">Owner only, from Devout Keeper Settings</div></div></div>`}` : ""}<div class="row"><div class="tx"><div class="t1">Withdraw in FOMO yourself</div><div class="t2">${jupOn(S.state) ? "Only if you still hold funds on FOMO (fallback venue)." : "The desk never withdraws. Open FOMO and withdraw there."}</div></div></div></div>`;
  }
  function setv(key) { const g = (S.files.settings || {}).groups || {}; for (const rows of Object.values(g)) for (const r of rows) if (r.key === key) return r.value; return null; }
  function curMode() { return (S.ctl.s && S.ctl.st === "ok" && S.ctl.s.mode) || (S.files.account && S.files.account.mode) || (S.state && S.state.mode); }
  function openMode(to) {
    const cur = curMode(); if (!to || to === cur) return;
    if (!ctlAuth()) { S.ctl.st = "notoken"; render(); toast("No control token on this device"); return; }
    const cs = S.ctl.st === "ok" ? S.ctl.s : null;
    const sh = $("#sheet"), live = to === "LIVE";
    const pb = (cs && cs.per_buy) || {}, lc = (cs && cs.loss_cap) || {};
    const rp = pb.risk_pct ?? setv("brain.risk_per_trade_pct"), mn = pb.min_usd ?? setv("brain.min_ticket_usd"), mx = pb.max_usd ?? setv("brain.max_ticket_usd"), nl = lc.night_loss_stop_pct ?? setv("risk.night_loss_stop_pct"), sp = lc.stop_pct ?? setv("risk.stop_pct");
    const nsb = S.state && S.state.night_start_balance;
    sh.innerHTML = `<div class="in"><div class="grab"></div><div style="font:700 20px var(--disp);margin-bottom:6px">${live ? "🟢 Switch to LIVE" : "🧪 Switch to PAPER"}</div>
      ${live ? `<div class="mrows">
          <div><span>Per buy</span><b>${rp != null ? esc(rp) + "% of cash" : "–"}${mn != null && mx != null ? ` · ${money(+mn)}–${money(+mx)}` : ""}</b></div>
          <div><span>Stop per trade</span><b>${sp != null ? "-" + esc(sp) + "%" : "–"}</b></div>
          <div><span>Loss limit for the night</span><b>${nl != null ? "new buys pause at -" + esc(nl) + "%" : "–"}${nl != null && nsb ? ` (≈ ${money(nsb * (1 - nl / 100))})` : ""}</b></div>
          <div><span>First live buy</span><b>60 s after the switch</b></div></div>
        <div class="ro" style="margin:10px 0 6px">LIVE trades real money. The desk refuses unless you unlocked LIVE on the server yourself.</div>
        <input id="livein" class="livein" placeholder="Type LIVE" autocomplete="off" autocapitalize="characters" spellcheck="false">`
      : `<div class="ro" style="margin:4px 0 6px">Instant. Open positions keep being managed (stops, take profit, trail) until they close; new buys are paper.</div>`}
      <button class="btn ${live ? "red" : "primary"} dis" id="modego" style="width:100%;margin-top:12px" disabled>${live ? "Switch to LIVE" : "Switch to PAPER"}</button>
      <div class="ro modemsg" id="modemsg" style="margin-top:10px">${cs ? "" : "The desk hasn't answered yet: you can still try, the desk checks everything itself."}</div>
      <button class="btn" style="width:100%;margin-top:12px" data-act="closesheet">Close</button></div>`;
    sh.hidden = false; sh.onclick = (e) => { if (e.target === sh) sh.hidden = true; };
    const go = $("#modego"), inp = $("#livein");
    const ready = () => !live || (inp && inp.value === "LIVE");
    const upd = () => { const ok = ready(); go.disabled = !ok; go.classList.toggle("dis", !ok); };
    if (inp) inp.addEventListener("input", upd); upd();
    const msg = (t, k) => { const m = $("#modemsg"); m.textContent = t; m.dataset.k = k || ""; };
    go.onclick = async () => { if (!ready()) return; go.disabled = true; go.classList.add("dis"); go.textContent = "Switching…"; msg("Switching…", "busy");
      let r = null;
      try { r = await MODE_SEND(to, live ? inp.value : undefined); } catch { r = null; }
      if (r && r.ok) {
        await ctlPoll(); const s = S.ctl.s || {};
        go.textContent = "Done ✓";
        msg(live ? `Switched to LIVE. ${s.switch_pending ? "The desk restarts into LIVE as soon as nothing is in flight; " : ""}first live buy 60 s after the switch. Telegram confirms.`
          : `Switched to PAPER. No new live buys from now; ${s.open_positions ? `${s.open_positions} open LIVE position${s.open_positions === 1 ? " is" : "s are"} still managed until closed` : "the desk restarts into PAPER in a moment"}. Telegram confirms.`, "ok");
        render(); return;
      }
      go.textContent = live ? "Switch to LIVE" : "Switch to PAPER";
      msg(!r ? "Network error: the desk didn't answer. Nothing changed; try again." : r.locked ? "Live is locked on the server" : r.status === 401 ? "The desk refused this device's token. Nothing changed." : r.status === 429 ? "Too many tries: wait a few minutes. Nothing changed." : r.error === "confirm_required" ? "Type LIVE to confirm" : "Not switched. Nothing changed.", "err");
      upd(); };
  }
  function openSell(mint) {
    const c = S.files["coin/" + mint] || {}, s = sym(c.symbol, mint), sh = $("#sheet");
    sh.innerHTML = `<div class="in"><div class="grab"></div><div style="font:600 20px var(--disp);margin-bottom:12px">Sell ${s}</div>
      <div class="btns" style="margin-top:0">${[25, 50, 100].map((p) => `<button class="btn dis" disabled>${p}%</button>`).join("")}</div>
      <button class="btn red dis" style="width:100%;margin-top:10px" disabled>Confirm sell</button>
      <div class="ro" style="font-size:13px;margin-top:10px">Plan B has no server to POST to. Send "sell ${s} 50" in Telegram (STEP 11); Executor clicks it and verifies.</div>
      <button class="btn" style="width:100%;margin-top:12px" data-act="closesheet">Close</button></div>`;
    sh.hidden = false; sh.onclick = (e) => { if (e.target === sh) sh.hidden = true; };
  }
  function openFull() {
    if (!S.screenUrl) return;
    const f = $("#full"), scr = S.state && S.state.screen, mint = scr && (scr.mint || scr.token);
    const link = coinHref(scr && scr.link, mint) || (mint ? jupUrl(mint) : fomoLink(scr && scr.link));
    f.innerHTML = `<div class="bar2"><button class="back" id="fclose">${ICON.back}Done</button><div style="flex:1"></div>${link ? `<a class="fomo" href="${esc(link)}" target="_blank" rel="noopener noreferrer">Open on ${venueName()}</a>` : ""}</div><img src="${S.screenUrl}" alt="">`;
    f.hidden = false; const img = $("img", f);
    let scale = 1, tx = 0, ty = 0, pts = new Map(), d0 = 0, s0 = 1, last = null;
    const apply = () => (img.style.transform = `translate(calc(-50% + ${tx}px), calc(-50% + ${ty}px)) scale(${scale})`);
    f.onpointerdown = (e) => { pts.set(e.pointerId, e); if (pts.size === 2) { const [a, b] = [...pts.values()]; d0 = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); s0 = scale; } last = e; };
    f.onpointermove = (e) => { if (!pts.has(e.pointerId)) return; pts.set(e.pointerId, e);
      if (pts.size === 2) { const [a, b] = [...pts.values()]; scale = Math.min(5, Math.max(1, s0 * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / d0)); }
      else if (scale > 1 && last) { tx += e.clientX - last.clientX; ty += e.clientY - last.clientY; }
      last = e; apply(); };
    f.onpointerup = f.onpointercancel = (e) => { pts.delete(e.pointerId); if (scale === 1) { tx = ty = 0; apply(); } };
    $("#fclose").onclick = () => { f.hidden = true; f.innerHTML = ""; };
  }

  // ---------- Add to Home Screen hint (Safari only, link still in the URL so the icon keeps it) ----------
  function showA2hs() {
    if (document.getElementById("a2hs")) return;
    const d = document.createElement("div"); d.id = "a2hs";
    d.innerHTML = `<span>Now tap <b>Share</b> → <b>Add to Home Screen</b>. The icon keeps your private desk link.</span><button aria-label="Close">✕</button>`;
    d.querySelector("button").onclick = () => { d.remove(); localStorage.setItem("desk.a2hs.off", "1"); };
    document.body.appendChild(d);
  }

  // ---------- replay: the player lives in replay.js (MEM-22) ----------
  const hasReplay = (m) => (((S.files["replay/index"] || {}).trades) || []).some((t) => t.mint === m);
  Replay.init({ S, getFile, openCoin: (m) => { go("home"); push({ kind: "coin", mint: m }); } });

  // ---------- guide: guide.html from the same site in a full-screen view (Close returns to the app) ----------
  function openGuide() {
    if ($("#guidev")) return;
    const d = document.createElement("div"); d.id = "guidev"; d.className = "guidev";
    d.innerHTML = `<div class="gbar"><button data-gclose>✕ Close</button><b>Devout Keeper — how it works</b><a href="guide.html" target="_blank" rel="noopener">Open ↗</a></div><iframe src="guide.html" title="Devout Keeper guide"></iframe>`;
    d.querySelector("[data-gclose]").onclick = () => { d.remove(); if (history.state && history.state.guide) history.back(); };
    document.body.appendChild(d); history.pushState({ d: S.stack.length, guide: 1 }, "");
  }
  addEventListener("popstate", () => { const g = $("#guidev"); if (g) g.remove(); });

  // ---------- effects preview (#fx=demo or Account > Replay effects): local only, no data written, no calls to the desk ----------
  // Plays buy -> take profit -> stop -> trail on Home, 2.5 s apart, over one clearly fake sample row that only exists in the DOM.
  const fxFlag = () => /[#&]fx=demo\b/.test(location.hash);
  function stripFxFlag() {     // drop only fx=demo from the hash; a #d= link stays exactly as it was
    if (!fxFlag()) return;
    const h = location.hash.slice(1).split("&").filter((x) => x && x !== "fx=demo").join("&");
    history.replaceState(history.state, "", location.pathname + location.search + (h ? "#" + h : ""));
  }
  const DEMO = { buy: ["Buy", "silver pulse"], tp: ["Win", "chrome burst"], stop: ["Stop loss", "rose pulse + shake"], sell: ["Exit", "silver ring"] };
  const demoRow = () => `<div class="prow gain demo" id="demorow"><div class="pic">★</div>
      <div class="ptx"><div class="psym">SAMPLE <span class="tag demo">PREVIEW</span></div><div class="psub">Not a real position · no trade</div></div>
      <div class="ppl"><div class="pval">$0.00</div><div class="pchg mut">effects demo</div></div></div>`;
  async function fxDemo() {
    if (S.demo) return;
    if (!S.state) { toast("Open your desk link first, then replay"); return; }
    S.demo = true; go("home");
    const calm = reduce();
    if (!calm) { for (let i = 0; i < 20 && !warmFx(); i++) await new Promise((r) => setTimeout(r, 100)); }
    const row0 = $("#demorow"); if (row0) row0.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" });
    ["buy", "tp", "stop", "sell"].forEach((k, i) => setTimeout(() => {
      if (S.tab !== "home" || S.stack.length) return;            // left Home: skip the rest quietly
      const row = $("#demorow"), hero = $("#hero");
      const els = k === "tp" ? [row, hero] : k === "stop" ? [row, hero] : [row];
      els.filter(Boolean).forEach((el) => { el.classList.remove("fx-buy", "fx-tp", "fx-stop", "fx-sell"); void el.offsetWidth; el.classList.add("fx-" + k); setTimeout(() => el.classList.remove("fx-" + k), 2300); });
      demoBanner("PREVIEW · no trade", calm ? DEMO[k][0] + " · reduced motion is on, outline only" : DEMO[k].join(" · "), k);
      if (!calm) {
        const shake = () => { const v = $("#view"); if (v) { v.classList.remove("pp-shake"); void v.offsetWidth; v.classList.add("pp-shake"); setTimeout(() => v.classList.remove("pp-shake"), 600); } };
        arcade(k, k === "tp" ? hero || row : row || hero, k === "stop" ? shake : null);
      }
    }, 300 + i * 2500));
    setTimeout(() => { S.demo = false; render(); }, 300 + 4 * 2500 + 300);
  }
  function demoBanner(t, sub, kind) {
    const el = document.createElement("div"); el.className = "ppban demo " + kind;
    el.innerHTML = `<b>${esc(t)}</b> <span>${esc(sub)}</span>`;
    document.body.appendChild(el); setTimeout(() => el.classList.add("out"), 2100); setTimeout(() => el.remove(), 2700);
  }
  addEventListener("hashchange", () => { if (fxFlag()) { stripFxFlag(); if (S.state) fxDemo(); } });

  // ---------- Notifications (web push) ----------
  // The desk's outbox sends each event to this phone (web push) and, while the switch is on, to Telegram.
  // iPhone: push only works in the home-screen app (iOS 16.4+), and the permission prompt needs a tap.
  const EVLAB = { buy: ["Buy filled", "A bot or you bought"], exit: ["Sell / exit", "Trail, time or manual exit"], tp: ["Take profit", "First take profit hit"], stop: ["Stop loss", "Stopped out"],
    report: ["Night report", "Night over, morning report"], desk_down: ["Desk down / STANDBY", "No heartbeat for 2 min, and back up"], risk_pause: ["Risk pause", "Buys stopped by a risk rule"],
    lockout: ["Wrong-token lockout", "Someone tried bad control tokens"], alert: ["Other desk alerts", "Login code screen, Chrome, safety box"], control: ["Your app actions", "Mode, buy/sell sent, settings, pause"],
    maintenance: ["Maintenance / updates", "Update starting, and updated ✓ when it's back"], timer: ["Buy timer", "Timer started, cancelled, and when it ends"],
    window: ["Trading window", "Window turned on / off, hours changed"],
    starship: ["✦ Starship Mode", "On / off, timer end, loss-cap auto-off"], starship_trade: ["✦ Starship trades", "Each Starship buy, take profit and exit"],
    viewer: ["👀 Viewer link", "Created, revoked, first opened"],
    skips: ["🔎 Skip summary", "Top skip reasons, every 3 h (only if coins were skipped)"],
    health: ["🩺 Morning health check", "09:35, only if something is wrong (not LIVE, bot paused, no coins to Brain, memory)"] };
  const isIOS = () => /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const PF = () => window.__PUSH_FAKE || null;          // screenshot tests only (Playwright); never set in the real app
  function pushEnv() {
    if (S.tg || inTelegram()) return "telegram";
    if (PF()) return PF().env || "ok";
    if (isIOS() && !DeskCrypto.isStandalone()) return "iostab";
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "unsupported";
    if (Notification.permission === "denied") return "denied";
    return "ok";
  }
  const permission = () => (PF() ? PF().permission : "Notification" in window ? Notification.permission : "default");
  async function swReg() { if (PF()) return PF().reg; return navigator.serviceWorker.ready; }
  async function localSub() { try { const r = await Promise.race([swReg(), new Promise((_, no) => setTimeout(() => no(new Error("sw")), 4000))]); return await r.pushManager.getSubscription(); } catch { return null; } }
  async function loadNotif(force) {
    if (S.nf && !force) return;
    const [r, sub] = await Promise.all([api("/api/push/prefs"), pushEnv() === "ok" ? localSub() : Promise.resolve(null)]);
    S.nf = Object.assign(S.nf || {}, { at: Date.now(), err: r.status === 200 ? null : apiErr(r), sub: !!sub });
    if (r.status === 200) Object.assign(S.nf, { prefs: r.j.prefs, devices: r.j.devices, key: r.j.vapid_public_key, loud: r.j.loud || [] });
    render(true);
  }
  // Telegram 8.0+: addToHomeScreen() makes a Telegram shortcut (opens the Mini App; no iPhone notifications from it)
  // 2026-11-15 (Dustin): no Telegram shortcut any more (it only reopened Telegram). Point to /install = the real Safari app.
  const tgHomeRow = () => S.tg ? `<div class="list plain" id="tghome"><div class="row"><div class="tx"><div class="t1">Get the real app: send /install</div><div class="t2">In this chat send /install, then press and hold the link → Open in Safari → Share → Add to Home Screen. That app gets iPhone notifications.</div></div></div></div>` : "";
  function envNote(env) {
    const N = {
      telegram: ["Telegram's in-app browser can't show notifications", "Open Devout Keeper from its icon on your Home Screen, then Account → Notifications → Enable. No icon yet? Send /install in the Telegram chat. Your settings below still work from here."],
      iostab: ["Notifications need the home-screen app", "On iPhone, Safari tabs can't get push. In Safari tap Share → Add to Home Screen, then open Devout Keeper from that icon and come back here. (Already added? Open it from the icon, not from Safari.)"],
      unsupported: ["This browser can't do web push", "On iPhone you need iOS 16.4 or newer and the home-screen app. Telegram alerts keep working meanwhile."],
      denied: ["Notifications are blocked for Devout Keeper", "iPhone: Settings → Notifications → Devout Keeper → Allow Notifications, then come back and tap Enable."] }[env];
    return N ? `<div class="p2note warn"><b>${esc(N[0])}</b><br>${esc(N[1])}</div>` : "";
  }
  function viewNotif() {
    const n = S.nf, p = n && n.prefs, env = pushEnv(), sw = (on, act, data, lab) => `<button class="sw ${on ? "on" : ""}" data-act="${act}" ${data || ""} aria-pressed="${!!on}" aria-label="${esc(lab)}"><i></i></button>`;
    const here = n && n.sub && permission() === "granted";
    const dev = n && n.devices != null ? `${n.devices} device${n.devices === 1 ? "" : "s"} with push on` : "";
    const top = env !== "ok" ? envNote(env)
      : !n ? sk(60)
      : !n.key ? `<div class="p2note warn">The desk has no push key yet. Telegram alerts keep working.</div>`
      : `<div class="list plain"><div class="row"><span class="cdot ${here ? "ok" : "mut"}"></span><div class="tx"><div class="t1">${here ? "Push is on for this phone" : "Push is off on this phone"}</div><div class="t2">${esc(dev)}</div></div>
          ${here ? `<button class="btn sm" data-act="pushoff">Turn off</button>` : `<button class="btn sm primary" data-act="pushon" id="pushon">Enable</button>`}</div></div>
         ${here ? `<div class="btns" style="margin-top:8px"><button class="btn" style="width:100%" data-act="pushtest" id="pushtest">Send test</button></div>` : `<div class="ro">Tap Enable, then Allow. iPhone asks only once.</div>`}`;
    const ev = p ? Object.keys(EVLAB).map((k) => `<div class="row"><div class="tx"><div class="t1">${esc(EVLAB[k][0])}${(n.loud || []).includes(k) ? ' <span class="tag loud">rings in quiet hours</span>' : ""}</div><div class="t2">${esc(EVLAB[k][1])}</div></div>${sw(p.events[k], "evsw", `data-e="${k}"`, EVLAB[k][0])}</div>`).join("") : "";
    return backBar("Account") + `<div class="nf"><h1 class="title">Notifications</h1>
      ${n && n.err ? `<div class="p2note warn">${esc(n.err)}</div>` : ""}
      <div class="grp">This phone</div>${top}${env === "telegram" ? tgHomeRow() : ""}
      <div class="p2msg ro" id="nfmsg"></div>
      ${p ? `<div class="grp">Events</div><div class="list plain">${ev}</div>
      <div class="grp">Quiet hours</div><div class="list plain">
        <div class="row"><div class="tx"><div class="t1">Quiet hours</div><div class="t2">${p.quiet.on ? `On · ${esc(p.quiet.start)}–${esc(p.quiet.end)} (Italy time) · only desk down, lockout and alerts ring` : "Off"}</div></div>${sw(p.quiet.on, "quietsw", "", "Quiet hours")}</div>
        <div class="row"><div class="tx"><div class="t1">Updates ring in quiet hours</div><div class="t2">${p.maint_loud ? "On: maintenance notices ring even in quiet hours" : "Off: maintenance notices stay silent in quiet hours"}</div></div>${sw(p.maint_loud, "maintloud", "", "Updates ring in quiet hours")}</div>
        <div class="row qrow"><label>From <input type="time" id="qstart" value="${esc(p.quiet.start)}"></label><label>to <input type="time" id="qend" value="${esc(p.quiet.end)}"></label><button class="btn sm" data-act="quietsave">Save</button></div></div>
      <div class="grp">Telegram</div><div class="list plain">
        <div class="row"><div class="tx"><div class="t1">Telegram alerts</div><div class="t2">${p.telegram ? "On: Telegram gets the desk's messages as before" : "Off: only this app is notified. Telegram commands still work."}</div></div>${sw(p.telegram, "tgsw", "", "Telegram alerts")}</div></div>
      <div class="ro">Push and Telegram both come from the desk's outbox. Changes here never touch trading.</div>` : ""}</div>`;
  }
  const nfMsg = (t) => { const m = $("#nfmsg"); if (m) m.innerHTML = nl2br(t || ""); };
  const b64u = (s) => { const p = "=".repeat((4 - (s.length % 4)) % 4), r = atob((s + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(r, (c) => c.charCodeAt(0)); };
  async function pushEnable() {
    if (pushEnv() !== "ok" || !S.nf || !S.nf.key) return render(true);
    const btn = $("#pushon"); if (btn) btn.disabled = true;
    // the permission prompt first, straight from the tap (iOS refuses it later in the promise chain)
    let perm;
    try { perm = PF() ? await PF().requestPermission() : await Notification.requestPermission(); } catch { perm = "default"; }
    if (perm !== "granted") { render(true); return nfMsg(perm === "denied" ? "Blocked. iPhone: Settings → Notifications → Devout Keeper → Allow." : "Not allowed. Tap Enable again and choose Allow."); }
    nfMsg("Turning on push…");
    let sub;
    try {
      const reg = await swReg();
      sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(S.nf.key) }));
    } catch (e) { if (btn) btn.disabled = false; return nfMsg("This phone couldn't turn push on (" + esc(e.name || "error") + "). Close Devout Keeper fully, reopen it from the icon and try again."); }
    const r = await api("/api/push/subscribe", { subscription: sub.toJSON ? sub.toJSON() : sub });
    if (r.status !== 200) { if (btn) btn.disabled = false; return nfMsg(apiErr(r)); }
    S.nf.sub = true; S.nf.devices = r.j.devices; haptic("success"); render(true); nfMsg("Push is on. Tap Send test to check.");
  }
  async function pushDisable() {
    const sub = await localSub(); let ep = sub && sub.endpoint;
    if (sub) { try { await sub.unsubscribe(); } catch {} }
    if (ep) { const r = await api("/api/push/unsubscribe", { endpoint: ep }); if (r.status !== 200) nfMsg(apiErr(r)); }
    S.nf.sub = false; render(true); await loadNotif(true); nfMsg("Push is off on this phone.");
  }
  async function pushTest() {
    const b = $("#pushtest"); if (b) { b.disabled = true; b.textContent = "Sending…"; }
    const r = await api("/api/push/test", {});
    if (b) { b.disabled = false; b.textContent = "Send test"; }
    if (r.status === 200) nfMsg(r.j.sent ? `Sent to ${r.j.sent} device${r.j.sent === 1 ? "" : "s"}. It should show in a few seconds, even with the app open.${r.j.removed ? ` (${r.j.removed} old device removed)` : ""}` : "The desk couldn't reach this phone's push service. Turn push off and Enable again.");
    else if (r.status === 429) nfMsg("One test every 10 seconds.");
    else nfMsg(apiErr(r));
  }
  // optimistic: flip now, roll back if the desk says no
  async function prefSwitch(upd, okMsg) {
    if (!S.nf || !S.nf.prefs) return;
    const was = JSON.parse(JSON.stringify(S.nf.prefs));
    if (upd.events) Object.assign(S.nf.prefs.events, upd.events);
    if (upd.quiet) Object.assign(S.nf.prefs.quiet, upd.quiet);
    if ("telegram" in upd) S.nf.prefs.telegram = upd.telegram;
    if ("maint_loud" in upd) S.nf.prefs.maint_loud = upd.maint_loud;
    render(true);
    const r = await api("/api/push/prefs", upd);
    if (r.status === 200 && r.j.prefs) { S.nf.prefs = r.j.prefs; render(true); if (okMsg) toast(okMsg); }
    else { S.nf.prefs = was; render(true); toast(r.status === 400 ? "Not saved: check the times (HH:MM)" : apiErr(r)); }
  }
  function tgSwitch() {
    const on = !!(S.nf && S.nf.prefs && S.nf.prefs.telegram);
    if (!on) return prefSwitch({ telegram: true }, "Telegram alerts on");
    const sh = sheet(`<div class="p2t">Turn Telegram alerts off?</div><div class="ro">Telegram stops getting desk messages (fills, alerts, reports). This app's notifications become the only channel, so check Send test works first. Telegram commands and the Devout Keeper button keep working. Telegram gets one last message saying it's off.</div>
      <div class="btns" style="margin-top:12px"><button class="btn primary" id="tgoff">Turn off</button></div>`);
    $("#tgoff").onclick = () => { closeSheet(); prefSwitch({ telegram: false }, "Telegram alerts off"); };
    return sh;
  }
  // a tapped notification opens the right tab: ?tab= on a cold start, a message from the service worker when the app is open
  const TABS = ["home", "bots", "activity", "arb", "account"];
  function tabFromUrl() {
    const q = new URLSearchParams(location.search), t = q.get("tab"); if (!t) return;
    if (q.get("a2hs")) { S.wantA2hs = true; q.delete("a2hs"); }
    q.delete("tab"); history.replaceState(history.state, "", location.pathname + (q.toString() ? "?" + q : "") + location.hash);
    if (TABS.includes(t)) S.wantTab = t;
  }
  if ("serviceWorker" in navigator) navigator.serviceWorker.addEventListener("message", (e) => { const t = e.data && e.data.tab; if (e.data && e.data.type === "pp-open" && TABS.includes(t)) { if (S.state) go(t); else S.wantTab = t; } });
  function applyWantTab() {
    if (S.wantTab && S.state) { const t = S.wantTab; S.wantTab = null; if (t !== S.tab) go(t); }
    if (S.wantA2hs) { S.wantA2hs = false; setTimeout(() => { const r = $("#tghome"); if (r) { r.scrollIntoView({ block: "center" }); r.classList.add("hl"); } }, 400); }
  }

  // ---------- start ----------
  // ---------- Telegram Mini App: telegram-web-app.js only when we are inside Telegram ----------
  const inTelegram = () => /[#&?]tgWebApp(Data|Version|Platform)=/.test(location.hash + "&" + location.search) || !!window.TelegramWebviewProxy || !!window.__TG_TEST;
  function loadTelegram() {
    return new Promise((ok) => {
      if (window.Telegram && window.Telegram.WebApp) return ok(window.Telegram.WebApp);
      const s = document.createElement("script"); s.src = "https://telegram.org/js/telegram-web-app.js"; s.async = true;
      const t = setTimeout(() => ok(null), 6000);
      s.onload = () => { clearTimeout(t); ok((window.Telegram && window.Telegram.WebApp) || null); }; s.onerror = () => { clearTimeout(t); ok(null); };
      document.head.appendChild(s);
    });
  }
  async function setupTelegram() {
    if (!inTelegram()) return;
    const w = await loadTelegram(); if (!w || !w.initData) return;
    S.tg = w; document.documentElement.classList.add("tg");
    try { w.ready(); } catch {}
    if (window.Yobel && Yobel.tgSetup) Yobel.tgSetup(w); else { try { w.expand(); } catch {} }
    const tp = w.themeParams || {}; if (tp.link_color) document.documentElement.style.setProperty("--tg-link", tp.link_color);   // light touch: links only, our dark-teal stays
    try { w.BackButton.onClick(() => history.back()); } catch {}
    if (!DeskCrypto.dataPath()) {      // the webview has no #d= link: the desk hands the data key to a validated initData session (memory only)
      const r = await api("/api/datakey"); if (r.status === 200 && r.j.d) S.tgDp = r.j.d;
    }
  }
  function tgBack() { try { if (S.tg) S.stack.length ? S.tg.BackButton.show() : S.tg.BackButton.hide(); } catch {} }
  async function start() {
    const wantDemo = fxFlag(); stripFxFlag(); tabFromUrl();
    await setupTelegram();
    S.dp = DeskCrypto.dataPath() || S.tgDp; // takes #d= into localStorage; strips it only in the home-screen app (iOS storage is separate)
    const vk = DeskCrypto.viewerKey();      // VIEWER link: viewer key + no control token -> read-only viewer mode
    if (vk && !DeskCrypto.appToken() && !S.tg) { S.viewer = true; S.vk = vk; S.dp = vk; document.documentElement.classList.add("viewer"); }
    if (window.__VIEWER_TEST) { S.viewer = true; document.documentElement.classList.add("viewer"); }
    S.a2hs = !DeskCrypto.isStandalone() && DeskCrypto.linkInUrl() && localStorage.getItem("desk.a2hs.off") !== "1";
    if (S.a2hs) showA2hs();
    if (window.__DESK_FIXTURE) { fixture(window.__DESK_FIXTURE); applyWantTab(); if (wantDemo) setTimeout(fxDemo, 800); return; }
    if (!S.dp) { render(); if (wantDemo) setTimeout(() => toast("Open your desk link first, then replay"), 500); return; }
    S.desk = await DeskCrypto.open(S.dp, BASE);
    render(); await poll(); applyWantTab();
    if (S.viewer) viewerHello();
    if (wantDemo) setTimeout(fxDemo, 600);
    setInterval(poll, POLL_S * 1000);
    lvStart();
    setInterval(() => { const g = $("#gaten"); if (g) g.textContent = Math.max(0, Math.ceil((S.retryAt - Date.now()) / 1000)); }, 1000);
    document.addEventListener("visibilitychange", resumePoll);
    addEventListener("pageshow", resumePoll);      // iOS home-screen apps: visibilitychange often does not fire on resume, pageshow / focus do
    addEventListener("focus", resumePoll);
  }
  // test hook for screenshots only (Playwright sets window.__DESK_FIXTURE); never set in the real app
  function fixture(fx) {
    S.dp = S.dp || "fixture"; S.ix = { files: {}, t: fx.t || Date.now() / 1000 }; S.state = fx.state; S.lastIxT = S.ix.t; S.err = fx.err || null; S.retryAt = Date.now() + POLL_S * 1000; S.firstTry = false;
    for (const [k, v] of Object.entries(fx.files || {})) { S.files[k] = v; S.ver[k] = "fx"; S.ix.files[k] = "fx"; }
    if (fx.screen) { S.screenUrl = fx.screen; }
    fxDiff(S.state, S.files["activity/0"]);
    render();
    if (window.__LIVE_TEST) lvStart();
    window.__ppFixtureStep = (nx) => { S.state = nx.state; for (const [k, v] of Object.entries(nx.files || {})) S.files[k] = v; fxDiff(S.state, S.files["activity/0"]); render(true); };
  }
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    const swCheck = () => navigator.serviceWorker.getRegistration().then((r) => { if (!r) return; r.update().catch(() => {}); if (r.waiting) r.waiting.postMessage("SKIP_WAITING"); }).catch(() => {});
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(() => swCheck()).catch(() => {});
    addEventListener("pageshow", swCheck);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) swCheck(); });
    setInterval(swCheck, 60000);
  }
  addEventListener("resize", () => after());
  lvStart();
  if (window.Yobel) Yobel.init({ refresh: () => poll(), go: (t) => go(t), tab: () => S.tab, tabs: TABS, canSwipe: () => !S.stack.length && !document.querySelector("#rpv") });
  start();
})();
