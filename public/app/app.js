"use strict";
// Loyalty Platform dashboard. Plain JavaScript, no build step.

const $root = document.getElementById("root");
let ME = null;
const isManager = () => ME && (ME.role === "owner" || ME.role === "manager");

// ---------- helpers ----------
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const inr = (n) => "₹" + Math.round(Number(n) || 0).toLocaleString("en-IN");
const int = (n) => (Number(n) || 0).toLocaleString("en-IN");
const fmtDate = (d) => d ? new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—";
const fmtDay = (d) => d ? new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short" }) : "—";
const fmtDateTime = (d) => d ? new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—";
const phoneFmt = (p) => p && p.length === 10 ? `${p.slice(0, 5)} ${p.slice(5)}` : (p || "");
const initials = (name, phone) => (name || "").trim() ? name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase() : (phone || "?").slice(-2);
const stars = (n) => { const r = Math.round(Number(n) || 0); return `<span class="stars" aria-label="${r} out of 5">${"★".repeat(r)}<span class="off">${"★".repeat(5 - r)}</span></span>`; };
const ago = (d) => {
  if (!d) return "never";
  const diff = Date.now() - new Date(d);
  if (diff < 0) return "in " + Math.ceil(-diff / 86400000) + " days";
  const days = Math.floor(diff / 86400000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  const m = Math.floor(days / 30);
  return m < 12 ? (m === 1 ? "1 month ago" : `${m} months ago`) : (Math.floor(m / 12) === 1 ? "1 year ago" : `${Math.floor(m / 12)} years ago`);
};

function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg; t.classList.add("show");
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("show"), 2800);
}

