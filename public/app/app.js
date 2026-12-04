"use strict";
// Loyalty Platform dashboard. Plain JavaScript, no build step.

const $root = document.getElementById("root");
let ME = null;

// ---------- helpers ----------
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const inr = (n) => "₹" + Math.round(Number(n) || 0).toLocaleString("en-IN");
const int = (n) => (Number(n) || 0).toLocaleString("en-IN");
const fmtDate = (d) => d ? new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—";
const fmtDateTime = (d) => d ? new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "—";
const phoneFmt = (p) => p && p.length === 10 ? `${p.slice(0, 5)} ${p.slice(5)}` : (p || "");
const initials = (name, phone) => (name || "").trim() ? name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase() : (phone || "?").slice(-2);
const ago = (d) => {
  if (!d) return "never";
  const days = Math.floor((Date.now() - new Date(d)) / 86400000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  const m = Math.floor(days / 30);
  return m === 1 ? "1 month ago" : `${m} months ago`;
};

function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg; t.classList.add("show");
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("show"), 2600);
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

const ICONS = {
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.7-3.6 3.3-5.5 6.5-5.5s5.8 1.9 6.5 5.5"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14.8c1.9.7 3.1 2.4 3.5 5.2"/>',
  bill: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  out: '<path d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 17l5-5-5-5M15 12H3"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  back: '<path d="M15 18 9 12l6-6"/>',
};
const icon = (n) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[n]}</svg>`;

const NAV = [["home", "Home", "#/home"], ["users", "Customers", "#/customers"], ["bill", "Bills", "#/bills"], ["gear", "Settings", "#/settings"]];

function shell(active, content) {
  const nav = (cls) => NAV.map(([i, label, href]) => `<a href="${href}" class="${active === href ? "on" : ""}">${icon(i)}<span>${label}</span></a>`).join("");
  $root.innerHTML = `
    <div class="shell">
      <aside class="side">
        <div class="brand">Loyalty Platform</div>
        <div class="brand-sub" title="${esc(ME.restaurant_name)}">${esc(ME.restaurant_name)}</div>
        <nav class="nav">${nav()}</nav>
        <div class="bottom nav"><a href="#" data-logout>${icon("out")}<span>Log out</span></a></div>
      </aside>
      <main id="main">${content}</main>
      <nav class="tabbar">${nav()}</nav>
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
    const data = Object.fromEntries(new FormData(form));
    btn.disabled = true; err.textContent = "";
    try {
      await api("POST", signup ? "/signup" : "/login", data);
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
  const lastBill = ME.outlets.map((o) => o.last_bill_at).filter(Boolean).sort().pop();
  document.getElementById("main").innerHTML = `
    <div class="head"><div><h1>Hello, ${esc((ME.user_name || "").split(" ")[0] || "there")}</h1>
      <div class="muted">Here's how ${esc(ME.restaurant_name)} is doing.</div></div>
      <span class="pill ${lastBill ? "good" : ""}">${lastBill ? "Last bill " + ago(lastBill) : "No bills yet"}</span></div>
    <div class="grid stats">
      <div class="card stat"><div class="label">Customers</div><div class="value num">${int(s.customers)}</div><div class="hint">+${int(s.new_customers_30d)} in 30 days</div></div>
      <div class="card stat"><div class="label">Repeat customers</div><div class="value num">${repeatRate}%</div><div class="hint">${int(s.repeat_customers)} came back</div></div>
      <div class="card stat"><div class="label">Sales, 30 days</div><div class="value num">${inr(s.revenue_30d)}</div><div class="hint">${int(s.bills_30d)} bills</div></div>
      <div class="card stat"><div class="label">Points with customers</div><div class="value num">${int(s.points_outstanding)}</div><div class="hint">worth ${inr(s.points_outstanding)}</div></div>
    </div>
    <div class="grid two">
      <div class="card"><h2>Bills, last 14 days</h2>
        <div class="chart">${s.daily.map((d) => {
          const day = new Date(d.day + "T00:00:00");
          return `<div class="bar" title="${esc(day.toLocaleDateString("en-IN", { day: "numeric", month: "short" }))}: ${d.bills} bills, ${inr(d.revenue)}">
            <div class="fill ${d.bills ? "" : "zero"}" style="height:${Math.max(2, (d.bills / max) * 100)}%"></div>
            <div class="d">${day.getDate()}</div></div>`;
        }).join("")}</div></div>
      <div class="card"><h2>Needs attention</h2>
        <a class="row" href="#/customers?segment=inactive"><div class="grow"><div class="t">Inactive customers</div><div class="small muted">No visit in 30+ days</div></div><div class="right"><span class="pill ${s.inactive_customers ? "accent" : ""}">${int(s.inactive_customers)}</span></div></a>
        <div class="row"><div class="grow"><div class="t">WhatsApp messages waiting</div><div class="small muted">Sent once WhatsApp is connected</div></div><div class="right"><span class="pill">${int(s.messages_pending)}</span></div></div>
        ${s.customers ? "" : `<div class="row"><div class="grow"><div class="t">No customers yet</div><div class="small muted">Send a test bill from <a href="#/settings">Settings</a> to see how it works.</div></div></div>`}
      </div>
    </div>`;
}