async function api(method, path, body) {
  const res = await fetch("/api/app" + path, {
    method,
    headers: body !== undefined ? { "content-type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: "same-origin",
  });
  let data = {};
  try { data = await res.json(); } catch {}
  if (res.status === 401 && !path.startsWith("/login") && !path.startsWith("/signup")) {
    ME = null; go("#/login"); throw new Error("Please log in");
  }
  if (!res.ok) throw new Error(data.error || "Something went wrong");
  return data;
}

function go(hash) { if (location.hash !== hash) location.hash = hash; else route(); }
const val = (sel) => $root.querySelector(sel)?.value ?? "";
const busy = async (btn, fn) => { btn.disabled = true; try { await fn(); } finally { btn.disabled = false; } };

function modal(html, onMount) {
  const bg = document.createElement("div");
  bg.className = "modal-bg";
  bg.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
  const close = () => { bg.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  bg.addEventListener("click", (e) => { if (e.target === bg) close(); });
  document.addEventListener("keydown", onKey);
  document.body.appendChild(bg);
  bg.querySelectorAll("[data-close]").forEach((b) => (b.onclick = close));
  onMount?.(bg.querySelector(".modal"), close);
  bg.querySelector("input, textarea, select")?.focus();
}

const ICONS = {
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.7-3.6 3.3-5.5 6.5-5.5s5.8 1.9 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.8c1.9.7 3.1 2.4 3.5 5.2"/>',
  bill: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  out: '<path d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 17l5-5-5-5M15 12H3"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  back: '<path d="M15 18 9 12l6-6"/>',
  chev: '<path d="m9 18 6-6-6-6"/>',
  send: '<path d="M21 3 10 14M21 3l-7 18-4-7-7-4z"/>',
  bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/>',
  chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  chat: '<path d="M21 12a8 8 0 0 1-11.6 7.1L3 21l1.9-6.4A8 8 0 1 1 21 12z"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  qr: '<path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3z"/><path d="M14 14h3v3h-3zM20 14v.01M14 20h.01M17 17h4v4h-4"/>',
};
const icon = (n, size) => `<svg viewBox="0 0 24 24" ${size ? `width="${size}" height="${size}"` : ""} fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n]}</svg>`;

// [icon, label, href, managerOnly]
const NAV = [
  ["home", "Home", "#/home"], ["users", "Customers", "#/customers"], ["send", "Campaigns", "#/campaigns", 1],
  ["bolt", "Automations", "#/automations", 1], ["star", "Feedback", "#/feedback"], ["chart", "Reports", "#/reports", 1],
  ["bill", "Bills", "#/bills"], ["chat", "Messages", "#/messages", 1], ["qr", "QR & join", "#/qr", 1], ["gear", "Settings", "#/settings"],
];
const TABS = [["home", "Home", "#/home"], ["users", "Customers", "#/customers"], ["send", "Campaigns", "#/campaigns", 1], ["chart", "Reports", "#/reports", 1]];

function shell(active, content) {
  const items = NAV.filter((n) => !n[3] || isManager());
  const tabs = TABS.filter((n) => !n[3] || isManager());
  const inTabs = tabs.some((t) => t[2] === active);
  $root.innerHTML = `
    <div class="shell">
      <aside class="side">
        <div class="brand">Loyalty Platform</div>
        <div class="brand-sub" title="${esc(ME.restaurant_name)}">${esc(ME.restaurant_name)}</div>
        <nav class="nav scroll">${items.map(([i, l, h]) => `<a href="${h}" class="${active === h ? "on" : ""}" title="${l}">${icon(i)}<span>${l}</span></a>`).join("")}</nav>
        <div class="nav"><a href="#" data-logout title="Log out">${icon("out")}<span>Log out</span></a></div>
      </aside>
      <main id="main">${content}</main>
      <nav class="tabbar">${tabs.map(([i, l, h]) => `<a href="${h}" class="${active === h ? "on" : ""}">${icon(i)}<span>${l}</span></a>`).join("")}
        <a href="#/more" class="${!inTabs ? "on" : ""}">${icon("grid")}<span>More</span></a></nav>
    </div>`;
  bindLogout();
}

function bindLogout() {
  $root.querySelectorAll("[data-logout]").forEach((el) => (el.onclick = async (e) => {
    e.preventDefault();
    await api("POST", "/logout", {}).catch(() => {});
    ME = null; go("#/login");
  }));
}

const loading = () => `<div class="center muted">Loading…</div>`;
const setMain = (html) => { document.getElementById("main").innerHTML = html; };
const head = (title, sub, right = "") => `<div class="head"><div><h1>${title}</h1>${sub ? `<div class="muted">${sub}</div>` : ""}</div>${right ? `<div class="actions">${right}</div>` : ""}</div>`;

function pager(data, onPage) {
  const pages = Math.ceil(data.total / 50);
  const el = $root.querySelector("#pager");
  if (!el) return;
  if (pages <= 1) { el.innerHTML = ""; return; }
  el.innerHTML = `<button class="btn ghost sm" ${data.page <= 1 ? "disabled" : ""} data-p="${data.page - 1}">Previous</button>
    <span class="small muted">Page ${data.page} of ${pages}</span>
    <button class="btn ghost sm" ${data.page >= pages ? "disabled" : ""} data-p="${data.page + 1}">Next</button>`;
  el.querySelectorAll("[data-p]").forEach((b) => (b.onclick = () => onPage(Number(b.dataset.p))));
}

// ---------- auth pages ----------
function authPage(mode) {
  const signup = mode === "signup";
  $root.innerHTML = `
    <div class="auth"><form class="card" novalidate>
      <h1>${signup ? "Create your account" : "Welcome back"}</h1>
      <p class="muted small">${signup ? "Start your restaurant's loyalty program in a minute." : "Log in to your restaurant dashboard."}</p>
      ${signup ? `<label for="name">Your name</label><input id="name" name="name" autocomplete="name" required>
      <label for="restaurant">Restaurant name</label><input id="restaurant" name="restaurant" required>` : ""}
      <label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required>
      <label for="password">Password</label><input id="password" name="password" type="password" autocomplete="${signup ? "new-password" : "current-password"}" minlength="8" required>
      ${signup ? `<div class="help">At least 8 characters.</div>` : ""}
      <div class="err" id="err"></div>
      <button class="btn block" type="submit">${signup ? "Create account" : "Log in"}</button>
      <div class="switch">${signup ? `Already have an account? <a href="#/login">Log in</a>` : `New here? <a href="#/signup">Create an account</a>`}</div>
    </form></div>`;
  const form = $root.querySelector("form");
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = form.querySelector("button"), err = form.querySelector("#err");
    btn.disabled = true; err.textContent = "";
    try {
      await api("POST", signup ? "/signup" : "/login", Object.fromEntries(new FormData(form)));
      ME = await api("GET", "/me");
      go("#/home");
    } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
  };
}

// ---------- home ----------
async function homePage() {
  shell("#/home", loading());
  const s = await api("GET", "/stats");
  const max = Math.max(1, ...s.daily.map((d) => d.bills));
  const repeatRate = s.customers ? Math.round((s.repeat_customers / s.customers) * 100) : 0;
  const lastBill = (ME.outlets || []).map((o) => o.last_bill_at).filter(Boolean).sort().pop();
  setMain(`
    ${head(`Hello, ${esc((ME.user_name || "").split(" ")[0] || "there")}`, `Here's how ${esc(ME.restaurant_name)} is doing.`,
      isManager() ? `<span class="pill ${lastBill ? "good" : ""}">${lastBill ? "Last bill " + ago(lastBill) : "No bills yet"}</span>` : "")}
    <div class="grid stats">
      <div class="card stat"><div class="label">Customers</div><div class="value num">${int(s.customers)}</div><div class="hint">+${int(s.new_customers_30d)} in 30 days</div></div>
      <div class="card stat"><div class="label">Repeat customers</div><div class="value num">${repeatRate}%</div><div class="hint">${int(s.repeat_customers)} came back</div></div>
      <div class="card stat"><div class="label">Sales, 30 days</div><div class="value num">${inr(s.revenue_30d)}</div><div class="hint">${int(s.bills_30d)} bills</div></div>
      <div class="card stat"><div class="label">Rating, 30 days</div><div class="value num">${s.rating_30d ? s.rating_30d + " ★" : "—"}</div><div class="hint">${s.rating_30d ? "from customer feedback" : "no feedback yet"}</div></div>
    </div>
    <div class="grid two">
      <div class="card"><h2>Bills, last 14 days</h2>
        <div class="chart">${s.daily.map((d) => {
          const day = new Date(d.day + "T00:00:00");
          return `<div class="bar" title="${esc(fmtDay(day))}: ${d.bills} bills, ${inr(d.revenue)}">
            <div class="fill ${d.bills ? "" : "zero"}" style="height:${Math.max(2, (d.bills / max) * 100)}%"></div>
            <div class="d">${day.getDate()}</div></div>`;
        }).join("")}</div></div>
      <div class="card"><h2>Needs attention</h2><div class="list">
        ${s.bad_reviews_7d ? `<a class="row" href="#/feedback?rating=1"><div class="grow"><div class="t">Unhappy customers</div><div class="small muted">1–2 star reviews this week</div></div><span class="pill bad">${int(s.bad_reviews_7d)}</span></a>` : ""}
        <a class="row" href="#/customers?segment=inactive"><div class="grow"><div class="t">Inactive customers</div><div class="small muted">No visit in 30+ days</div></div><span class="pill ${s.inactive_customers ? "accent" : ""}">${int(s.inactive_customers)}</span></a>
        <a class="row" href="#/customers?segment=birthday_month"><div class="grow"><div class="t">Birthdays this month</div><div class="small muted">Wished automatically on the day</div></div><span class="pill">${int(s.birthdays_this_month)}</span></a>
        <a class="row" href="${isManager() ? "#/messages" : "#/home"}"><div class="grow"><div class="t">WhatsApp messages waiting</div><div class="small muted">Sent once WhatsApp is connected</div></div><span class="pill">${int(s.messages_pending)}</span></a>
        <div class="row"><div class="grow"><div class="t">Points with customers</div><div class="small muted">worth ${inr(s.points_outstanding)} in discounts</div></div><span class="pill">${int(s.points_outstanding)}</span></div>
      </div></div>
    </div>
    ${s.customers ? "" : `<div class="card" style="margin-top:14px"><h2>Get started</h2><p class="muted" style="margin:0">Send a test bill from <a href="#/settings?tab=branches">Settings → Petpooja</a>, or print your <a href="#/qr">QR code</a> so customers can join.</p></div>`}`);
}

// ---------- more (phones) ----------
function morePage() {
  const items = NAV.filter((n) => (!n[3] || isManager()) && !TABS.some((t) => t[2] === n[2]));
  shell("#/more", `${head("More")}<div class="card more-list" style="padding:4px 14px">
    ${items.map(([i, l, h]) => `<a href="${h}">${icon(i)}<span>${l}</span><span class="chev">${icon("chev", 18)}</span></a>`).join("")}
    <a href="#" data-logout>${icon("out")}<span>Log out</span></a></div>`);
  bindLogout();
}

// ---------- customers ----------
const SEGMENT_LABELS = { all: "All", new: "New", regular: "Regulars", inactive: "Inactive 30d+", inactive_60: "Inactive 60d+",
  birthday_month: "Birthday month", anniversary_month: "Anniversary month", has_points: "100+ points", big_spenders: "₹5,000+ spent", joined_qr: "Joined by QR" };

async function customersPage(params) {
  const q = params.get("q") || "", segment = params.get("segment") || "all", sort = params.get("sort") || "recent", page = Number(params.get("page")) || 1;
  shell("#/customers", `
    ${head("Customers", `<span id="count">&nbsp;</span>`, `
      ${isManager() ? `<a class="btn ghost sm" href="/api/app/customers.csv" download>Export to Excel</a>` : ""}
      <button class="btn sm" id="addc">Add customer</button>`)}
    <div class="toolbar">
      <div class="search">${icon("search")}<input id="q" type="search" placeholder="Search by phone or name" value="${esc(q)}" autocomplete="off" aria-label="Search customers"></div>
      <select id="sort" aria-label="Sort">${[["recent", "Recent visit"], ["spend", "Top spenders"], ["points", "Most points"], ["visits", "Most visits"], ["newest", "Newest"], ["name", "Name"]]
        .map(([k, l]) => `<option value="${k}" ${sort === k ? "selected" : ""}>${l}</option>`).join("")}</select>
    </div>
    <div class="chips">${Object.entries(SEGMENT_LABELS).map(([k, l]) => `<button class="chip ${segment === k ? "on" : ""}" data-seg="${k}">${l}</button>`).join("")}</div>
    <div class="card" style="padding:6px 14px"><div id="list">${loading()}</div></div>
    <div class="pager" id="pager"></div>`);
  const setParams = (p) => {
    const u = new URLSearchParams({ q, segment, sort, page: 1, ...p });
    if (!u.get("q")) u.delete("q"); if (u.get("segment") === "all") u.delete("segment");
    if (u.get("sort") === "recent") u.delete("sort"); if (u.get("page") === "1") u.delete("page");
    const s = u.toString(); go("#/customers" + (s ? "?" + s : ""));
  };
  $root.querySelectorAll("[data-seg]").forEach((b) => (b.onclick = () => setParams({ segment: b.dataset.seg })));
  $root.querySelector("#sort").onchange = (e) => setParams({ sort: e.target.value });
  const input = $root.querySelector("#q");
  input.oninput = () => { clearTimeout(input._t); input._t = setTimeout(() => setParams({ q: input.value.trim() }), 350); };
  if (q) { input.focus(); input.setSelectionRange(q.length, q.length); }
  $root.querySelector("#addc").onclick = addCustomerModal;

  const data = await api("GET", `/customers?${new URLSearchParams({ q, segment, sort, page })}`);
  $root.querySelector("#count").textContent = `${int(data.total)} ${data.total === 1 ? "customer" : "customers"}`;
  $root.querySelector("#list").innerHTML = data.customers.length ? `
    <table class="tbl"><thead><tr><th>Customer</th><th class="only-wide">Tier</th><th class="only-wide r">Visits</th><th class="only-wide">Last visit</th><th class="r">Points</th></tr></thead><tbody>
    ${data.customers.map((c) => `<tr data-href="#/customers/${esc(c.id)}" style="cursor:pointer">
      <td><div style="display:flex;gap:12px;align-items:center"><div class="avatar">${esc(initials(c.name, c.phone))}</div>
        <div style="min-width:0"><div style="font-weight:600">${esc(c.name || phoneFmt(c.phone))}</div>
        <div class="small muted">${esc(phoneFmt(c.phone))}<span class="hide-wide"> · ${c.total_visits} ${c.total_visits === 1 ? "visit" : "visits"} · ${ago(c.last_visit_at)}</span></div></div></div></td>
      <td class="only-wide">${c.tier ? `<span class="pill accent">${esc(c.tier)}</span>` : c.source === "qr" ? `<span class="pill">QR</span>` : ""}</td>
      <td class="only-wide r num">${int(c.total_visits)}</td>
      <td class="only-wide">${ago(c.last_visit_at)}</td>
      <td class="r"><div class="num" style="font-weight:700">${int(c.points_balance)}</div><div class="small muted num">${inr(c.total_spend)}</div></td></tr>`).join("")}
    </tbody></table>` : `<div class="empty">${q || segment !== "all" ? "No customers match." : "No customers yet. They appear here after their first bill, or when they join with your QR code."}</div>`;
  $root.querySelectorAll("tr[data-href]").forEach((tr) => (tr.onclick = () => go(tr.dataset.href)));
  pager(data, (p) => setParams({ page: p }));
}

function addCustomerModal() {
  modal(`<h2>Add customer</h2><form id="f">
    <label for="m_phone">Mobile number</label><input id="m_phone" inputmode="tel" placeholder="98765 43210" required>
    <label for="m_name">Name</label><input id="m_name" maxlength="100">
    <div class="formgrid"><div><label for="m_bday">Birthday</label><input id="m_bday" type="date"></div>
    <div><label for="m_anni">Anniversary</label><input id="m_anni" type="date"></div></div>
    <div class="err" id="m_err"></div>
    <div class="actions" style="margin-top:16px"><button class="btn" type="submit">Add customer</button><button class="btn ghost" type="button" data-close>Cancel</button></div></form>`,
  (m, close) => {
    m.querySelector("#f").onsubmit = async (e) => {
      e.preventDefault();
      const btn = m.querySelector("button[type=submit]"); btn.disabled = true;
      try {
        const r = await api("POST", "/customers", { phone: m.querySelector("#m_phone").value, name: m.querySelector("#m_name").value,
          birthday: m.querySelector("#m_bday").value || null, anniversary: m.querySelector("#m_anni").value || null });
        close(); toast("Customer added"); go(`#/customers/${r.id}`);
      } catch (ex) { m.querySelector("#m_err").textContent = ex.message; btn.disabled = false; }
    };
  });
}