// ---------- customers ----------
async function customersPage(params) {
  const q = params.get("q") || "", segment = params.get("segment") || "all", page = Number(params.get("page")) || 1;
  shell("#/customers", `
    <div class="head"><div><h1>Customers</h1><div class="muted" id="count">&nbsp;</div></div></div>
    <div class="search">${icon("search")}<input id="q" type="search" placeholder="Search by phone or name" value="${esc(q)}" autocomplete="off"></div>
    <div class="chips">${[["all", "All"], ["new", "New (1 visit)"], ["regular", "Regulars (3+)"], ["inactive", "Inactive 30d+"]]
      .map(([k, l]) => `<button class="chip ${segment === k ? "on" : ""}" data-seg="${k}">${l}</button>`).join("")}</div>
    <div class="card" style="padding:6px 14px"><div class="list" id="list">${loading()}</div></div>
    <div class="pager" id="pager"></div>`);
  const setParams = (p) => {
    const u = new URLSearchParams({ q, segment, page: 1, ...p });
    if (!u.get("q")) u.delete("q"); if (u.get("segment") === "all") u.delete("segment"); if (u.get("page") === "1") u.delete("page");
    const s = u.toString(); go("#/customers" + (s ? "?" + s : ""));
  };
  $root.querySelectorAll("[data-seg]").forEach((b) => (b.onclick = () => setParams({ segment: b.dataset.seg })));
  const input = $root.querySelector("#q");
  input.oninput = () => { clearTimeout(input._t); input._t = setTimeout(() => setParams({ q: input.value.trim() }), 350); };
  if (q) { input.focus(); input.setSelectionRange(q.length, q.length); }

  const data = await api("GET", `/customers?${new URLSearchParams({ q, segment, page })}`);
  $root.querySelector("#count").textContent = `${int(data.total)} ${data.total === 1 ? "customer" : "customers"}`;
  $root.querySelector("#list").innerHTML = data.customers.length ? data.customers.map((c) => `
    <a class="row" href="#/customers/${esc(c.id)}">
      <div class="avatar">${esc(initials(c.name, c.phone))}</div>
      <div class="grow"><div class="t">${esc(c.name || phoneFmt(c.phone))}</div>
        <div class="small muted">${esc(phoneFmt(c.phone))} · ${c.total_visits} ${c.total_visits === 1 ? "visit" : "visits"} · ${ago(c.last_visit_at)}</div></div>
      <div class="right"><div class="num" style="font-weight:700">${int(c.points_balance)} pts</div><div class="small muted num">${inr(c.total_spend)}</div></div>
    </a>`).join("") : `<div class="empty">${q || segment !== "all" ? "No customers match." : "No customers yet. They appear here after their first bill."}</div>`;
  pager(data, (p) => setParams({ page: p }));
}

function pager(data, onPage) {
  const pages = Math.ceil(data.total / 50);
  const el = $root.querySelector("#pager");
  if (pages <= 1) { el.innerHTML = ""; return; }
  el.innerHTML = `<button class="btn ghost sm" ${data.page <= 1 ? "disabled" : ""} data-p="${data.page - 1}">Previous</button>
    <span class="small muted">Page ${data.page} of ${pages}</span>
    <button class="btn ghost sm" ${data.page >= pages ? "disabled" : ""} data-p="${data.page + 1}">Next</button>`;
  el.querySelectorAll("[data-p]").forEach((b) => (b.onclick = () => onPage(Number(b.dataset.p))));
}