const REASON = { earn: "Earned on bill", welcome_bonus: "Welcome bonus", redeem: "Redeemed", reversal: "Bill cancelled",
  manual: "Added by staff", expiry: "Expired", bonus: "Bonus", join_bonus: "Joined by QR" };
const KIND = { thank_you: "Thank-you", welcome: "Welcome", campaign: "Campaign", birthday: "Birthday", anniversary: "Anniversary",
  winback: "We miss you", feedback: "Feedback request" };

async function customerPage(id) {
  shell("#/customers", loading());
  const { customer: c, ledger, orders, messages, feedback } = await api("GET", `/customers/${encodeURIComponent(id)}`);
  setMain(`
    <a class="back" href="#/customers">${icon("back", 18)} Customers</a>
    ${head(esc(c.name || phoneFmt(c.phone)), `${esc(phoneFmt(c.phone))} · customer since ${fmtDate(c.first_visit_at || c.created_at)}`,
      `${c.tier ? `<span class="pill accent">${esc(c.tier)}</span>` : ""}${c.avg_rating ? `<span class="pill">${c.avg_rating} ★</span>` : ""}
       <a class="btn ghost sm" href="https://wa.me/91${esc(c.phone)}" target="_blank" rel="noopener">WhatsApp</a>`)}
    <div class="grid two">
      <div class="grid" style="align-content:start">
        <div class="card"><div class="small muted">Points balance</div><div class="points-big num">${int(c.points_balance)}</div>
          <div class="small muted">1 point = ₹1 discount</div>
          <form id="pts" style="margin-top:14px">
            ${isManager() ? `<div class="seg"><button type="button" class="on" data-t="redeem">Redeem</button><button type="button" data-t="add">Add points</button></div>` : ""}
            <div class="formgrid"><div><label for="points">Points</label><input id="points" type="number" inputmode="numeric" min="1" required></div>
            <div><label for="note">Note (optional)</label><input id="note" maxlength="200" placeholder="e.g. Free dessert"></div></div>
            <div class="err" id="perr"></div>
            <button class="btn" type="submit" id="pbtn">Redeem points</button>
          </form></div>
        <div class="card"><h2>Points history</h2><div class="list">${ledger.length ? ledger.map((l) => `
          <div class="row"><div class="grow"><div class="t">${esc(REASON[l.reason] || l.reason)}</div><div class="small muted">${fmtDateTime(l.created_at)}${l.note ? " · " + esc(l.note) : ""}</div></div>
          <div class="right num" style="font-weight:700;color:${l.change < 0 ? "var(--bad)" : "var(--good)"}">${l.change > 0 ? "+" : ""}${int(l.change)}</div></div>`).join("") : `<div class="empty">No points yet.</div>`}</div></div>
        <div class="card"><h2>Bills</h2><div class="list">${orders.length ? orders.map((o) => `
          <div class="row"><div class="grow"><div class="t num">${inr(o.amount)}</div><div class="small muted">${fmtDateTime(o.ordered_at)} · ${esc(o.source || "Bill")}</div></div>
          <div class="right">${o.status === "cancelled" ? '<span class="pill bad">Cancelled</span>' : `<span class="small muted">+${int(o.points_earned)} pts</span>`}</div></div>`).join("") : `<div class="empty">No bills yet.</div>`}</div></div>
      </div>
      <div class="grid" style="align-content:start">
        <div class="card"><h2>Summary</h2><dl class="kv">
          <dt>Visits</dt><dd class="num">${int(c.total_visits)}</dd>
          <dt>Total spent</dt><dd class="num">${inr(c.total_spend)}</dd>
          <dt>Average bill</dt><dd class="num">${inr(c.total_visits ? c.total_spend / c.total_visits : 0)}</dd>
          <dt>Last visit</dt><dd>${ago(c.last_visit_at)}</dd>
          <dt>Joined via</dt><dd>${{ bill: "Bill", qr: "QR code", manual: "Added by staff" }[c.source] || "Bill"}</dd></dl></div>
        <form class="card" id="edit"><h2>Details</h2>
          <label for="cname">Name</label><input id="cname" value="${esc(c.name || "")}" maxlength="100">
          <label for="cemail">Email</label><input id="cemail" type="email" value="${esc(c.email || "")}" maxlength="200">
          <div class="formgrid"><div><label for="bday">Birthday</label><input id="bday" type="date" value="${esc((c.birthday || "").slice(0, 10))}"></div>
          <div><label for="anni">Anniversary</label><input id="anni" type="date" value="${esc((c.anniversary || "").slice(0, 10))}"></div></div>
          <label class="check"><input id="optin" type="checkbox" ${c.whatsapp_opt_in ? "checked" : ""}> Send WhatsApp messages</label>
          <div class="err" id="eerr"></div>
          <button class="btn ghost block" type="submit">Save details</button></form>
        ${feedback.length ? `<div class="card"><h2>Feedback</h2><div class="list">${feedback.map((f) => `
          <div class="row"><div class="grow">${stars(f.rating)}<div class="small">${esc(f.comment || "")}</div><div class="small muted">${fmtDate(f.submitted_at)}</div></div></div>`).join("")}</div></div>` : ""}
        ${messages.length ? `<div class="card"><h2>Messages</h2><div class="list">${messages.map((m) => `
          <div class="row"><div class="grow"><div class="t">${esc(KIND[m.kind] || m.kind || "Message")}</div><div class="small muted">${fmtDateTime(m.sent_at || m.scheduled_at)}</div></div>
          <span class="pill ${m.status === "sent" ? "good" : m.status === "failed" ? "bad" : ""}">${esc(m.status === "pending" ? "waiting" : m.status)}</span></div>`).join("")}</div></div>` : ""}
      </div>
    </div>`);

  let type = "redeem";
  const form = $root.querySelector("#pts"), pbtn = form.querySelector("#pbtn");
  form.querySelectorAll("[data-t]").forEach((b) => (b.onclick = () => {
    type = b.dataset.t;
    form.querySelectorAll("[data-t]").forEach((x) => x.classList.toggle("on", x === b));
    pbtn.textContent = type === "redeem" ? "Redeem points" : "Add points";
  }));
  form.onsubmit = async (e) => {
    e.preventDefault();
    const err = form.querySelector("#perr"); err.textContent = ""; pbtn.disabled = true;
    try {
      await api("POST", `/customers/${encodeURIComponent(id)}/points`, { type, points: Number(val("#points")), note: val("#note") });
      toast(type === "redeem" ? "Points redeemed" : "Points added");
      customerPage(id);
    } catch (ex) { err.textContent = ex.message; pbtn.disabled = false; }
  };
  const edit = $root.querySelector("#edit");
  edit.onsubmit = async (e) => {
    e.preventDefault();
    const err = edit.querySelector("#eerr"); err.textContent = "";
    await busy(edit.querySelector("button"), async () => {
      try {
        await api("PUT", `/customers/${encodeURIComponent(id)}`, { name: val("#cname"), email: val("#cemail"),
          birthday: val("#bday") || null, anniversary: val("#anni") || null, whatsapp_opt_in: edit.querySelector("#optin").checked });
        toast("Details saved");
      } catch (ex) { err.textContent = ex.message; }
    });
  };
}

// ---------- campaigns ----------
const CAMPAIGN_SEGMENTS = { all: "All customers", new: "New (1 visit)", regular: "Regulars (3+ visits)", inactive: "Inactive 30+ days",
  inactive_60: "Inactive 60+ days", birthday_month: "Birthday this month", anniversary_month: "Anniversary this month",
  has_points: "100+ points to spend", big_spenders: "Spent ₹5,000+", joined_qr: "Joined by QR, no bill yet", tier: "A membership tier" };

async function campaignsPage() {
  shell("#/campaigns", loading());
  const { campaigns } = await api("GET", "/campaigns");
  setMain(`
    ${head("Campaigns", "Send WhatsApp offers to a group of customers", `<button class="btn" id="newc">New campaign</button>`)}
    <div class="card" style="padding:6px 14px">${campaigns.length ? `
      <table class="tbl"><thead><tr><th>Campaign</th><th class="only-wide">Audience</th><th class="r">Sent to</th><th class="r only-wide">Visits in 14 days</th><th></th></tr></thead><tbody>
      ${campaigns.map((c) => `<tr>
        <td><div style="font-weight:600">${esc(c.name)}</div><div class="small muted">${c.status === "scheduled" ? "Scheduled for " + fmtDateTime(c.scheduled_at) : fmtDateTime(c.scheduled_at)}${c.bonus_points ? ` · +${int(c.bonus_points)} pts` : ""}</div></td>
        <td class="only-wide">${esc(CAMPAIGN_SEGMENTS[c.segment] || c.segment)}</td>
        <td class="r num">${int(c.recipients)}</td>
        <td class="r num only-wide">${int(c.visits_after)}</td>
        <td class="r">${c.status === "scheduled" ? `<button class="btn ghost sm" data-cancel="${esc(c.id)}">Cancel</button>` : `<span class="pill ${c.status === "cancelled" ? "bad" : "good"}">${esc(c.status)}</span>`}</td></tr>`).join("")}
      </tbody></table>` : `<div class="empty">No campaigns yet.<br>Bring back inactive customers, announce a new dish, or send festival offers.</div>`}</div>`);
  $root.querySelector("#newc").onclick = () => go("#/campaigns/new");
  $root.querySelectorAll("[data-cancel]").forEach((b) => (b.onclick = () => busy(b, async () => {
    if (!confirm("Cancel this scheduled campaign? Bonus points already given stay with customers.")) return;
    try { await api("POST", `/campaigns/${b.dataset.cancel}/cancel`, {}); toast("Campaign cancelled"); campaignsPage(); } catch (ex) { toast(ex.message); }
  })));
}

const TEMPLATES = [
  ["Win back", "inactive", "Hi {name}, we miss you at {restaurant}! Come back this week and enjoy 15% off. You have {points} points waiting."],
  ["Festival offer", "all", "Happy festivities from {restaurant}, {name}! 🎉 Celebrate with us — flat 10% off on your next visit."],
  ["New dish", "regular", "Hi {name}! Our chef has a new special at {restaurant}. Be among the first to try it this weekend."],
  ["Use your points", "has_points", "Hi {name}, you have {points} points at {restaurant} — that's ₹{points} off your next meal!"],
];

async function newCampaignPage() {
  shell("#/campaigns", loading());
  const [{ tiers }, settings] = await Promise.all([api("GET", "/tiers"), api("GET", "/settings")]);
  setMain(`
    <a class="back" href="#/campaigns">${icon("back", 18)} Campaigns</a>
    ${head("New campaign")}
    <div class="grid two">
      <form class="card" id="f">
        <label>Start from a template</label>
        <div class="chips" style="margin:0">${TEMPLATES.map((t, i) => `<button type="button" class="chip" data-tpl="${i}">${t[0]}</button>`).join("")}</div>
        <label for="cname">Campaign name</label><input id="cname" maxlength="100" placeholder="e.g. Diwali offer" required>
        <div class="formgrid"><div><label for="seg">Send to</label><select id="seg">${Object.entries(CAMPAIGN_SEGMENTS)
          .filter(([k]) => k !== "tier" || tiers.length).map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select></div>
          <div id="tierbox" hidden><label for="tier">Tier</label><select id="tier">${tiers.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join("")}</select></div></div>
        <div class="help" id="aud">Counting…</div>
        <label for="msg">Message</label><textarea id="msg" maxlength="1000" required></textarea>
        <div class="placeholders">${["{name}", "{restaurant}", "{points}", "{bonus}"].map((p) => `<button type="button" data-ph="${p}">${p}</button>`).join("")}</div>
        <div class="formgrid"><div><label for="bonus">Bonus points (optional)</label><input id="bonus" type="number" min="0" value="0"><div class="help">Added to every customer in this group</div></div>
          <div><label for="when">When</label><select id="when"><option value="now">Send now</option><option value="later">Schedule</option></select></div></div>
        <div id="whenbox" hidden><label for="at">Date and time</label><input id="at" type="datetime-local"></div>
        <div class="err" id="err"></div>
        <button class="btn block" type="submit" id="send">Send campaign</button>
      </form>
      <div class="grid" style="align-content:start">
        <div class="card"><h2>Preview</h2><div class="msg-preview" id="prev"></div>
          <p class="small muted">Messages go out on WhatsApp once your WhatsApp account is connected. Until then they wait in <a href="#/messages">Messages</a>.</p></div>
      </div>
    </div>`);
  const f = $root.querySelector("#f");
  const preview = () => {
    const bonus = Number(val("#bonus")) || 0;
    $root.querySelector("#prev").textContent = (val("#msg") || "Your message will appear here.")
      .replaceAll("{name}", "Priya").replaceAll("{restaurant}", settings.restaurant_name)
      .replaceAll("{points}", String(120 + bonus)).replaceAll("{bonus}", String(bonus));
  };
  const audience = async () => {
    const seg = val("#seg");
    $root.querySelector("#tierbox").hidden = seg !== "tier";
    const p = new URLSearchParams({ segment: seg }); if (seg === "tier") p.set("tier", val("#tier"));
    try { const r = await api("GET", `/campaigns/audience?${p}`); $root.querySelector("#aud").textContent = `${int(r.count)} customers will get this (only those who allow WhatsApp).`; }
    catch (ex) { $root.querySelector("#aud").textContent = ex.message; }
  };
  f.querySelectorAll("[data-tpl]").forEach((b) => (b.onclick = () => {
    const [name, seg, msg] = TEMPLATES[b.dataset.tpl];
    f.querySelector("#cname").value = name; f.querySelector("#seg").value = seg; f.querySelector("#msg").value = msg;
    audience(); preview();
  }));
  f.querySelectorAll("[data-ph]").forEach((b) => (b.onclick = () => {
    const ta = f.querySelector("#msg"), s = ta.selectionStart ?? ta.value.length;
    ta.value = ta.value.slice(0, s) + b.dataset.ph + ta.value.slice(ta.selectionEnd ?? s); ta.focus(); preview();
  }));
  f.querySelector("#seg").onchange = audience; f.querySelector("#tier").onchange = audience;
  f.querySelector("#msg").oninput = preview; f.querySelector("#bonus").oninput = preview;
  f.querySelector("#when").onchange = () => {
    const later = val("#when") === "later";
    $root.querySelector("#whenbox").hidden = !later;
    f.querySelector("#send").textContent = later ? "Schedule campaign" : "Send campaign";
  };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const err = f.querySelector("#err"); err.textContent = "";
    let scheduled_at = null;
    if (val("#when") === "later") {
      if (!val("#at")) { err.textContent = "Choose a date and time"; return; }
      scheduled_at = new Date(val("#at")).toISOString();
    }
    await busy(f.querySelector("#send"), async () => {
      try {
        const r = await api("POST", "/campaigns", { name: val("#cname"), segment: val("#seg"), tier: val("#tier"), message: val("#msg"),
          bonus_points: Number(val("#bonus")) || 0, scheduled_at });
        toast(`Campaign ${scheduled_at ? "scheduled" : "queued"} for ${int(r.recipients)} customers`); go("#/campaigns");
      } catch (ex) { err.textContent = ex.message; }
    });
  };
  audience(); preview();
}

// ---------- automations ----------
const AUTO = {
  birthday: ["Birthday wishes", "Sent at 9 AM on the customer's birthday.", null],
  anniversary: ["Anniversary wishes", "Sent at 9 AM on the customer's anniversary.", null],
  winback: ["We miss you", "Sent when a customer hasn't visited for a while.", "Days without a visit"],
  feedback: ["Feedback request", "Sent after each bill, with a link to rate their visit.", "Hours after the bill"],
};