const REASON = { earn: "Earned on bill", welcome_bonus: "Welcome bonus", redeem: "Redeemed", reversal: "Bill cancelled", manual: "Added by staff", expiry: "Expired" };

async function customerPage(id) {
  shell("#/customers", loading());
  const { customer: c, ledger, orders } = await api("GET", `/customers/${encodeURIComponent(id)}`);
  document.getElementById("main").innerHTML = `
    <a class="back" href="#/customers">${icon("back").replace("<svg", '<svg width="18" height="18"')} Customers</a>
    <div class="head"><div><h1>${esc(c.name || phoneFmt(c.phone))}</h1><div class="muted">${esc(phoneFmt(c.phone))} · customer since ${fmtDate(c.first_visit_at)}</div></div></div>
    <div class="grid two">
      <div class="grid">
        <div class="card"><div class="label muted small">Points balance</div><div class="points-big num" id="bal">${int(c.points_balance)}</div>
          <div class="small muted">1 point = ₹1 discount</div>
          <form id="pts" style="margin-top:14px">
            <div class="seg"><button type="button" class="on" data-t="redeem">Redeem</button><button type="button" data-t="add">Add points</button></div>
            <div class="formgrid"><div><label for="points">Points</label><input id="points" type="number" inputmode="numeric" min="1" required></div>
            <div><label for="note">Note (optional)</label><input id="note" maxlength="200" placeholder="e.g. Free dessert"></div></div>
            <div class="err" id="perr"></div>
            <button class="btn" type="submit" id="pbtn">Redeem points</button>
          </form></div>
        <div class="card"><h2>Points history</h2><div class="list">${ledger.length ? ledger.map((l) => `
          <div class="row"><div class="grow"><div class="t">${esc(REASON[l.reason] || l.reason)}</div><div class="small muted">${fmtDateTime(l.created_at)}${l.note ? " · " + esc(l.note) : ""}</div></div>
          <div class="right num" style="font-weight:700;color:${l.change < 0 ? "var(--bad)" : "var(--good)"}">${l.change > 0 ? "+" : ""}${int(l.change)}</div></div>`).join("") : `<div class="empty">No points yet.</div>`}</div></div>
      </div>
      <div class="grid" style="align-content:start">
        <div class="card"><h2>Summary</h2><dl class="kv">
          <dt>Visits</dt><dd class="num">${int(c.total_visits)}</dd>
          <dt>Total spent</dt><dd class="num">${inr(c.total_spend)}</dd>
          <dt>Average bill</dt><dd class="num">${inr(c.total_visits ? c.total_spend / c.total_visits : 0)}</dd>
          <dt>Last visit</dt><dd>${ago(c.last_visit_at)}</dd></dl></div>
        <form class="card" id="edit"><h2>Details</h2>
          <label for="cname">Name</label><input id="cname" value="${esc(c.name || "")}" maxlength="100">
          <label for="bday">Birthday</label><input id="bday" type="date" value="${esc((c.birthday || "").slice(0, 10))}">
          <label for="anni">Anniversary</label><input id="anni" type="date" value="${esc((c.anniversary || "").slice(0, 10))}">
          <label class="check"><input id="optin" type="checkbox" ${c.whatsapp_opt_in ? "checked" : ""}> Send WhatsApp messages</label>
          <button class="btn ghost block" type="submit">Save details</button></form>
        <div class="card"><h2>Bills</h2><div class="list">${orders.length ? orders.map((o) => `
          <div class="row"><div class="grow"><div class="t num">${inr(o.amount)}</div><div class="small muted">${fmtDateTime(o.ordered_at)} · ${esc(o.source || "Bill")}</div></div>
          <div class="right">${o.status === "cancelled" ? '<span class="pill bad">Cancelled</span>' : `<span class="small muted">+${int(o.points_earned)} pts</span>`}</div></div>`).join("") : `<div class="empty">No bills.</div>`}</div></div>
      </div>
    </div>`;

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
      const r = await api("POST", `/customers/${encodeURIComponent(id)}/points`, { type, points: Number(form.querySelector("#points").value), note: form.querySelector("#note").value });
      toast(type === "redeem" ? "Points redeemed" : "Points added");
      customerPage(id);
    } catch (ex) { err.textContent = ex.message; pbtn.disabled = false; }
  };
  const edit = $root.querySelector("#edit");
  edit.onsubmit = async (e) => {
    e.preventDefault();
    const btn = edit.querySelector("button"); btn.disabled = true;
    try {
      await api("PUT", `/customers/${encodeURIComponent(id)}`, {
        name: edit.querySelector("#cname").value, birthday: edit.querySelector("#bday").value || null,
        anniversary: edit.querySelector("#anni").value || null, whatsapp_opt_in: edit.querySelector("#optin").checked,
      });
      toast("Details saved");
    } catch (ex) { toast(ex.message); }
    btn.disabled = false;
  };
}

// ---------- bills ----------
async function billsPage(params) {
  const page = Number(params.get("page")) || 1;
  shell("#/bills", `<div class="head"><div><h1>Bills</h1><div class="muted" id="count">&nbsp;</div></div></div>
    <div class="card" style="padding:6px 14px"><div class="list" id="list">${loading()}</div></div><div class="pager" id="pager"></div>`);
  const data = await api("GET", `/orders?page=${page}`);
  $root.querySelector("#count").textContent = `${int(data.total)} bills from Petpooja`;
  $root.querySelector("#list").innerHTML = data.orders.length ? data.orders.map((o) => {
    const who = o.customer_id ? `<a href="#/customers/${esc(o.customer_id)}">${esc(o.customer_name || phoneFmt(o.phone))}</a>` : `<span class="muted">No phone number</span>`;
    return `<div class="row"><div class="grow"><div class="t num">${inr(o.amount)} <span class="small muted" style="font-weight:400">· ${esc(o.source || "Bill")}</span></div>
      <div class="small muted">${who} · ${fmtDateTime(o.ordered_at)}${ME.outlets.length > 1 ? " · " + esc(o.outlet_name) : ""}</div></div>
      <div class="right">${o.status === "cancelled" ? '<span class="pill bad">Cancelled</span>' : o.points_earned ? `<span class="pill good">+${int(o.points_earned)} pts</span>` : ""}</div></div>`;
  }).join("") : `<div class="empty">No bills yet. Connect Petpooja, or send a test bill from <a href="#/settings">Settings</a>.</div>`;
  pager(data, (p) => go(`#/bills?page=${p}`));
}