async function automationsPage() {
  shell("#/automations", loading());
  const { automations } = await api("GET", "/automations");
  setMain(`${head("Automations", "Messages that go out on their own, every day")}
    <div class="grid cols2">${automations.map((a) => {
      const [title, desc, daysLabel] = AUTO[a.kind];
      return `<form class="card" data-kind="${a.kind}">
        <div class="card-head"><div><h2>${title}</h2><div class="small muted">${desc}</div></div>
          <label class="switch" title="On/off"><input type="checkbox" name="enabled" ${a.enabled ? "checked" : ""} aria-label="${title} on or off"><span></span></label></div>
        <div class="formgrid">
          ${daysLabel ? `<div><label>${daysLabel}</label><input name="days" type="number" min="${a.kind === "winback" ? 7 : 0}" max="${a.kind === "winback" ? 365 : 72}" value="${a.days}"></div>` : ""}
          ${a.kind !== "feedback" ? `<div><label>Bonus points</label><input name="bonus_points" type="number" min="0" value="${a.bonus_points}"></div>` : ""}
        </div>
        <label>Message</label><textarea name="message" maxlength="1000">${esc(a.message)}</textarea>
        <div class="help">Use {name}, {restaurant}${a.kind === "feedback" ? ", {link}" : ", {bonus}"}. Sent in the last 30 days: ${int(a.sent_30d)}</div>
        <button class="btn ghost" type="submit" style="margin-top:14px">Save</button>
      </form>`;
    }).join("")}</div>`);
  $root.querySelectorAll("form[data-kind]").forEach((f) => {
    const save = async () => {
      const fd = new FormData(f);
      await api("PUT", `/automations/${f.dataset.kind}`, { enabled: f.querySelector("[name=enabled]").checked,
        days: Number(fd.get("days") ?? 0), bonus_points: Number(fd.get("bonus_points") ?? 0), message: fd.get("message") });
    };
    f.onsubmit = async (e) => { e.preventDefault(); await busy(f.querySelector("button"), async () => { try { await save(); toast("Saved"); } catch (ex) { toast(ex.message); } }); };
    f.querySelector("[name=enabled]").onchange = async (e) => {
      try { await save(); toast(e.target.checked ? "Turned on" : "Turned off"); } catch (ex) { e.target.checked = !e.target.checked; toast(ex.message); }
    };
  });
}

// ---------- feedback ----------
async function feedbackPage(params) {
  const rating = Number(params.get("rating")) || 0, page = Number(params.get("page")) || 1;
  shell("#/feedback", loading());
  const { summary: s, feedback, total } = await api("GET", `/feedback?rating=${rating}&page=${page}`);
  const pct = (n) => s.responses ? Math.round((n / s.responses) * 100) : 0;
  setMain(`${head("Feedback", `${int(s.responses)} reviews from ${int(s.requested)} requests`)}
    <div class="grid two" style="margin-bottom:14px">
      <div class="card"><div class="hbars">${[5, 4, 3, 2, 1].map((n) => `<div class="hb"><span>${n} ★</span><span class="track"><i style="width:${pct(s["r" + n])}%"></i></span><span class="num small muted">${int(s["r" + n])}</span></div>`).join("")}</div></div>
      <div class="card" style="display:grid;place-items:center;text-align:center"><div><div class="bigrating">${s.average ?? "—"}</div>${stars(s.average)}<div class="small muted" style="margin-top:6px">Average rating</div></div></div>
    </div>
    <div class="chips">${[[0, "All"], [5, "5 ★"], [4, "4 ★"], [3, "3 ★"], [2, "2 ★"], [1, "1 ★"]].map(([k, l]) => `<button class="chip ${rating === k ? "on" : ""}" data-r="${k}">${l}</button>`).join("")}</div>
    <div class="card" style="padding:6px 14px"><div class="list">${feedback.length ? feedback.map((f) => `
      <div class="row"><div class="grow">${stars(f.rating)}
        <div style="margin:4px 0">${f.comment ? esc(f.comment) : '<span class="muted">No comment</span>'}</div>
        <div class="small muted">${f.customer_id ? `<a href="#/customers/${esc(f.customer_id)}">${esc(f.customer_name || phoneFmt(f.phone))}</a> · ` : ""}${fmtDateTime(f.submitted_at)}</div></div></div>`).join("")
      : `<div class="empty">No feedback yet. Customers get a feedback link after each bill${isManager() ? ` (turn it on in <a href="#/automations">Automations</a>)` : ""}.</div>`}</div></div>
    <div class="pager" id="pager"></div>`);
  $root.querySelectorAll("[data-r]").forEach((b) => (b.onclick = () => go(`#/feedback${b.dataset.r !== "0" ? "?rating=" + b.dataset.r : ""}`)));
  pager({ total, page }, (p) => go(`#/feedback?rating=${rating}&page=${p}`));
}

// ---------- reports ----------
async function reportsPage(params) {
  const days = Number(params.get("days")) || 30;
  shell("#/reports", loading());
  const r = await api("GET", `/reports?days=${days}`);
  const s = r.summary;
  const maxSrc = Math.max(1, ...r.by_source.map((x) => x.revenue));
  const maxWk = Math.max(1, ...r.weekly.map((w) => w.new_customers + w.returning_customers));
  const DOW = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const wd = Object.fromEntries(r.weekday.map((d) => [d.dow, d]));
  const maxDow = Math.max(1, ...r.weekday.map((d) => d.revenue));
  const maxTier = Math.max(1, ...r.tiers.map((x) => x.customers));
  const returningShare = s.revenue ? Math.round((s.returning_revenue / s.revenue) * 100) : 0;
  setMain(`${head("Reports", "", `<select id="days" aria-label="Period">${[[7, "Last 7 days"], [30, "Last 30 days"], [90, "Last 90 days"], [365, "Last 12 months"]]
      .map(([k, l]) => `<option value="${k}" ${days === k ? "selected" : ""}>${l}</option>`).join("")}</select>`)}
    <div class="grid stats">
      <div class="card stat"><div class="label">Sales</div><div class="value num">${inr(s.revenue)}</div><div class="hint">${int(s.bills)} bills · avg ${inr(s.avg_bill)}</div></div>
      <div class="card stat"><div class="label">Customers who visited</div><div class="value num">${int(s.customers)}</div><div class="hint">${int(s.new_customers)} new · ${int(s.returning_customers)} returning</div></div>
      <div class="card stat"><div class="label">Sales from returning customers</div><div class="value num">${returningShare}%</div><div class="hint">${inr(s.returning_revenue)}</div></div>
      <div class="card stat"><div class="label">Points redeemed</div><div class="value num">${int(s.points_redeemed)}</div><div class="hint">${int(s.points_issued)} given out</div></div>
    </div>
    <div class="grid cols2">
      <div class="card"><h2>New vs returning customers, by week</h2>
        <div class="stack">${r.weekly.map((w) => `<div class="col" title="Week of ${fmtDay(w.week)}: ${w.new_customers} new, ${w.returning_customers} returning">
          <div class="bars"><i style="height:${(w.new_customers / maxWk) * 100}%;background:#ffc9a8;border-radius:6px 6px 0 0"></i>
          <i style="height:${(w.returning_customers / maxWk) * 100}%;background:var(--accent);border-radius:${w.new_customers ? "0 0" : "6px 6px"} 2px 2px"></i></div>
          <div class="d">${fmtDay(w.week)}</div></div>`).join("")}</div>
        <div class="legend"><span><b style="background:#ffc9a8"></b>New</span><span><b style="background:var(--accent)"></b>Returning</span></div></div>
      <div class="card"><h2>Sales by source</h2><div class="hbars">${r.by_source.length ? r.by_source.map((x) => `
        <div class="hb"><span class="lbl">${esc(x.source)}</span><span class="track"><i style="width:${(x.revenue / maxSrc) * 100}%"></i></span><span class="num small">${inr(x.revenue)}</span></div>`).join("") : `<div class="empty">No bills in this period.</div>`}</div></div>
      <div class="card"><h2>Sales by day of week</h2><div class="hbars">${[1, 2, 3, 4, 5, 6, 7].map((d) => `
        <div class="hb"><span>${DOW[d]}</span><span class="track"><i style="width:${((wd[d]?.revenue || 0) / maxDow) * 100}%"></i></span><span class="num small">${inr(wd[d]?.revenue || 0)}</span></div>`).join("")}</div></div>
      <div class="card"><h2>Customers by tier</h2><div class="hbars">${r.tiers.map((t) => `
        <div class="hb"><span class="lbl">${esc(t.tier)}</span><span class="track"><i style="width:${(t.customers / maxTier) * 100}%"></i></span><span class="num small">${int(t.customers)}</span></div>`).join("") || `<div class="empty">No customers yet.</div>`}</div></div>
    </div>
    <div class="card" style="margin-top:14px"><h2>Top customers</h2>${r.top_customers.length ? `
      <table class="tbl"><thead><tr><th>#</th><th>Customer</th><th class="r">Visits</th><th class="r">Spent</th></tr></thead><tbody>
      ${r.top_customers.map((c, i) => `<tr><td class="muted">${i + 1}</td><td><a href="#/customers/${esc(c.id)}">${esc(c.name || phoneFmt(c.phone))}</a></td><td class="r num">${int(c.visits)}</td><td class="r num">${inr(c.spend)}</td></tr>`).join("")}
      </tbody></table>` : `<div class="empty">No bills in this period.</div>`}</div>`);
  $root.querySelector("#days").onchange = (e) => go(`#/reports?days=${e.target.value}`);
}

// ---------- bills ----------
async function billsPage(params) {
  const page = Number(params.get("page")) || 1, status = params.get("status") || "";
  shell("#/bills", `${head("Bills", `<span id="count">&nbsp;</span>`)}
    <div class="chips">${[["", "All"], ["completed", "Completed"], ["cancelled", "Cancelled"]].map(([k, l]) => `<button class="chip ${status === k ? "on" : ""}" data-s="${k}">${l}</button>`).join("")}</div>
    <div class="card" style="padding:6px 14px"><div id="list">${loading()}</div></div><div class="pager" id="pager"></div>`);
  $root.querySelectorAll("[data-s]").forEach((b) => (b.onclick = () => go(`#/bills${b.dataset.s ? "?status=" + b.dataset.s : ""}`)));
  const data = await api("GET", `/orders?page=${page}&status=${status}`);
  $root.querySelector("#count").textContent = `${int(data.total)} bills from Petpooja`;
  const multi = (ME.outlets || []).length > 1;
  $root.querySelector("#list").innerHTML = data.orders.length ? `<table class="tbl"><thead><tr><th>Amount</th><th>Customer</th><th class="only-wide">Source</th>${multi ? '<th class="only-wide">Branch</th>' : ""}<th class="only-wide">Time</th><th class="r">Points</th></tr></thead><tbody>
    ${data.orders.map((o) => `<tr><td><div class="num" style="font-weight:600">${inr(o.amount)}</div><div class="small muted hide-wide">${esc(o.source || "Bill")} · ${fmtDateTime(o.ordered_at)}</div></td>
      <td>${o.customer_id ? `<a href="#/customers/${esc(o.customer_id)}">${esc(o.customer_name || phoneFmt(o.phone))}</a>` : `<span class="muted">No phone</span>`}</td>
      <td class="only-wide">${esc(o.source || "—")}</td>${multi ? `<td class="only-wide">${esc(o.outlet_name)}</td>` : ""}
      <td class="only-wide">${fmtDateTime(o.ordered_at)}</td>
      <td class="r">${o.status === "cancelled" ? '<span class="pill bad">Cancelled</span>' : o.points_earned ? `<span class="pill good">+${int(o.points_earned)}</span>` : ""}</td></tr>`).join("")}
    </tbody></table>` : `<div class="empty">No bills yet.${isManager() ? ` Connect Petpooja, or send a test bill from <a href="#/settings?tab=branches">Settings</a>.` : ""}</div>`;
  pager(data, (p) => go(`#/bills?page=${p}${status ? "&status=" + status : ""}`));
}

// ---------- messages ----------
async function messagesPage(params) {
  const page = Number(params.get("page")) || 1;
  shell("#/messages", loading());
  const data = await api("GET", `/messages?page=${page}`);
  const text = (m) => m.message || ({ welcome_first_visit: "Welcome + points earned", thank_you_visit: "Thank you + points earned", feedback_request: "Feedback link" }[m.template] || m.template);
  setMain(`${head("Messages", `${int(data.total)} WhatsApp messages`)}
    <div class="card" style="margin-bottom:14px;background:var(--accent-soft);border-color:transparent"><strong>WhatsApp isn't connected yet.</strong>
      <span class="muted">Messages are saved here and will be sent once a WhatsApp Business account is connected.</span></div>
    <div class="card" style="padding:6px 14px"><div class="list">${data.messages.length ? data.messages.map((m) => `
      <div class="row" style="align-items:flex-start"><div class="grow"><div class="t"><a href="#/customers/${esc(m.customer_id)}">${esc(m.customer_name || phoneFmt(m.phone))}</a> <span class="small muted" style="font-weight:400">· ${esc(KIND[m.kind] || m.kind || "Message")}</span></div>
        <div class="small" style="margin-top:2px;white-space:normal">${esc(text(m))}</div><div class="small muted">${fmtDateTime(m.sent_at || m.scheduled_at)}</div></div>
        <span class="pill ${m.status === "sent" ? "good" : m.status === "failed" ? "bad" : ""}">${esc(m.status === "pending" ? "waiting" : m.status)}</span></div>`).join("")
      : `<div class="empty">No messages yet.</div>`}</div></div><div class="pager" id="pager"></div>`);
  pager(data, (p) => go(`#/messages?page=${p}`));
}

// ---------- QR & join page ----------
async function qrPage() {
  shell("#/qr", loading());
  const [me, settings] = await Promise.all([api("GET", "/me"), api("GET", "/settings")]);
  ME = me;
  setMain(`${head("QR code & join page", "Put this QR on tables and the counter. Customers scan, join and get points.")}
    <div class="grid two">
      <div class="card" id="poster" style="text-align:center">
        <div style="font-size:1.3rem;font-weight:800">${esc(me.restaurant_name)}</div>
        <div class="muted" style="margin:4px 0 14px">Scan to join our rewards${settings.join_bonus ? ` and get <b>${int(settings.join_bonus)} points</b> free` : ""}</div>
        <div class="qrbox" style="max-width:260px;margin:0 auto"><canvas id="qr" width="220" height="220" aria-label="QR code"></canvas></div>
        <div class="small muted" style="margin-top:12px;word-break:break-all">${esc(me.join_url)}</div>
      </div>
      <div class="grid no-print" style="align-content:start">
        <div class="card"><h2>Use it</h2>
          <div class="actions"><button class="btn" id="dl">Download QR</button><button class="btn ghost" id="print">Print poster</button>
            <button class="btn ghost" id="copy">Copy link</button><a class="btn ghost" href="${esc(me.join_url)}" target="_blank" rel="noopener">Open page</a></div></div>
        <div class="card"><h2>What customers see</h2><p class="small muted" style="margin:0">A simple page with your restaurant name where they enter their name, mobile number and birthday to join. They can also check their points anytime.</p>
          <p class="small muted">Join bonus: <b>${int(settings.join_bonus)} points</b> · change it in <a href="#/settings">Settings</a>.</p></div>
      </div>
    </div>`);
  const draw = () => {
    const canvas = $root.querySelector("#qr");
    if (!window.qrcode || !canvas) return;
    const qr = window.qrcode(0, "M"); qr.addData(me.join_url); qr.make();
    const n = qr.getModuleCount(), quiet = 2, scale = Math.max(4, Math.floor(440 / (n + quiet * 2)));
    canvas.width = canvas.height = (n + quiet * 2) * scale;
    const ctx = canvas.getContext("2d"); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.fillStyle = "#1d2126";
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
  };
  if (!window.qrcode) {
    const sc = document.createElement("script"); sc.src = "/vendor/qrcode.js"; sc.onload = draw; document.head.appendChild(sc);
  } else draw();
  $root.querySelector("#dl").onclick = () => {
    const a = document.createElement("a"); a.download = "loyalty-qr.png"; a.href = $root.querySelector("#qr").toDataURL("image/png"); a.click();
  };
  $root.querySelector("#print").onclick = () => window.print();
  $root.querySelector("#copy").onclick = async () => { try { await navigator.clipboard.writeText(me.join_url); toast("Link copied"); } catch { prompt("Copy this link:", me.join_url); } };
}

// ---------- settings ----------
async function settingsPage(params) {
  const tabs = isManager() ? [["general", "Loyalty rules"], ["tiers", "Tiers"], ["branches", "Petpooja & branches"], ["team", "Team"], ["account", "Account"]] : [["account", "Account"]];
  const tab = tabs.some((t) => t[0] === params.get("tab")) ? params.get("tab") : tabs[0][0];
  shell("#/settings", `${head("Settings")}<nav class="tabs">${tabs.map(([k, l]) => `<a href="#/settings?tab=${k}" class="${tab === k ? "on" : ""}">${l}</a>`).join("")}</nav><div id="tab">${loading()}</div>`);
  const el = $root.querySelector("#tab");
  await ({ general: settingsGeneral, tiers: settingsTiers, branches: settingsBranches, team: settingsTeam, account: settingsAccount })[tab](el);
}