// ---------- settings ----------
async function settingsPage() {
  shell("#/settings", loading());
  const [s, me] = await Promise.all([api("GET", "/settings"), api("GET", "/me")]);
  ME = me;
  document.getElementById("main").innerHTML = `
    <div class="head"><div><h1>Settings</h1><div class="muted">Loyalty rules and Petpooja connection</div></div></div>
    <div class="grid two">
      <form class="card" id="rules"><h2>Loyalty rules</h2>
        <label for="rname">Restaurant name</label><input id="rname" value="${esc(s.restaurant_name)}" maxlength="120" required>
        <div class="formgrid">
          <div><label for="earn">Points per bill (%)</label><input id="earn" type="number" step="0.5" min="0" max="100" value="${s.earn_percent}" required>
            <div class="help">${s.earn_percent}% of ₹1,000 = ${Math.floor(10 * s.earn_percent)} points</div></div>
          <div><label for="minb">Minimum bill (₹)</label><input id="minb" type="number" min="0" value="${s.min_bill_amount}" required>
            <div class="help">Smaller bills earn no points</div></div>
          <div><label for="welcome">Welcome bonus (points)</label><input id="welcome" type="number" min="0" value="${s.welcome_bonus}" required>
            <div class="help">Given once, on the first visit</div></div>
        </div>
        <label class="check"><input id="thanks" type="checkbox" ${s.send_thank_you ? "checked" : ""}> Send a WhatsApp thank-you after every bill</label>
        <div class="err" id="rerr"></div>
        <button class="btn" type="submit">Save rules</button>
      </form>
      <div class="grid" style="align-content:start">
        <div class="card"><h2>Petpooja connection</h2>
          <p class="small muted" style="margin-top:0">Give each branch's link to Petpooja support. Every bill is then sent here automatically.</p>
          ${me.outlets.map((o) => `
            <div style="margin-top:14px"><div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
              <strong>${esc(o.name)}</strong><span class="pill ${o.last_bill_at ? "good" : ""}">${o.last_bill_at ? "Last bill " + ago(o.last_bill_at) : "Waiting for bills"}</span></div>
              <div class="url"><code title="${esc(o.webhook_url)}">${esc(o.webhook_url)}</code><button class="btn ghost sm" data-copy="${esc(o.webhook_url)}">Copy</button></div>
              <button class="btn ghost sm" style="margin-top:8px" data-test="${esc(o.id)}">Send a test bill</button></div>`).join("")}
          <form id="addo" style="margin-top:18px;display:flex;gap:8px"><input id="oname" placeholder="New branch name" maxlength="100" required><button class="btn ghost" type="submit">Add</button></form>
        </div>
        <div class="card"><h2>Account</h2><dl class="kv"><dt>Name</dt><dd>${esc(me.user_name)}</dd><dt>Email</dt><dd>${esc(me.email)}</dd><dt>Plan</dt><dd style="text-transform:capitalize">${esc(me.plan)}</dd></dl>
          <button class="btn ghost block" data-logout>Log out</button></div>
      </div>
    </div>`;

  bindLogout();
  const rules = $root.querySelector("#rules");
  rules.onsubmit = async (e) => {
    e.preventDefault();
    const btn = rules.querySelector("button[type=submit]"), err = rules.querySelector("#rerr");
    btn.disabled = true; err.textContent = "";
    try {
      await api("PUT", "/settings", {
        restaurant_name: rules.querySelector("#rname").value, earn_percent: Number(rules.querySelector("#earn").value),
        min_bill_amount: Number(rules.querySelector("#minb").value), welcome_bonus: Number(rules.querySelector("#welcome").value),
        send_thank_you: rules.querySelector("#thanks").checked,
      });
      toast("Rules saved"); settingsPage();
    } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
  };
  $root.querySelectorAll("[data-copy]").forEach((b) => (b.onclick = async () => {
    try { await navigator.clipboard.writeText(b.dataset.copy); toast("Link copied"); }
    catch { prompt("Copy this link:", b.dataset.copy); }
  }));
  $root.querySelectorAll("[data-test]").forEach((b) => (b.onclick = async () => {
    b.disabled = true;
    try {
      const r = await api("POST", "/test-bill", { outlet_id: b.dataset.test });
      toast(`Test bill: ${r.name}, ${inr(r.amount)} → +${r.points_earned} points`);
      setTimeout(settingsPage, 1200);
    } catch (ex) { toast(ex.message); b.disabled = false; }
  }));
  const addo = $root.querySelector("#addo");
  addo.onsubmit = async (e) => {
    e.preventDefault();
    try { await api("POST", "/outlets", { name: addo.querySelector("#oname").value }); toast("Branch added"); settingsPage(); }
    catch (ex) { toast(ex.message); }
  };
}

// ---------- router ----------
async function route() {
  const [path, qs] = (location.hash.slice(1) || "/home").split("?");
  const params = new URLSearchParams(qs || "");
  if (path === "/login" || path === "/signup") {
    if (ME) return go("#/home");
    return authPage(path.slice(1));
  }
  try {
    if (!ME) ME = await api("GET", "/me");
    const m = path.match(/^\/customers\/(.+)$/);
    if (m) return await customerPage(decodeURIComponent(m[1]));
    if (path === "/customers") return await customersPage(params);
    if (path === "/bills") return await billsPage(params);
    if (path === "/settings") return await settingsPage();
    return await homePage();
  } catch (ex) {
    if (!ME) return; // redirected to login
    document.getElementById("main").innerHTML = `<div class="empty">${esc(ex.message)}<br><br><button class="btn ghost" onclick="location.reload()">Try again</button></div>`;
  }
}
window.addEventListener("hashchange", route);
route();