async function settingsGeneral(el) {
  const s = await api("GET", "/settings");
  el.innerHTML = `<div class="grid two"><form class="card" id="rules"><h2>Restaurant</h2>
      <label for="rname">Restaurant name</label><input id="rname" value="${esc(s.restaurant_name)}" maxlength="120" required>
      <div class="formgrid"><div><label for="rphone">Phone</label><input id="rphone" value="${esc(s.phone || "")}" maxlength="20" inputmode="tel"></div>
      <div><label for="rcity">City</label><input id="rcity" value="${esc(s.city || "")}" maxlength="60"></div></div>
      <label for="greview">Google review link</label><input id="greview" value="${esc(s.google_review_url || "")}" placeholder="https://g.page/r/…/review" maxlength="500">
      <div class="help">Customers who rate 4–5 stars are invited to review you on Google.</div>
      <h2 style="margin-top:24px">Points</h2>
      <div class="formgrid">
        <div><label for="earn">Points per bill (%)</label><input id="earn" type="number" step="0.5" min="0" max="100" value="${s.earn_percent}" required>
          <div class="help">${s.earn_percent}% of ₹1,000 = ${Math.floor(10 * s.earn_percent)} points</div></div>
        <div><label for="minb">Minimum bill (₹)</label><input id="minb" type="number" min="0" value="${s.min_bill_amount}" required><div class="help">Smaller bills earn no points</div></div>
        <div><label for="welcome">Welcome bonus</label><input id="welcome" type="number" min="0" value="${s.welcome_bonus}" required><div class="help">On a customer's first bill</div></div>
        <div><label for="joinb">QR join bonus</label><input id="joinb" type="number" min="0" value="${s.join_bonus}" required><div class="help">When they join by scanning your QR</div></div>
      </div>
      <label class="check"><input id="thanks" type="checkbox" ${s.send_thank_you ? "checked" : ""}> Send a WhatsApp thank-you after every bill</label>
      <div class="err" id="rerr"></div>
      <button class="btn" type="submit">Save</button></form>
    <div class="card" style="align-self:start"><h2>How points work</h2><p class="small muted" style="margin:0">Customers earn points on every bill from Petpooja. 1 point = ₹1 off. Staff redeem points from the customer's page. Cancelled bills take their points back automatically.</p></div></div>`;
  const f = el.querySelector("#rules");
  f.onsubmit = async (e) => {
    e.preventDefault(); const err = f.querySelector("#rerr"); err.textContent = "";
    await busy(f.querySelector("button[type=submit]"), async () => {
      try {
        await api("PUT", "/settings", { restaurant_name: val("#rname"), phone: val("#rphone"), city: val("#rcity"), google_review_url: val("#greview"),
          earn_percent: Number(val("#earn")), min_bill_amount: Number(val("#minb")), welcome_bonus: Number(val("#welcome")),
          join_bonus: Number(val("#joinb")), send_thank_you: f.querySelector("#thanks").checked, tiers_enabled: s.tiers_enabled });
        ME.restaurant_name = val("#rname"); toast("Saved"); settingsPage(new URLSearchParams("tab=general"));
      } catch (ex) { err.textContent = ex.message; }
    });
  };
}

async function settingsTiers(el) {
  const [{ tiers }, s] = await Promise.all([api("GET", "/tiers"), api("GET", "/settings")]);
  let rows = tiers.length ? tiers.map((t) => ({ ...t })) : [
    { name: "Silver", min_spend: 0, earn_percent: s.earn_percent },
    { name: "Gold", min_spend: 5000, earn_percent: s.earn_percent * 1.5 },
    { name: "Platinum", min_spend: 15000, earn_percent: s.earn_percent * 2 }];
  const render = () => {
    el.innerHTML = `<form class="card" id="tf" style="max-width:780px">
      <div class="card-head"><div><h2>Membership tiers</h2><div class="small muted">Customers move up automatically as they spend more, and earn more points per bill.</div></div>
        <label class="switch"><input type="checkbox" id="ten" ${s.tiers_enabled ? "checked" : ""} aria-label="Tiers on or off"><span></span></label></div>
      ${rows.map((t, i) => `<div class="tier-row" data-i="${i}">
        <div><label>Name</label><input data-k="name" value="${esc(t.name)}" maxlength="30"></div>
        <div><label>From lifetime spend (₹)</label><input data-k="min_spend" type="number" min="0" value="${t.min_spend}"></div>
        <div><label>Points %</label><input data-k="earn_percent" type="number" min="0" max="100" step="0.5" value="${t.earn_percent}"></div>
        <button type="button" class="icon-btn" data-del="${i}" aria-label="Remove tier">✕</button></div>
        ${t.customers !== undefined ? `<div class="help" style="margin:-4px 0 10px">${int(t.customers)} customers in ${esc(t.name)}</div>` : ""}`).join("")}
      <button type="button" class="btn ghost sm" id="addt" ${rows.length >= 8 ? "disabled" : ""}>+ Add tier</button>
      <div class="err" id="terr"></div>
      <button class="btn block" type="submit">Save tiers</button></form>`;
    el.querySelectorAll(".tier-row input").forEach((inp) => (inp.oninput = () => {
      const i = Number(inp.closest(".tier-row").dataset.i), k = inp.dataset.k; rows[i][k] = k === "name" ? inp.value : Number(inp.value);
    }));
    el.querySelectorAll("[data-del]").forEach((b) => (b.onclick = () => { rows.splice(Number(b.dataset.del), 1); render(); }));
    el.querySelector("#addt").onclick = () => { rows.push({ name: "", min_spend: 0, earn_percent: s.earn_percent }); render(); };
    const f = el.querySelector("#tf");
    f.onsubmit = async (e) => {
      e.preventDefault(); const err = f.querySelector("#terr"); err.textContent = "";
      await busy(f.querySelector("button[type=submit]"), async () => {
        try {
          const r = await api("PUT", "/tiers", { tiers: rows.map(({ id, name, min_spend, earn_percent }) => ({ id, name, min_spend, earn_percent })) });
          await api("PUT", "/settings", { ...s, tiers_enabled: f.querySelector("#ten").checked });
          rows = r.tiers.map((t) => ({ ...t })); s.tiers_enabled = f.querySelector("#ten").checked; toast("Tiers saved"); render();
        } catch (ex) { err.textContent = ex.message; }
      });
    };
  };
  render();
}

async function settingsBranches(el) {
  const me = await api("GET", "/me"); ME = me;
  el.innerHTML = `<div class="grid two"><div class="card"><h2>Petpooja connection</h2>
    <p class="small muted" style="margin-top:0">Give each branch's link to Petpooja support. Every bill is then sent here automatically.</p>
    ${me.outlets.map((o) => `<div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--line)">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
        <strong>${esc(o.name)}</strong><span class="pill ${o.last_bill_at ? "good" : ""}">${o.last_bill_at ? "Last bill " + ago(o.last_bill_at) : "Waiting for bills"}</span></div>
      <div class="url"><code title="${esc(o.webhook_url)}">${esc(o.webhook_url)}</code><button class="btn ghost sm" data-copy="${esc(o.webhook_url)}">Copy</button></div>
      <div class="actions" style="margin-top:8px"><button class="btn ghost sm" data-test="${esc(o.id)}">Send a test bill</button>
        <button class="btn ghost sm" data-rename="${esc(o.id)}" data-name="${esc(o.name)}" data-pp="${esc(o.petpooja_restaurant_id || "")}">Edit</button></div></div>`).join("")}
    </div>
    <form class="card" id="addo" style="align-self:start"><h2>Add a branch</h2><p class="small muted" style="margin-top:0">Each branch gets its own Petpooja link. Customers and points are shared across branches.</p>
      <label for="oname">Branch name</label><input id="oname" maxlength="100" required placeholder="e.g. Indiranagar">
      <button class="btn block" type="submit">Add branch</button></form></div>`;
  el.querySelectorAll("[data-copy]").forEach((b) => (b.onclick = async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); toast("Link copied"); } catch { prompt("Copy this link:", b.dataset.copy); }
  }));
  el.querySelectorAll("[data-test]").forEach((b) => (b.onclick = () => busy(b, async () => {
    try { const r = await api("POST", "/test-bill", { outlet_id: b.dataset.test }); toast(`Test bill: ${r.name}, ${inr(r.amount)} → +${r.points_earned} points`); }
    catch (ex) { toast(ex.message); }
  })));
  el.querySelectorAll("[data-rename]").forEach((b) => (b.onclick = () => modal(`<h2>Edit branch</h2><form id="f">
      <label for="bn">Branch name</label><input id="bn" value="${esc(b.dataset.name)}" maxlength="100" required>
      <label for="bp">Petpooja restaurant ID (optional)</label><input id="bp" value="${esc(b.dataset.pp)}" maxlength="60">
      <div class="err" id="be"></div>
      <div class="actions" style="margin-top:16px"><button class="btn" type="submit">Save</button><button class="btn ghost" type="button" data-close>Cancel</button></div></form>`,
    (m, close) => (m.querySelector("#f").onsubmit = async (e) => {
      e.preventDefault();
      try { await api("PUT", `/outlets/${b.dataset.rename}`, { name: m.querySelector("#bn").value, petpooja_restaurant_id: m.querySelector("#bp").value }); close(); toast("Saved"); settingsBranches(el); }
      catch (ex) { m.querySelector("#be").textContent = ex.message; }
    }))));
  const f = el.querySelector("#addo");
  f.onsubmit = async (e) => {
    e.preventDefault();
    await busy(f.querySelector("button"), async () => { try { await api("POST", "/outlets", { name: val("#oname") }); toast("Branch added"); settingsBranches(el); } catch (ex) { toast(ex.message); } });
  };
}

async function settingsTeam(el) {
  const { team, me } = await api("GET", "/team");
  const owner = ME.role === "owner";
  el.innerHTML = `<div class="grid two"><div class="card"><h2>Team</h2>
    <table class="tbl"><thead><tr><th>Name</th><th>Access</th><th class="only-wide">Last login</th>${owner ? "<th></th>" : ""}</tr></thead><tbody>
    ${team.map((t) => `<tr><td><div style="font-weight:600">${esc(t.name)}${t.id === me ? ' <span class="small muted">(you)</span>' : ""}</div><div class="small muted">${esc(t.email)}</div></td>
      <td>${owner && t.role !== "owner" ? `<select data-role="${esc(t.id)}" aria-label="Access for ${esc(t.name)}"><option value="manager" ${t.role === "manager" ? "selected" : ""}>Manager</option><option value="staff" ${t.role === "staff" ? "selected" : ""}>Staff</option></select>` : `<span class="pill" style="text-transform:capitalize">${esc(t.role)}</span>`}</td>
      <td class="only-wide small muted">${t.last_login_at ? ago(t.last_login_at) : "never"}</td>
      ${owner ? `<td class="r">${t.role !== "owner" ? `<div class="actions" style="justify-content:flex-end"><button class="btn ghost sm" data-pw="${esc(t.id)}">Reset password</button><button class="btn ghost sm" data-rm="${esc(t.id)}" data-n="${esc(t.name)}">Remove</button></div>` : ""}</td>` : ""}</tr>`).join("")}
    </tbody></table>
    <p class="small muted"><b>Manager:</b> everything except the team. <b>Staff:</b> customers, redeeming points and bills only.</p></div>
    ${owner ? `<form class="card" id="addm" style="align-self:start"><h2>Add a team member</h2>
      <label for="tn">Name</label><input id="tn" maxlength="100" required>
      <label for="te">Email</label><input id="te" type="email" maxlength="200" required>
      <label for="tp">Password</label><input id="tp" type="text" minlength="8" required autocomplete="off"><div class="help">Share it with them; they can change it in Settings → Account.</div>
      <label for="tr">Access</label><select id="tr"><option value="staff">Staff</option><option value="manager">Manager</option></select>
      <div class="err" id="terr"></div>
      <button class="btn block" type="submit">Add</button></form>` : ""}</div>`;
  el.querySelectorAll("[data-role]").forEach((s) => (s.onchange = async () => {
    try { await api("PUT", `/team/${s.dataset.role}`, { role: s.value }); toast("Access updated"); } catch (ex) { toast(ex.message); }
  }));
  el.querySelectorAll("[data-rm]").forEach((b) => (b.onclick = async () => {
    if (!confirm(`Remove ${b.dataset.n}? They won't be able to log in anymore.`)) return;
    try { await api("PUT", `/team/${b.dataset.rm}`, { remove: true }); toast("Removed"); settingsTeam(el); } catch (ex) { toast(ex.message); }
  }));
  el.querySelectorAll("[data-pw]").forEach((b) => (b.onclick = () => modal(`<h2>Reset password</h2><form id="f">
      <label for="np">New password</label><input id="np" type="text" minlength="8" required autocomplete="off">
      <div class="err" id="pe"></div><div class="actions" style="margin-top:16px"><button class="btn" type="submit">Save</button><button class="btn ghost" type="button" data-close>Cancel</button></div></form>`,
    (m, close) => (m.querySelector("#f").onsubmit = async (e) => {
      e.preventDefault();
      const sel = el.querySelector(`[data-role="${b.dataset.pw}"]`);
      try { await api("PUT", `/team/${b.dataset.pw}`, { role: sel?.value, password: m.querySelector("#np").value }); close(); toast("Password changed"); }
      catch (ex) { m.querySelector("#pe").textContent = ex.message; }
    }))));
  const f = el.querySelector("#addm");
  if (f) f.onsubmit = async (e) => {
    e.preventDefault(); const err = f.querySelector("#terr"); err.textContent = "";
    await busy(f.querySelector("button"), async () => {
      try { await api("POST", "/team", { name: val("#tn"), email: val("#te"), password: val("#tp"), role: val("#tr") }); toast("Team member added"); settingsTeam(el); }
      catch (ex) { err.textContent = ex.message; }
    });
  };
}

function settingsAccount(el) {
  el.innerHTML = `<div class="grid two"><form class="card" id="pw"><h2>Change password</h2>
      <label for="cur">Current password</label><input id="cur" type="password" autocomplete="current-password" required>
      <label for="nw">New password</label><input id="nw" type="password" minlength="8" autocomplete="new-password" required>
      <div class="err" id="perr"></div><button class="btn" type="submit" style="margin-top:14px">Change password</button></form>
    <div class="card" style="align-self:start"><h2>Account</h2><dl class="kv"><dt>Name</dt><dd>${esc(ME.user_name)}</dd><dt>Email</dt><dd>${esc(ME.email)}</dd>
      <dt>Access</dt><dd style="text-transform:capitalize">${esc(ME.role)}</dd><dt>Plan</dt><dd style="text-transform:capitalize">${esc(ME.plan)}</dd></dl>
      <button class="btn ghost block" data-logout>Log out</button></div></div>`;
  bindLogout();
  const f = el.querySelector("#pw");
  f.onsubmit = async (e) => {
    e.preventDefault(); const err = f.querySelector("#perr"); err.textContent = "";
    await busy(f.querySelector("button"), async () => {
      try { await api("PUT", "/password", { current: val("#cur"), new: val("#nw") }); f.reset(); toast("Password changed"); } catch (ex) { err.textContent = ex.message; }
    });
  };
}

// ---------- router ----------
const MANAGER_PAGES = ["/campaigns", "/campaigns/new", "/automations", "/reports", "/messages", "/qr"];

async function route() {
  const [path, qs] = (location.hash.slice(1) || "/home").split("?");
  const params = new URLSearchParams(qs || "");
  if (path === "/login" || path === "/signup") {
    if (ME) return go("#/home");
    return authPage(path.slice(1));
  }
  try {
    if (!ME) ME = await api("GET", "/me");
    if (MANAGER_PAGES.includes(path) && !isManager()) return go("#/home");
    window.scrollTo(0, 0);
    const m = path.match(/^\/customers\/(.+)$/);
    if (m) return await customerPage(decodeURIComponent(m[1]));
    switch (path) {
      case "/customers": return await customersPage(params);
      case "/campaigns": return await campaignsPage();
      case "/campaigns/new": return await newCampaignPage();
      case "/automations": return await automationsPage();
      case "/feedback": return await feedbackPage(params);
      case "/reports": return await reportsPage(params);
      case "/bills": return await billsPage(params);
      case "/messages": return await messagesPage(params);
      case "/qr": return await qrPage();
      case "/settings": return await settingsPage(params);
      case "/more": return morePage();
      default: return await homePage();
    }
  } catch (ex) {
    if (!ME) return;
    const main = document.getElementById("main");
    if (main) main.innerHTML = `<div class="empty">${esc(ex.message)}<br><br><button class="btn ghost" onclick="location.reload()">Try again</button></div>`;
  }
}
window.addEventListener("hashchange", route);
route();
