/* Household Money — frontend */
(() => {
  const DEFAULT_IDLE_MIN = 30;

  const state = {
    token: "",
    user: null,
    year: new Date().getFullYear(),
    month: new Date().getMonth() + 1,
    names: [],
    charts: { category: null, income: null },
    calendar: null,
    metrics: null,
    household: null,
    snapshot: null,
    emergencyFund: null,
    selectedDate: null,
    idleTimer: null,
    idleMinutes: DEFAULT_IDLE_MIN,
    lastActivity: Date.now(),
    importRows: [],
    importCategories: [],
    importBankLabel: "Import",
    importDebts: [], // { key, name, apr, balance, min_payment }
    subs: null,
    cardPreview: null,
    cardBatch: [],
    cardRecurring: [],
    cardRecurringQ: "",
    cardRecurringKind: "active",
    spendCatFilter: "",
    spendMonth: null,
    homeSpendCat: "",
    homeSpendSort: "amount",
    homeSpendGroup: false,
    spendSort: "amount",
    spendGroup: false,
    debtSurplus: null,
  };

  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

  function syncAmountFieldForType(amountEl, type, hintEl) {
    if (!amountEl) return;
    const isBal = type === "balance";
    if (isBal) amountEl.removeAttribute("min");
    else amountEl.min = "0.01";
    if (hintEl) hintEl.hidden = !isBal;
  }

  /** Inline help icon HTML for dynamic sections */
  function helpBtn(text) {
    return `<button type="button" class="help-icon" data-help="${escapeAttr(text)}">?</button>`;
  }

  let helpTipEl = null;
  let helpOpenBtn = null;

  function ensureHelpTip() {
    if (helpTipEl) return helpTipEl;
    helpTipEl = document.createElement("div");
    helpTipEl.className = "help-tip";
    helpTipEl.setAttribute("role", "tooltip");
    document.body.appendChild(helpTipEl);
    return helpTipEl;
  }

  function hideHelp() {
    if (helpTipEl) helpTipEl.classList.remove("visible");
    if (helpOpenBtn) {
      helpOpenBtn.classList.remove("open");
      helpOpenBtn = null;
    }
  }

  function showHelp(btn) {
    const text = btn.getAttribute("data-help");
    if (!text) return;
    const tip = ensureHelpTip();
    tip.textContent = text;
    tip.classList.add("visible");
    btn.classList.add("open");
    helpOpenBtn = btn;

    // Position near the button (prefer below; flip if near bottom)
    const r = btn.getBoundingClientRect();
    const tipW = Math.min(280, window.innerWidth - 16);
    tip.style.width = tipW + "px";
    // force layout for height
    const th = tip.offsetHeight || 80;
    let left = r.left + r.width / 2 - tipW / 2;
    left = Math.max(8, Math.min(left, window.innerWidth - tipW - 8));
    let top = r.bottom + 8;
    if (top + th > window.innerHeight - 8) {
      top = Math.max(8, r.top - th - 8);
    }
    tip.style.left = left + "px";
    tip.style.top = top + "px";
  }

  function wireHelp() {
    document.addEventListener("click", (e) => {
      const btn = e.target.closest(".help-icon");
      if (btn && btn.dataset.help) {
        e.preventDefault();
        e.stopPropagation();
        if (helpOpenBtn === btn) {
          hideHelp();
        } else {
          hideHelp();
          showHelp(btn);
        }
        return;
      }
      hideHelp();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      const efModal = $("#emergency-fund-modal");
      if (efModal && !efModal.hidden) {
        closeEmergencyFundModal();
        return;
      }
      hideHelp();
      const dash = $("#view-dashboard");
      const spend = $("#view-spend");
      if (state.homeSpendCat && dash && dash.classList.contains("active")) {
        closeHomeSpendDrill();
        return;
      }
      if (state.spendCatFilter && spend && spend.classList.contains("active")) {
        closeSpendTabDrill();
      }
    });
    window.addEventListener("scroll", hideHelp, true);
    window.addEventListener("resize", hideHelp);
  }

  function money(n) {
    const v = Number(n) || 0;
    return v.toLocaleString(undefined, { style: "currency", currency: "USD" });
  }

  function monthName(y, m) {
    return new Date(y, m - 1, 1).toLocaleString(undefined, {
      month: "long",
      year: "numeric",
    });
  }

  function isoDate(d = new Date()) {
    const dt = d instanceof Date ? d : new Date(d);
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, "0");
    const day = String(dt.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

  function onWeekdayFrom(iso, weekday) {
    const from = iso ? new Date(`${iso}T12:00:00`) : new Date();
    const d = new Date(from.getFullYear(), from.getMonth(), from.getDate());
    const wd = ((Number(weekday) % 7) + 7) % 7;
    d.setDate(d.getDate() + ((wd - d.getDay() + 7) % 7));
    return isoDate(d);
  }

  function daysBetween(fromIso, toIso) {
    const a = new Date(`${fromIso}T12:00:00`);
    const b = new Date(`${toIso}T12:00:00`);
    return Math.round((b - a) / 86400000);
  }

  function isRecurringItem(it) {
    return !!(it && it.frequency && it.frequency !== "once" && it.item_type !== "balance");
  }

  function editScopeValue() {
    const picked = document.querySelector('input[name="edit-item-scope"]:checked');
    return (picked && picked.value) || "this";
  }

  async function confirmDeleteItem(item) {
    if (!isRecurringItem(item)) {
      return confirm("Delete this item?") ? "this" : null;
    }
    if (confirm("Delete ONLY this date?\nLater months stay on the calendar.")) return "this";
    if (confirm("Delete this date AND later months?\nThat stops the repeat.")) return "future";
    return null;
  }

  function csrfHeaders(extra = {}) {
    return { "X-Requested-With": "XMLHttpRequest", ...extra };
  }

  async function api(path, options = {}) {
    const headers = csrfHeaders(options.headers || {});
    if (options.json) {
      headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(options.json);
      delete options.json;
    }
    const res = await fetch(path, { ...options, headers, credentials: "include" });
    if (res.status === 401) {
      let detail = "Please sign in again";
      try {
        const j = await res.json();
        if (j.detail) detail = typeof j.detail === "string" ? j.detail : detail;
      } catch (_) {}
      logout(false);
      const err = $("#login-error");
      if (err && /idle/i.test(detail)) {
        err.textContent = detail;
        err.classList.add("show");
      }
      throw new Error(detail);
    }
    if (!res.ok) {
      let detail = "Request failed";
      try {
        const j = await res.json();
        detail = j.detail || detail;
      } catch (_) {}
      throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
    }
    // Successful authenticated traffic counts as activity
    if (state.token && path.startsWith("/api/") && path !== "/api/login") {
      touchActivity();
    }
    if (res.status === 204) return null;
    const ct = res.headers.get("content-type") || "";
    if (ct.includes("application/json")) return res.json();
    return res.text();
  }

  function showApp(show) {
    $("#login-view").classList.toggle("hidden", show);
    $("#app-shell").classList.toggle("visible", show);
  }

  function showPasswordGate(show) {
    const gate = $("#pw-gate");
    if (!gate) return;
    gate.hidden = !show;
    if (show) {
      const err = $("#pw-gate-error");
      if (err) {
        err.classList.remove("show");
        err.textContent = "";
      }
      const cur = $("#pw-current");
      if (cur) {
        cur.value = "";
        setTimeout(() => cur.focus(), 50);
      }
      if ($("#pw-new")) $("#pw-new").value = "";
      if ($("#pw-new2")) $("#pw-new2").value = "";
    }
  }

  function roleLabel(role) {
    return (
      {
        owner: "Owner",
        partner: "Partner",
        admin: "Partner",
        member: "Member",
        viewer: "Viewer",
      }[role] || role
    );
  }

  function isViewer() {
    return ((state.user && state.user.role) || "").toLowerCase() === "viewer";
  }

  function canManageBackupFile() {
    const role = ((state.user && state.user.role) || "").toLowerCase();
    return role === "owner" || role === "partner" || role === "admin";
  }

  const VIEWER_WRITE_VIEWS = new Set(["input", "paystub", "import"]);

  function applyViewerMode() {
    const viewer = isViewer();
    document.body.classList.toggle("role-viewer", viewer);
    document.body.classList.toggle("role-no-backup-file", !canManageBackupFile());
    if (viewer) {
      const active = $(".nav-btn.active");
      const view = active && active.dataset.view;
      if (view && VIEWER_WRITE_VIEWS.has(view)) {
        setView("dashboard");
      }
    }
  }

  function clearIdleTimer() {
    if (state.idleTimer) {
      clearTimeout(state.idleTimer);
      state.idleTimer = null;
    }
  }

  function idleMs() {
    const mins = Number(state.idleMinutes) || DEFAULT_IDLE_MIN;
    return Math.max(10, Math.min(120, mins)) * 60 * 1000;
  }

  function applyIdleMinutes(mins) {
    const n = Number(mins);
    state.idleMinutes = Number.isFinite(n) && n > 0 ? n : DEFAULT_IDLE_MIN;
    armIdleTimer();
  }

  function armIdleTimer() {
    clearIdleTimer();
    if (!state.token) return;
    state.idleTimer = setTimeout(() => {
      idleLogout();
    }, idleMs());
  }

  function touchActivity() {
    if (!state.token) return;
    state.lastActivity = Date.now();
    armIdleTimer();
  }

  function idleLogout() {
    const wasIn = !!state.token;
    logout(true);
    if (wasIn) {
      const err = $("#login-error");
      if (err) {
        err.textContent =
          `Signed out after ${state.idleMinutes || DEFAULT_IDLE_MIN} minutes with no tapping. Sign in again.`;
        err.classList.add("show");
      }
    }
  }

  function wireIdleTimeout() {
    const events = [
      "mousemove",
      "mousedown",
      "keydown",
      "scroll",
      "touchstart",
      "click",
      "wheel",
    ];
    // Throttle resets so mousemove isn't expensive
    let scheduled = false;
    const onActivity = () => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        touchActivity();
      });
    };
    events.forEach((ev) => {
      document.addEventListener(ev, onActivity, { passive: true, capture: true });
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && state.token) {
        // If tab was hidden past idle window, sign out on return
        if (Date.now() - state.lastActivity >= idleMs()) {
          idleLogout();
        } else {
          armIdleTimer();
        }
      }
    });
  }

  function logout(callApi = true) {
    clearIdleTimer();
    if (callApi && state.token) {
      api("/api/logout", { method: "POST" }).catch(() => {});
    }
    state.token = "";
    state.user = null;
    document.body.classList.remove("role-viewer");
    document.body.classList.remove("role-no-backup-file");
    showPasswordGate(false);
    showApp(false);
  }

  async function afterAuth(data) {
    state.token = "cookie";
    state.user = data;
    $("#user-badge").textContent = `${data.display_name || data.username} · ${roleLabel(data.role)}`;
    applyViewerMode();
    if (data.idle_minutes) applyIdleMinutes(data.idle_minutes);
    state.lastActivity = Date.now();
    armIdleTimer();
    if (data.must_change_password) {
      showApp(true);
      // Hide main shell content interaction via gate overlay
      const shell = $("#app-shell");
      if (shell) shell.classList.add("visible");
      $("#login-view").classList.add("hidden");
      showPasswordGate(true);
      return;
    }
    showPasswordGate(false);
    showApp(true);
    await refreshAll();
  }

  async function login(username, password) {
    const data = await api("/api/login", {
      method: "POST",
      json: { username, password },
    });
    await afterAuth(data);
  }

  async function submitPasswordChange(currentPassword, newPassword) {
    const result = await api("/api/me/password", {
      method: "POST",
      json: {
        current_password: currentPassword,
        new_password: newPassword,
      },
    });
    if (state.user) state.user.must_change_password = false;
    if (result && result.rescue_code) {
      showRescueReveal(result.rescue_code);
      return;
    }
    showPasswordGate(false);
    showApp(true);
    await refreshAll();
  }

  function showRescueReveal(code) {
    const box = $("#rescue-reveal");
    const val = $("#rescue-code-value");
    const form = $("#pw-gate-form");
    if (val) val.textContent = code;
    if (form) form.hidden = true;
    if (box) box.hidden = false;
    showPasswordGate(true);
  }

  function setView(name) {
    $$(".nav-btn").forEach((b) => b.classList.toggle("active", b.dataset.view === name));
    $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${name}`));
    if (name === "dashboard") refreshDashboard();
    if (name === "input") refreshInput();
    if (name === "recurring") refreshRecurring();
    if (name === "forecast") refreshForecast();
    if (name === "paystub") refreshPaystub();
    if (name === "import") refreshImportHint();
    if (name === "subs") refreshSubs();
    if (name === "goals") refreshGoals();
    if (name === "cards") refreshCards();
    if (name === "spend") refreshSpend();
    if (name === "loans") refreshLoans();
    if (name === "food") refreshFood();
    if (name === "debts") refreshDebts();
    if (name === "invest") refreshInvestments();
    if (name === "settings") refreshSettings();
  }

  async function refreshImportHint() {
    const el = $("#import-version-hint");
    if (!el) return;
    try {
      const v = await api("/api/version");
      if (v.chase_pdf_import) {
        el.innerHTML = `App version <strong class="text-primary">${escapeHtml(v.version)}</strong> · Chase PDF import is available. Pick your PDF, bank Chase or Auto, then Preview.`;
      } else {
        el.innerHTML =
          `<span class="text-danger">This install is missing Chase PDF support. Close the app, run <strong>update.bat</strong>, then start.bat again. Hard-refresh the browser (Ctrl+F5).</span>`;
      }
    } catch (_) {
      el.textContent = "";
    }
  }

  // ── Dashboard ───────────────────────────────────────────────

  async function refreshDashboard() {
    $("#month-label").textContent = monthName(state.year, state.month);
    const q = `year=${state.year}&month=${state.month}`;
    const [cal, metrics, upcoming, hh, snap, onboarding, subs] = await Promise.all([
      api(`/api/calendar?${q}`),
      api(`/api/metrics?${q}`),
      api("/api/upcoming"),
      api("/api/household"),
      api("/api/snapshot"),
      api("/api/onboarding").catch(() => null),
      api("/api/subscriptions").catch(() => null),
    ]);
    state.calendar = cal;
    state.metrics = metrics;
    state.household = hh;
    state.snapshot = snap;
    state.emergencyFund = (metrics && metrics.emergency_fund) || null;
    if (hh && hh.idle_minutes) applyIdleMinutes(hh.idle_minutes);
    setHouseholdNameDisplay(hh.name);
    const sub = $("#dash-sub");
    if (sub) {
      const who = (snap.members || []).map((m) => m.display_name).join(" · ");
      sub.textContent = who
        ? `Shared by ${who} · local only`
        : "Cash · plan · goals · debt · investments — all local";
    }
    renderOnboarding(onboarding, hh);
    renderEmptyCoach(onboarding, cal, metrics);
    renderSnapshot(snap, metrics, cal);
    renderMustPay(cal);
    renderFocusStrip(cal, upcoming.items || [], snap, subs);
    renderStats(metrics, cal);
    renderThresholdBanner(cal);
    await renderHomeNotes();
    renderCalendar(cal);
    renderCharts(metrics);
    renderUpcoming(upcoming.items || []);
    if (state.selectedDate) {
      // Keep day panel in sync after paid/edit/delete (no toggle)
      openDayExpand(state.selectedDate, false);
    }
  }

  function renderOnboarding(ob, hh) {
    const panel = $("#onboarding-panel");
    if (!panel) return;
    if (isViewer()) {
      panel.style.display = "none";
      panel.innerHTML = "";
      return;
    }
    if (!ob || ob.onboarding_done || (hh && hh.onboarding_done)) {
      panel.style.display = "none";
      panel.innerHTML = "";
      return;
    }
    // Show until complete OR user dismisses
    const steps = ob.steps || [];
    const done = ob.done_count || 0;
    const total = ob.total || steps.length || 1;
    const pct = Math.round((done / total) * 100);
    panel.style.display = "block";
    panel.innerHTML = `
      <div class="onboarding-inner">
        <div class="onboarding-head">
          <div>
            <div class="section-label" style="margin:0">Getting started</div>
            <h2 style="margin:0.25rem 0 0;font-size:1.1rem">Set up your household budget</h2>
            <p class="text-muted" style="margin:0.35rem 0 0;font-size:0.85rem">
              ${done} of ${total} steps done · local only on this computer
            </p>
          </div>
          <div class="onboarding-actions">
            <button type="button" class="btn btn-ghost btn-sm" id="onboarding-dismiss">Hide checklist</button>
          </div>
        </div>
        <div class="onboarding-progress"><div class="onboarding-progress-bar" style="width:${pct}%"></div></div>
        <ul class="onboarding-steps">
          ${steps
            .map(
              (s) => `<li class="${s.done ? "done" : ""}">
                <span class="ob-check">${s.done ? "✓" : "○"}</span>
                <div>
                  <strong>${escapeHtml(s.label)}</strong>
                  <div class="text-muted" style="font-size:0.8rem">${escapeHtml(s.hint || "")}</div>
                </div>
              </li>`
            )
            .join("")}
        </ul>
        ${
          ob.complete
            ? `<button type="button" class="btn btn-primary btn-sm" id="onboarding-finish">All done — hide this</button>`
            : `<div class="onboarding-quick">
                <button type="button" class="btn btn-outline btn-sm" data-go-view="input">Add bill or pay</button>
                <button type="button" class="btn btn-outline btn-sm" data-go-view="import">Import statement</button>
                <button type="button" class="btn btn-outline btn-sm" data-go-view="settings">Household settings</button>
              </div>`
        }
      </div>`;

    const dismiss = () => dismissOnboarding();
    const dBtn = $("#onboarding-dismiss");
    const fBtn = $("#onboarding-finish");
    if (dBtn) dBtn.addEventListener("click", dismiss);
    if (fBtn) fBtn.addEventListener("click", dismiss);
    panel.querySelectorAll("[data-go-view]").forEach((btn) => {
      btn.addEventListener("click", () => setView(btn.dataset.goView));
    });
  }

  async function dismissOnboarding() {
    try {
      await api("/api/household", {
        method: "PATCH",
        json: { onboarding_done: true },
      });
      if (state.household) state.household.onboarding_done = true;
      const panel = $("#onboarding-panel");
      if (panel) {
        panel.style.display = "none";
        panel.innerHTML = "";
      }
    } catch (ex) {
      alert(ex.message || "Could not save");
    }
  }

  function renderEmptyCoach(ob, cal, metrics) {
    const el = $("#empty-coach");
    if (!el) return;
    const itemCount = ob ? ob.item_count : 0;
    const hasMonthItems = (cal?.days || []).some((d) => (d.items || []).length);
    if (isViewer()) {
      el.style.display = "none";
      el.innerHTML = "";
      return;
    }
    // Show coaching when brand new or this month is empty
    if (itemCount > 0 && hasMonthItems) {
      el.style.display = "none";
      el.innerHTML = "";
      return;
    }
    const brandNew = itemCount === 0;
    el.style.display = "grid";
    el.innerHTML = `
      <div class="coach-card">
        <h3>${brandNew ? "Welcome — start simple" : "This month looks empty"}</h3>
        <p>${
          brandNew
            ? "No bank login needed. Add a few bills and a paycheck, or import a statement. Everything stays on this PC."
            : "Add a bill or paycheck, or import a bank statement. Rent and regular pay show up in later months by themselves."
        }</p>
        <div class="coach-actions">
          <button type="button" class="btn btn-primary btn-sm" data-go-view="input">Add money in/out</button>
          <button type="button" class="btn btn-outline btn-sm" data-go-view="import">Import statement</button>
        </div>
      </div>
      <div class="coach-card coach-tips">
        <h3>Quick tips</h3>
        <ul>
          <li><strong>Green act</strong> = money you know about (pay, actuals, paid bills).</li>
          <li><strong>Orange est</strong> includes unpaid bills and estimates (the rest of the plan).</li>
          <li>Log a <strong>bank balance</strong> on any day to reset totals to real life.</li>
          <li>Set a <strong>safety amount</strong> under Household so low days stand out.</li>
        </ul>
      </div>`;
    el.querySelectorAll("[data-go-view]").forEach((btn) => {
      btn.addEventListener("click", () => setView(btn.dataset.goView));
    });
  }

  async function renderHomeNotes() {
    const el = $("#home-notes");
    if (!el) return;
    let runtime = null;
    try {
      runtime = await api("/api/runtime");
    } catch (_) {
      el.innerHTML = "";
      return;
    }
    if (runtime.idle_minutes) applyIdleMinutes(runtime.idle_minutes);
    const notes = [];
    if (runtime.in_docker) {
      notes.push(
        `<div class="note-card">Leave <strong>Docker Desktop</strong> running while you use this. Closing it closes the app.</div>`
      );
    }
    if (runtime.backup_nag) {
      notes.push(
        `<div class="note-card note-warn">No backup this month yet. Open <button type="button" class="btn btn-ghost btn-sm" data-go-view="settings">Household</button> and tap <strong>Save a copy on this computer</strong>.</div>`
      );
    }
    if (!runtime.has_recovery_key) {
      notes.push(
        `<div class="note-card note-warn">Make a <strong>rescue code</strong> under Household so a forgotten password does not erase your budget.</div>`
      );
    }
    el.innerHTML = notes.join("");
    el.querySelectorAll("[data-go-view]").forEach((btn) => {
      btn.addEventListener("click", () => setView(btn.dataset.goView));
    });
  }

  function buildPrintReport() {
    const cal = state.calendar;
    const m = state.metrics;
    const hh = state.household;
    if (!cal || !m || !hh) {
      alert("Load the Home month first, then try Print month again.");
      return false;
    }

    const title = monthName(cal.year, cal.month);
    const hhName = hh.name || "Household";
    const printed = new Date().toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
    const thr = Number(cal.safety_threshold || 0);
    const endAct = cal.ending_balance_actual ?? cal.ending_balance;
    const endEst = cal.ending_balance_est ?? cal.ending_balance;

    // Collect items from calendar days
    const rows = [];
    (cal.days || []).forEach((day) => {
      (day.items || []).forEach((it) => {
        rows.push({
          date: day.date,
          name: it.name,
          type: it.item_type,
          amount: it.amount,
          is_income: it.is_income || it.item_type === "paycheck",
          balance: it.item_type === "balance",
        });
      });
    });

    const lowDays = (cal.days || []).filter((d) => d.warn_est || d.warn_actual);
    const lowList = lowDays
      .map((d) => {
        const tags = [];
        if (d.warn_actual) tags.push("act");
        if (d.warn_est) tags.push("est");
        return `${d.date} (${tags.join("+")})`;
      })
      .join(", ");

    const itemRows =
      rows.length === 0
        ? `<tr><td colspan="4">No items recorded this month.</td></tr>`
        : rows
            .map((r) => {
              let amt;
              let cls = "";
              if (r.balance) {
                amt = `= ${money(r.amount)}`;
              } else if (r.is_income) {
                amt = `+${money(r.amount)}`;
                cls = "in";
              } else {
                amt = `−${money(r.amount)}`;
                cls = "out";
              }
              return `<tr>
                <td>${escapeHtml(r.date)}</td>
                <td>${escapeHtml(r.name)}</td>
                <td>${escapeHtml(r.type)}</td>
                <td class="num ${cls}">${amt}</td>
              </tr>`;
            })
            .join("");

    const warnBlock =
      thr > 0
        ? `<div class="print-warn">
            <strong>Safety amount:</strong> ${money(thr)}
            ${
              lowDays.length
                ? `<div class="print-low-days"><strong>Days at or below:</strong> ${escapeHtml(lowList)}</div>`
                : `<div class="print-low-days">No days this month fall at or below this amount.</div>`
            }
          </div>`
        : `<div class="print-warn">No safety amount set (optional under Household settings).</div>`;

    const el = $("#print-report");
    if (!el) return false;
    el.innerHTML = `
      <h1>Month overview</h1>
      <div class="print-meta">
        <strong>${escapeHtml(hhName)}</strong> · ${escapeHtml(title)}<br/>
        Printed ${escapeHtml(printed)} · Household Money (local only — not a bank statement)
      </div>

      <h2>Summary</h2>
      <div class="print-summary">
        <div class="print-card"><div class="lbl">Income</div><div class="val">${money(m.month_income)}</div></div>
        <div class="print-card"><div class="lbl">Expenses</div><div class="val">${money(m.month_expenses)}</div></div>
        <div class="print-card"><div class="lbl">Net</div><div class="val">${money(m.net)}</div></div>
        <div class="print-card"><div class="lbl">Confirmed, month end</div><div class="val">${money(endAct)}</div></div>
        <div class="print-card"><div class="lbl">Month-end estimate</div><div class="val">${money(endEst)}</div></div>
        <div class="print-card"><div class="lbl">Starting cash</div><div class="val">${money(cal.starting_balance)}</div></div>
      </div>

      <h2>Safety check</h2>
      ${warnBlock}

      <h2>Items this month</h2>
      <table>
        <thead>
          <tr>
            <th>Date</th>
            <th>Name</th>
            <th>Type</th>
            <th class="num">Amount</th>
          </tr>
        </thead>
        <tbody>${itemRows}</tbody>
      </table>

      <div class="print-footer">
        Generated by Household Money for household planning. Figures may include estimates.
        Keep this paper private — it can show income and bill details.
      </div>
    `;
    el.setAttribute("aria-hidden", "false");
    return true;
  }

  function printMonthOverview() {
    if (!buildPrintReport()) return;
    // Allow layout to settle, then print
    setTimeout(() => {
      window.print();
      const el = $("#print-report");
      if (el) el.setAttribute("aria-hidden", "true");
    }, 100);
  }

  function renderThresholdBanner(cal) {
    const el = $("#threshold-banner");
    if (!el) return;
    const thr = Number(cal.safety_threshold || 0);
    const estDays = Number(cal.warn_days_est || 0);
    const actDays = Number(cal.warn_days_actual || 0);
    if (thr <= 0) {
      el.style.display = "none";
      el.textContent = "";
      return;
    }
    if (estDays <= 0 && actDays <= 0) {
      el.style.display = "none";
      el.className = "alert alert-success";
      el.style.display = "block";
      el.textContent = `Safety check: no days this month fall at or below ${money(thr)}.`;
      return;
    }
    el.className = "alert alert-warning";
    el.style.display = "block";
    const parts = [];
    if (estDays > 0) {
      parts.push(
        `${estDays} day${estDays === 1 ? "" : "s"} where planned (est) balance is at or below ${money(thr)}`
      );
    }
    if (actDays > 0) {
      parts.push(
        `${actDays} day${actDays === 1 ? "" : "s"} where confirmed (act) balance is at or below ${money(thr)}`
      );
    }
    el.textContent = `Safety warning: ${parts.join(" · ")}. Change the amount under Household.`;
  }

  function setHouseholdNameDisplay(name) {
    const n = (name || "My Household").trim() || "My Household";
    const title = $("#household-title");
    const heading = $("#dash-heading");
    const input = $("#dash-name-input");
    if (title) title.textContent = n;
    if (heading) heading.textContent = n;
    if (input && input.hidden) input.value = n;
    const settingsName = $("#hh-name");
    if (settingsName && document.activeElement !== settingsName) {
      settingsName.value = n;
    }
  }

  function setDashNameEditing(on) {
    const heading = $("#dash-heading");
    const input = $("#dash-name-input");
    const edit = $("#dash-name-edit");
    const save = $("#dash-name-save");
    const cancel = $("#dash-name-cancel");
    if (!heading || !input) return;
    if (on) {
      input.value = heading.textContent.trim();
      heading.hidden = true;
      input.hidden = false;
      if (edit) edit.hidden = true;
      if (save) save.hidden = false;
      if (cancel) cancel.hidden = false;
      input.focus();
      input.select();
    } else {
      heading.hidden = false;
      input.hidden = true;
      if (edit) edit.hidden = false;
      if (save) save.hidden = true;
      if (cancel) cancel.hidden = true;
    }
  }

  async function saveDashHouseholdName() {
    const input = $("#dash-name-input");
    const msg = $("#dash-name-msg");
    const name = (input?.value || "").trim();
    if (!name) {
      if (msg) msg.textContent = "Enter a name.";
      return;
    }
    try {
      const hh = await api("/api/household", {
        method: "PATCH",
        json: { name },
      });
      setHouseholdNameDisplay(hh.name);
      setDashNameEditing(false);
      if (msg) msg.textContent = "Name saved.";
      setTimeout(() => {
        if (msg && msg.textContent === "Name saved.") msg.textContent = "";
      }, 2000);
    } catch (ex) {
      if (msg) msg.textContent = ex.message || "Could not save name.";
    }
  }

  function renderSnapshot(s, m, cal) {
    const el = $("#snapshot-hero");
    if (!el) return;
    const cashAtEnd = m && m.end_of_month_cash != null
      ? Number(m.end_of_month_cash)
      : cal
        ? Number(
            cal.ending_balance_est ?? cal.ending_balance ?? s.cash ?? 0
          )
        : Number(s.cash || 0);
    const nw =
      cashAtEnd + Number(s.investments_total || 0) - Number(s.debts_total || 0);
    const nwCls = nw >= 0 ? "positive" : "negative";
    const spent = m ? Number(m.month_expenses || 0) : 0;
    const got = m ? Number(m.month_income || 0) : 0;
    const monthNet = got - spent;
    const monthNetCls = monthNet >= 0 ? "positive" : "negative";
    const members = (s.members || [])
      .map((mm) => `<span>${escapeHtml(mm.display_name)}</span>`)
      .join("");
    el.innerHTML = `
      <div class="snap-net ${nw >= 0 ? "is-ahead" : ""}">
        <div class="stat-label">Simple net worth ${helpBtn("Follows the month on the calendar: planned cash at month end (pay and bills on the calendar) plus investments minus debts. Flip months to see it change. Goals saved are tracked separately.")}</div>
        <div class="stat-value ${nwCls}">${money(nw)}</div>
        <div class="stat-hint">This month’s planned cash + investments − debts</div>
        <div class="snap-members">${members || "<span>Household</span>"}</div>
      </div>
      <div class="stat">
        <div class="stat-label">This month ${helpBtn("Spent / income for the month on the calendar. The number underneath is income minus spent. Bank-balance snapshots are not counted as spending.")}</div>
        <div class="stat-hint">Spent / income</div>
        <div class="stat-value snap-flow"><span class="negative">${money(spent)}</span><span class="snap-flow-sep"> / </span><span class="positive">${money(got)}</span></div>
        <div class="snap-tally ${monthNetCls}">${money(monthNet)}</div>
      </div>
      <div class="stat">
        <div class="stat-label">Cash ${helpBtn("Latest bank balance you entered, or starting cash from Household settings if you have not logged a bank balance yet.")}</div>
        <div class="stat-value ${Number(s.cash) >= 0 ? "positive" : "negative"}">${money(s.cash)}</div>
        <div class="stat-hint">Bank balance or starting cash</div>
      </div>
      <div class="stat" id="eom-cash-tile">
        <div class="stat-label">End of month ${helpBtn("Planned checking cash at month end, including unpaid bills and estimates. This matches the calendar plan and is not reduced by the emergency-fund reserve.")}</div>
        <div class="stat-value ${cashAtEnd >= 0 ? "positive" : "negative"}">${money(cashAtEnd)}</div>
        <div class="stat-hint">Checking cash after this month’s plan</div>
        ${afterEmergencyFundLine(m, cashAtEnd)}
      </div>
      ${emergencyFundTile(m)}
      <div class="stat">
        <div class="stat-label">Investments ${helpBtn("Sum of the simple investment buckets you added (401k, IRA, etc.). Update values when you check those accounts.")}</div>
        <div class="stat-value positive">${money(s.investments_total)}</div>
        <div class="stat-hint">${s.investment_count} account${s.investment_count === 1 ? "" : "s"} · +${money(s.monthly_invest_contrib)}/mo</div>
      </div>
      <div class="stat">
        <div class="stat-label">Debts ${helpBtn("Total balances from the Debt plan list. Paying these down improves net worth.")}</div>
        <div class="stat-value negative">${money(s.debts_total)}</div>
        <div class="stat-hint">${s.debt_count} listed</div>
      </div>
      <div class="stat snap-link" data-go-goals role="link" title="Open Goals">
        <div class="stat-label">Goals saved ${helpBtn("Money you marked as saved toward goals (vacation, house…). Tracked on the Goals page — not automatically pulled from the bank. Tap this tile to open Goals.")}</div>
        <div class="stat-value" style="color:var(--brand-light)">${money(s.goals_saved)}</div>
        <div class="stat-hint">of ${money(s.goals_target)} target · ${s.goal_count} goal${s.goal_count === 1 ? "" : "s"} · tap to open</div>
      </div>`;
    el.querySelector("[data-go-goals]")?.addEventListener("click", (e) => {
      if (e.target.closest(".help-icon")) return;
      setView("goals");
    });
    el.querySelector("[data-open-ef]")?.addEventListener("click", (e) => {
      if (e.target.closest(".help-icon")) return;
      openEmergencyFundModal();
    });
    el.querySelector("[data-open-ef]")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openEmergencyFundModal();
      }
    });
  }

  function afterEmergencyFundLine(m, cashAtEnd) {
    const ef = (m && m.emergency_fund) || state.emergencyFund;
    if (!ef || !ef.deduct_from_eom || !(Number(ef.monthly_contribution) > 0)) {
      return "";
    }
    const after =
      m && m.cash_after_emergency_fund != null
        ? Number(m.cash_after_emergency_fund)
        : Number(cashAtEnd) - Number(ef.monthly_contribution || 0);
    const cls = after >= 0 ? "positive" : "negative";
    return `<div class="snap-after-ef ${cls}">After emergency fund: ${money(after)}</div>`;
  }

  function emergencyFundTile(m) {
    const ef = (m && m.emergency_fund) || state.emergencyFund || {
      balance: 0,
      target: 0,
      monthly_contribution: 0,
      deduct_from_eom: true,
      pct_funded: 0,
    };
    const balance = Number(ef.balance || 0);
    const target = Number(ef.target || 0);
    const monthly = Number(ef.monthly_contribution || 0);
    const pct = target > 0 ? Math.max(0, Number(ef.pct_funded || 0)) : 0;
    const barPct = Math.min(100, pct);
    const progress =
      target > 0
        ? `<div class="ef-progress" aria-hidden="true"><span style="width:${barPct}%"></span></div>
           <div class="stat-hint">${pct.toFixed(pct % 1 ? 1 : 0)}% of ${money(target)}</div>`
        : `<div class="stat-hint">No goal set yet</div>`;
    const reserve =
      monthly > 0 ? `${money(monthly)}/mo reserved` : "Set a reserve target";
    const canEdit = !isViewer();
    const editHint = canEdit
      ? `<span class="ef-edit write-only">Edit</span>`
      : "";
    return `
      <div class="stat snap-ef ${canEdit ? "snap-link" : ""}" ${
        canEdit
          ? 'data-open-ef role="button" tabindex="0" title="Edit emergency fund"'
          : ""
      }>
        <div class="stat-label">Emergency Fund ${helpBtn("Cash set aside for surprises. This tile does not change Spend by category. Monthly reserve can be subtracted from End of month cash so you see what is left to spend.")}</div>
        <div class="ef-tile-top">
          <div class="stat-value positive">${money(balance)}</div>
          ${editHint}
        </div>
        ${progress}
        <div class="stat-hint">${reserve}</div>
      </div>`;
  }

  function openEmergencyFundModal() {
    if (isViewer()) return;
    const modal = $("#emergency-fund-modal");
    if (!modal) return;
    const ef = state.emergencyFund || {
      balance: 0,
      target: 0,
      monthly_contribution: 0,
      deduct_from_eom: true,
    };
    $("#ef-balance").value = Number(ef.balance || 0).toFixed(2);
    $("#ef-target").value = Number(ef.target || 0).toFixed(2);
    $("#ef-monthly").value = Number(ef.monthly_contribution || 0).toFixed(2);
    $("#ef-deduct").checked = ef.deduct_from_eom !== false;
    $("#ef-contribute-amount").value = "";
    const msg = $("#ef-msg");
    if (msg) msg.textContent = "";
    modal.hidden = false;
    $("#ef-balance")?.focus();
  }

  function closeEmergencyFundModal() {
    const modal = $("#emergency-fund-modal");
    if (modal) modal.hidden = true;
  }

  function isMustPayItem(it) {
    if (!it || it.is_income || it.item_type === "paycheck" || it.item_type === "balance") {
      return false;
    }
    const cat = (it.category || "").toLowerCase();
    const name = (it.name || "").toLowerCase();
    if (name.startsWith("card min:")) return false;
    const cats = ["housing", "electric", "water", "gas", "internet", "phone", "insurance"];
    if (cats.some((c) => cat.includes(c))) return true;
    const names = [
      "mortgage",
      "rent",
      "electric",
      "water",
      "hoa",
      "verizon",
      "pennymac",
      "dte",
      "consumers energy",
    ];
    if (names.some((n) => name.includes(n))) return true;
    if (name === "gas" || name.startsWith("gas ")) return true;
    return false;
  }

  function renderMustPay(cal) {
    const el = $("#must-pay");
    if (!el) return;
    const rows = [];
    (cal.days || []).forEach((day) => {
      (day.items || []).forEach((it) => {
        if (isMustPayItem(it)) {
          rows.push({ ...it, due_date: day.date });
        }
      });
    });
    rows.sort((a, b) => {
      if (!!a.is_paid !== !!b.is_paid) return a.is_paid ? 1 : -1;
      return String(a.due_date).localeCompare(String(b.due_date));
    });
    if (!rows.length) {
      el.innerHTML = "";
      el.style.display = "none";
      return;
    }
    el.style.display = "";
    const unpaid = rows.filter((r) => !r.is_paid);
    const need = unpaid.reduce((s, r) => s + Number(r.amount || 0), 0);
    el.innerHTML = `
      <div class="must-pay-head">
        <h2>Must pay this month
          <button type="button" class="help-icon" data-help="Rent or mortgage, electric, water, gas, phone, insurance. Same bills as Recurring — listed here so the lights-on items are easy to see. Tap a row to open that day.">?</button>
        </h2>
        <div class="must-pay-need">${unpaid.length ? `${money(need)} still due` : "These are marked paid"}</div>
      </div>
      <div class="table-wrap must-pay-table">
        <table class="data">
          <thead><tr><th>Due</th><th>Bill</th><th class="num">Amount</th><th></th></tr></thead>
          <tbody>
            ${rows
              .map((r) => {
                const paid = r.is_paid
                  ? `<span class="chip chip-success">Paid</span>`
                  : `<span class="text-muted">Due</span>`;
                return `<tr class="${r.is_paid ? "row-paid" : ""}" data-must-day="${r.due_date}" role="button">
                  <td>${r.due_date.slice(5)}</td>
                  <td>${escapeHtml(r.name)}${autoPayChip(r)}</td>
                  <td class="num">${money(r.amount)}</td>
                  <td>${paid}</td>
                </tr>`;
              })
              .join("")}
          </tbody>
        </table>
      </div>`;
    el.querySelectorAll("[data-must-day]").forEach((tr) => {
      tr.addEventListener("click", () => openDayExpand(tr.dataset.mustDay, true));
    });
  }

  function renderFocusStrip(cal, upcoming, snap, subs) {
    if (subs) state.subs = subs;
    subs = subs || state.subs;
    const el = $("#focus-strip");
    if (!el) return;
    const today = isoDate();
    const dueSoon = (upcoming || [])
      .filter((it) => {
        const d = daysBetween(today, it.due_date);
        return d >= 0 && d <= 7 && it.item_type === "bill" && !it.is_paid;
      })
      .slice(0, 5);
    const paydays = (upcoming || [])
      .filter((it) => {
        const d = daysBetween(today, it.due_date);
        return d >= 0 && d <= 14 && it.item_type === "paycheck";
      })
      .slice(0, 4);
    const lowDays = (cal.days || [])
      .filter((d) => d.warn_actual || d.warn_est)
      .slice(0, 5);
    const asOf = snap && snap.cash_as_of;
    const staleDays = asOf ? daysBetween(asOf, today) : null;
    const stale = !asOf || staleDays >= 7;
    const skipped = localStorage.getItem("focus_bank_skip") === today;
    const viewer = isViewer();

    const dueHtml = dueSoon.length
      ? dueSoon
          .map((it) => {
            const d = daysBetween(today, it.due_date);
            const when = d === 0 ? "Today" : d === 1 ? "Tomorrow" : it.due_date.slice(5);
            const btn = viewer
              ? ""
              : `<button type="button" class="btn btn-primary btn-sm" data-focus-paid="${it.id}">Paid</button>`;
            return `<div class="focus-row">
              <div class="focus-main">
                <div class="focus-name">${escapeHtml(it.name)}</div>
                <div class="focus-meta">${when} · ${money(it.amount)}</div>
              </div>
              ${btn}
            </div>`;
          })
          .join("")
      : `<p class="focus-empty">No unpaid bills in the next 7 days.</p>`;

    const payHtml = paydays.length
      ? paydays
          .map((it) => {
            const d = daysBetween(today, it.due_date);
            const when = d === 0 ? "Today" : d === 1 ? "Tomorrow" : it.due_date.slice(5);
            const btn =
              viewer || it.is_paid
                ? it.is_paid
                  ? `<span class="chip chip-success">in</span>`
                  : ""
                : `<button type="button" class="btn btn-outline btn-sm" data-focus-paid="${it.id}">It hit</button>`;
            return `<div class="focus-row">
              <div class="focus-main">
                <div class="focus-name">${escapeHtml(it.name)}</div>
                <div class="focus-meta">${when} · ${money(it.amount)}</div>
              </div>
              ${btn}
            </div>`;
          })
          .join("")
      : `<p class="focus-empty">No paydays in the next 2 weeks.</p>`;

    let bankBody;
    if (asOf) {
      bankBody = `<p class="focus-empty" style="margin-bottom:0.35rem">Last logged ${asOf}${
        staleDays != null ? ` · ${staleDays} day${staleDays === 1 ? "" : "s"} ago` : ""
      } · ${money(snap.cash)}</p>`;
    } else {
      bankBody = `<p class="focus-empty" style="margin-bottom:0.35rem">No bank balance logged yet. Starting cash is ${money(
        snap.cash || 0
      )}.</p>`;
    }
    if (stale && !viewer && !skipped) {
      bankBody += `
        <p class="focus-empty">What does checking show today?</p>
        <form class="focus-bank-form" id="focus-bank-form">
          <input id="focus-bank-amount" class="input-money" type="number" step="0.01" required placeholder="0.00" />
          <button class="btn btn-primary btn-sm" type="submit">Save</button>
          <button class="btn btn-ghost btn-sm" type="button" id="focus-bank-skip">Not now</button>
        </form>`;
    }

    const lowHtml = lowDays.length
      ? lowDays
          .map((d) => {
            const kind = d.warn_actual ? "act" : "est";
            const amt = d.warn_actual ? d.running_balance_actual : d.running_balance_est;
            return `<div class="focus-row">
              <div class="focus-main">
                <div class="focus-name">${d.date}</div>
                <div class="focus-meta">Low ${kind} · ${money(amt)}</div>
              </div>
              <button type="button" class="btn btn-ghost btn-sm" data-focus-day="${d.date}">Open</button>
            </div>`;
          })
          .join("")
      : `<p class="focus-empty">${
          cal.safety_threshold > 0 ? "No low-cash days this month." : "Set a safety amount under Household to flag tight days."
        }</p>`;

    const subCount = subs && subs.count ? subs.count : 0;
    const subHtml = subCount
      ? `<p class="focus-empty" style="margin:0 0 0.35rem"><strong class="text-primary">${money(subs.monthly_total)}</strong>/mo</p>
         <p class="focus-empty" style="margin:0 0 0.55rem">${money(subs.yearly_total)} a year · ${subCount} service${subCount === 1 ? "" : "s"}</p>
         <button type="button" class="btn btn-outline btn-sm" data-go-subs>Open list</button>`
      : `<p class="focus-empty">Add Apple, Netflix, gym… so they stop hiding on the card.</p>
         <button type="button" class="btn btn-outline btn-sm" data-go-subs>Add subscriptions</button>`;

    el.innerHTML = `
      <div class="focus-card">
        <h3>Due this week</h3>
        ${dueHtml}
      </div>
      <div class="focus-card">
        <h3>Paydays</h3>
        ${payHtml}
      </div>
      <div class="focus-card">
        <h3>Bank balance</h3>
        ${bankBody}
        ${lowDays.length ? `<div style="margin-top:0.65rem">${lowHtml}</div>` : `<div style="margin-top:0.35rem">${lowHtml}</div>`}
      </div>
      <div class="focus-card">
        <h3>Subscriptions</h3>
        ${subHtml}
      </div>`;

    el.querySelectorAll("[data-focus-paid]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await api(`/api/items/${btn.dataset.focusPaid}/toggle-paid`, { method: "POST" });
          await refreshDashboard();
        } catch (ex) {
          alert(ex.message || "Could not update");
        }
      });
    });
    el.querySelectorAll("[data-focus-day]").forEach((btn) => {
      btn.addEventListener("click", () => openDayExpand(btn.dataset.focusDay, true));
    });
    el.querySelectorAll("[data-go-subs]").forEach((btn) => {
      btn.addEventListener("click", () => setView("subs"));
    });
    const skip = $("#focus-bank-skip");
    if (skip) {
      skip.addEventListener("click", () => {
        localStorage.setItem("focus_bank_skip", today);
        renderFocusStrip(cal, upcoming, snap);
      });
    }
    const form = $("#focus-bank-form");
    if (form) {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const amt = parseFloat($("#focus-bank-amount").value);
        if (!Number.isFinite(amt)) return;
        try {
          await api("/api/items", {
            method: "POST",
            json: {
              name: "Bank balance",
              item_type: "balance",
              amount: amt,
              due_date: today,
              frequency: "once",
              retain_name: true,
            },
          });
          localStorage.removeItem("focus_bank_skip");
          await refreshDashboard();
        } catch (ex) {
          alert(ex.message || "Could not save bank balance");
        }
      });
    }
  }

  function renderStats(m, cal) {
    const endAct = cal.ending_balance_actual ?? cal.ending_balance;
    const endEst = cal.ending_balance_est ?? cal.ending_balance;
    const cards = [
      {
        label: "Starting balance",
        help: "Opening cash from Household settings. Bank balance entries on the calendar override from that day forward.",
        value: cal.starting_balance,
        hint: "Settings · before bank balance entries",
      },
      {
        label: "Income",
        help: "Paychecks and other income items dated this month.",
        value: m.month_income,
        cls: "positive",
        hint: "This month",
      },
      {
        label: "Confirmed, month end",
        help: "Cash at month end using pay, bills marked Paid, and imported bank lines. Unpaid bills are not subtracted here. A bank-balance entry on a day restarts the count from that amount.",
        value: endAct,
        cls: endAct >= 0 ? "positive" : "negative",
        hint: "Pay + Paid only",
      },
      {
        label: "If everything is paid",
        help: "Same month with remaining bills and estimates included, so you can see the rest of the plan before tapping Paid.",
        value: endEst,
        cls: endEst >= 0 ? "positive" : "negative",
        hint: "Includes unpaid bills",
      },
    ];
    $("#stat-cards").innerHTML = cards
      .map(
        (c) => `
      <div class="stat">
        <div class="stat-label">${c.label} ${c.help ? helpBtn(c.help) : ""}</div>
        <div class="stat-value ${c.cls || ""}">${money(c.value)}</div>
        <div class="stat-hint">${c.hint || ""}</div>
      </div>`
      )
      .join("");
  }

  function fmtShort(n) {
    const v = Number(n) || 0;
    const abs = Math.abs(v);
    if (abs >= 1000) return (v < 0 ? "-" : "") + "$" + (abs / 1000).toFixed(abs >= 10000 ? 0 : 1) + "k";
    return money(v).replace(/\.00$/, "");
  }

  function renderCalendar(cal) {
    state.calendar = cal;
    const first = new Date(cal.year, cal.month - 1, 1);
    const startPad = first.getDay(); // 0 Sun
    const daysInMonth = cal.days.length;
    const today = new Date();
    const isThisMonth =
      today.getFullYear() === cal.year && today.getMonth() + 1 === cal.month;

    let html = `
      <div class="cal-weekdays">
        <div>Sun</div><div>Mon</div><div>Tue</div><div>Wed</div>
        <div>Thu</div><div>Fri</div><div>Sat</div>
      </div>
      <div class="cal-grid">`;

    for (let i = 0; i < startPad; i++) {
      html += `<div class="cal-cell outside"></div>`;
    }

    for (const day of cal.days) {
      const d = new Date(day.date + "T12:00:00");
      const dayNum = d.getDate();
      const isToday = isThisMonth && today.getDate() === dayNum;
      const selected = state.selectedDate === day.date ? "selected" : "";
      const act = day.running_balance_actual ?? day.running_balance;
      const est = day.running_balance_est ?? day.running_balance;
      const actCls = act < 0 ? "neg" : "";
      const estCls = est < 0 ? "neg" : "";
      const pills = (day.items || [])
        .slice(0, 3)
        .map((it) => {
          if (it.item_type === "balance") {
            return `<div class="pill pill-balance" title="Bank balance ${money(it.amount)}">= ${Math.round(it.amount)} bal</div>`;
          }
          const sign = it.is_income ? "+" : "−";
          const autoMark = it.auto_pay ? " · auto" : "";
          return `<div class="pill ${pillClass(it)}" title="${escapeHtml(it.name)} ${money(it.amount)}${it.auto_pay ? " (auto-pay)" : ""}">${sign}${Math.round(it.amount)} ${escapeHtml(it.name)}${autoMark}</div>`;
        })
        .join("");
      const more =
        day.items.length > 3
          ? `<div class="pill" style="opacity:0.65">+${day.items.length - 3} more · click</div>`
          : "";
      const anchor = day.balance_anchored
        ? `<span class="cal-anchor-dot" title="Bank balance set this day"></span>`
        : "";
      const warnEst = !!day.warn_est;
      const warnAct = !!day.warn_actual;
      const warnClass = `${warnEst ? "warn-est" : ""} ${warnAct ? "warn-act" : ""}`.trim();
      let warnBadge = "";
      if (warnAct) {
        warnBadge = `<span class="cal-warn-badge act" title="At or below your safety amount">Near safety</span>`;
      } else if (warnEst) {
        warnBadge = `<span class="cal-warn-badge est" title="Plan is at or below your safety amount">Near safety</span>`;
      }
      const ariaWarn = warnAct
        ? " low confirmed balance"
        : warnEst
          ? " low planned balance"
          : "";

      html += `
        <div class="cal-cell ${isToday ? "today" : ""} ${selected} ${warnClass}" data-date="${day.date}" role="button" tabindex="0" aria-label="Open ${day.date}${ariaWarn}">
          ${warnBadge}
          <div class="cal-daynum">${dayNum}</div>
          <div class="cal-pills">${pills}${more}</div>
          <div class="cal-balance-row">
            <span class="cal-bal-act ${actCls}">${anchor}act ${fmtShort(act)}</span>
            <span class="cal-bal-est ${estCls}">est ${fmtShort(est)}</span>
          </div>
        </div>`;
    }

    const totalCells = startPad + daysInMonth;
    const trail = (7 - (totalCells % 7)) % 7;
    for (let i = 0; i < trail; i++) {
      html += `<div class="cal-cell outside"></div>`;
    }
    html += `</div>`;
    $("#calendar").innerHTML = html;

    $$(".cal-cell[data-date]").forEach((cell) => {
      const open = () => openDayExpand(cell.dataset.date);
      cell.addEventListener("click", open);
      cell.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          open();
        }
      });
    });

    if (state.selectedDate) {
      openDayExpand(state.selectedDate, false);
    } else {
      closeDayExpand();
    }
  }

  function openDayExpand(dateStr, toggle = true) {
    if (!state.calendar) return;
    if (toggle && state.selectedDate === dateStr) {
      closeDayExpand();
      return;
    }
    state.selectedDate = dateStr;
    $$(".cal-cell[data-date]").forEach((c) => {
      c.classList.toggle("selected", c.dataset.date === dateStr);
    });

    const day = state.calendar.days.find((d) => d.date === dateStr);
    const panel = $("#day-expand");
    if (!panel) return;
    if (!day) {
      // Selected day not in this month (e.g. after month change)
      closeDayExpand();
      return;
    }

    const label = new Date(dateStr + "T12:00:00").toLocaleDateString(undefined, {
      weekday: "long",
      month: "long",
      day: "numeric",
      year: "numeric",
    });
    $("#day-expand-title").textContent = label;
    const act = day.running_balance_actual ?? day.running_balance;
    const est = day.running_balance_est ?? day.running_balance;
    $("#day-expand-balances").innerHTML = `
      <span class="act">act ${money(act)}</span>
      <span class="est">est ${money(est)}</span>
    `;
    const thr = Number(state.calendar.safety_threshold || 0);
    let sub = day.balance_anchored
      ? "Bank balance was set this day — running totals restart from that amount."
      : `${day.items.length} item${day.items.length === 1 ? "" : "s"} · click the day again to close`;
    if (thr > 0 && (day.warn_actual || day.warn_est)) {
      const bits = [];
      if (day.warn_actual) bits.push("confirmed (act)");
      if (day.warn_est) bits.push("planned (est)");
      sub =
        `At or below your safety amount of ${money(thr)} on ${bits.join(" and ")} balance. ` +
        sub;
    }
    $("#day-expand-sub").textContent = sub;

    // Optional alert block under day header
    let warnEl = panel.querySelector(".day-expand-warn");
    if (!warnEl) {
      warnEl = document.createElement("div");
      warnEl.className = "day-expand-warn";
      const body = panel.querySelector(".day-expand-body");
      if (body) panel.insertBefore(warnEl, body);
    }
    if (thr > 0 && (day.warn_actual || day.warn_est)) {
      warnEl.className = `day-expand-warn alert ${day.warn_actual ? "alert-danger" : "alert-warning"}`;
      warnEl.style.display = "block";
      warnEl.textContent = day.warn_actual
        ? `Safety warning: confirmed cash is at or below ${money(thr)} on this day.`
        : `Safety warning: planned cash (est) is at or below ${money(thr)} on this day.`;
    } else {
      warnEl.style.display = "none";
      warnEl.textContent = "";
    }

    const tbody = $("#day-expand-table tbody");
    if (!day.items.length) {
      tbody.innerHTML = `<tr><td colspan="5" class="day-expand-empty">Nothing scheduled — add bills, estimates, pay, or a bank balance on Input.</td></tr>`;
    } else {
      tbody.innerHTML = day.items
        .map((it) => {
          let amountCell;
          if (it.item_type === "balance") {
            amountCell = `<td class="num text-primary">= ${money(it.amount)}</td>`;
          } else {
            const cls = it.is_income ? "positive" : "negative";
            const sign = it.is_income ? "+" : "−";
            amountCell = `<td class="num ${cls}">${sign}${money(it.amount)}</td>`;
          }
          const paidChip =
            it.item_type === "bill" && it.is_paid
              ? `<span class="chip chip-success" style="margin-left:0.35rem">paid</span>`
              : "";
          const autoChip = autoPayChip(it);
          const paidBtn =
            !isViewer() && it.item_type === "bill"
              ? `<button type="button" class="btn btn-ghost btn-sm" data-toggle-paid="${it.id}" title="Mark paid or unpaid">${it.is_paid ? "Unpaid" : "Paid"}</button>`
              : "";
          const monthlyBtn =
            !isViewer() && it.item_type === "actual" && !it.is_income
              ? `<button type="button" class="btn btn-outline btn-sm" data-to-monthly="${it.id}">Make monthly bill</button>`
              : "";
          const actions = isViewer()
            ? ""
            : `<td class="day-actions">
              ${paidBtn}
              ${monthlyBtn}
              <button type="button" class="btn btn-ghost btn-sm" data-edit-item="${it.id}">Edit</button>
              <button type="button" class="btn btn-ghost btn-sm text-danger" data-del-item="${it.id}">Delete</button>
            </td>`;
          return `<tr class="${it.is_paid && it.item_type === "bill" ? "row-paid" : ""}">
            <td>${escapeHtml(it.name)}${paidChip}${autoChip}</td>
            <td><span class="chip chip-${typeChip(it)}">${it.item_type}</span></td>
            ${amountCell}
            <td class="text-muted">${escapeHtml(it.notes || "")}</td>
            ${actions}
          </tr>`;
        })
        .join("");

      tbody.querySelectorAll("[data-toggle-paid]").forEach((btn) => {
        btn.addEventListener("click", async (e) => {
          e.stopPropagation();
          try {
            await api(`/api/items/${btn.dataset.togglePaid}/toggle-paid`, {
              method: "POST",
            });
            await refreshDashboard();
          } catch (ex) {
            alert(ex.message || "Could not update paid status");
          }
        });
      });
      tbody.querySelectorAll("[data-edit-item]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const id = Number(btn.dataset.editItem);
          const item = day.items.find((x) => x.id === id);
          if (item) openEditItemModal(item);
        });
      });
      tbody.querySelectorAll("[data-to-monthly]").forEach((btn) => {
        btn.addEventListener("click", async (e) => {
          e.stopPropagation();
          try {
            const data = await api(`/api/items/${btn.dataset.toMonthly}/to-monthly-bill`, {
              method: "POST",
            });
            alert(data.message || "Added as a monthly bill.");
            await refreshDashboard();
            await refreshRecurring().catch(() => {});
          } catch (ex) {
            alert(ex.message || "Could not add monthly bill");
          }
        });
      });
      tbody.querySelectorAll("[data-del-item]").forEach((btn) => {
        btn.addEventListener("click", async (e) => {
          e.stopPropagation();
          const id = Number(btn.dataset.delItem);
          const item = day.items.find((x) => x.id === id);
          const scope = await confirmDeleteItem(item || { frequency: "once" });
          if (!scope) return;
          try {
            await api(`/api/items/${id}?scope=${encodeURIComponent(scope)}`, { method: "DELETE" });
            await refreshDashboard();
            await refreshInput().catch(() => {});
          } catch (ex) {
            alert(ex.message || "Could not delete");
          }
        });
      });
    }
    panel.classList.add("open");
    if (toggle) {
      panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }

  function closeDayExpand() {
    state.selectedDate = null;
    const panel = $("#day-expand");
    if (panel) panel.classList.remove("open");
    $$(".cal-cell[data-date]").forEach((c) => c.classList.remove("selected"));
  }

  function openEditItemModal(item, opts = {}) {
    const modal = $("#edit-item-modal");
    if (!modal || !item) return;
    $("#edit-item-id").value = item.id;
    $("#edit-item-name").value = item.name || "";
    $("#edit-item-amount").value = item.amount;
    $("#edit-item-date").value = item.due_date;
    $("#edit-item-type").value = item.item_type || "bill";
    syncAmountFieldForType(
      $("#edit-item-amount"),
      item.item_type || "bill",
      $("#edit-item-amount-hint")
    );
    $("#edit-item-freq").value = item.frequency || "once";
    const editWdWrap = $("#edit-item-weekday-wrap");
    const editWd = $("#edit-item-weekday");
    if (editWdWrap) editWdWrap.hidden = (item.frequency || "once") !== "weekly";
    if (editWd && item.due_date) {
      editWd.value = String(new Date(`${item.due_date}T12:00:00`).getDay());
    }
    $("#edit-item-notes").value = item.notes || "";
    $("#edit-item-category").value = item.category || "";
    const paid = $("#edit-item-paid");
    if (paid) paid.checked = !!item.is_paid;
    const autoPay = $("#edit-item-autopay");
    if (autoPay) {
      autoPay.checked = item.auto_pay === true || item.auto_pay === 1 || item.auto_pay === "true";
    }
    const subBox = $("#edit-item-sub");
    if (subBox) subBox.checked = item.is_subscription === true;
    const paidRow = $("#edit-item-paid-row");
    if (paidRow) {
      paidRow.style.display =
        item.item_type === "bill" || item.item_type === "estimate" ? "" : "none";
    }
    const msg = $("#edit-item-msg");
    if (msg) msg.textContent = "";
    const scopeRow = $("#edit-item-scope-row");
    if (scopeRow) {
      const repeating = isRecurringItem(item);
      scopeRow.hidden = !repeating;
      const want = opts.defaultScope === "future" ? "future" : "this";
      const radio = document.querySelector(`input[name="edit-item-scope"][value="${want}"]`);
      if (radio) radio.checked = true;
    }
    modal.hidden = false;
  }

  function closeEditItemModal() {
    const modal = $("#edit-item-modal");
    if (modal) modal.hidden = true;
  }

  async function copyLastMonth() {
    let fromYear = state.year;
    let fromMonth = state.month - 1;
    if (fromMonth < 1) {
      fromMonth = 12;
      fromYear -= 1;
    }
    if (
      !confirm(
        `Copy recurring bills/estimates/paychecks from ${monthName(fromYear, fromMonth)} into ${monthName(state.year, state.month)}?\n\nOne-time items are skipped. Existing matches are not duplicated.`
      )
    ) {
      return;
    }
    try {
      const qs = new URLSearchParams({
        from_year: String(fromYear),
        from_month: String(fromMonth),
        to_year: String(state.year),
        to_month: String(state.month),
        only_recurring: "true",
      });
      const data = await api(`/api/items/copy-month?${qs}`, { method: "POST" });
      alert(data.message || `Copied ${data.created || 0} item(s).`);
      await refreshDashboard();
      await refreshInput().catch(() => {});
    } catch (ex) {
      alert(ex.message || "Copy failed");
    }
  }

  async function downloadBackup() {
    const msg = $("#backup-msg");
    try {
      if (msg) msg.textContent = "Preparing backup…";
      const res = await fetch("/api/backup", {
        headers: csrfHeaders(),
        credentials: "include",
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.detail || "Backup failed");
      }
      const blob = await res.blob();
      const cd = res.headers.get("content-disposition") || "";
      const match = cd.match(/filename="?([^"]+)"?/i);
      const fname =
        match?.[1] ||
        `household-money-backup-${new Date().toISOString().slice(0, 10)}.db`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fname;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      if (msg) msg.textContent = "Backup downloaded. Keep the file somewhere safe.";
    } catch (ex) {
      if (msg) msg.textContent = ex.message || "Backup failed";
      alert(ex.message || "Backup failed");
    }
  }

  async function restoreBackup(file) {
    const msg = $("#backup-msg");
    if (!file) return;
    if (
      !confirm(
        "Restore will REPLACE all current budget data with this backup file.\n\nA copy of the current database is saved in the data folder first.\n\nContinue?"
      )
    ) {
      return;
    }
    try {
      if (msg) msg.textContent = "Restoring…";
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/restore", {
        method: "POST",
        headers: csrfHeaders(),
        credentials: "include",
        body: fd,
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.detail || "Restore failed");
      }
      const data = await res.json();
      alert(
        (data.message || "Restored.") +
          "\n\nYou will be signed out — sign in again with the passwords from the backup."
      );
      logout(false);
    } catch (ex) {
      if (msg) msg.textContent = ex.message || "Restore failed";
      alert(ex.message || "Restore failed");
    }
  }

  const SPEND_COLORS = [
    "#C8102E",
    "#f08080",
    "#58a6ff",
    "#3fb950",
    "#d29922",
    "#a371f7",
    "#79c0ff",
    "#ffa657",
  ];

  function hexToRgba(hex, alpha) {
    const h = String(hex || "").replace("#", "");
    if (h.length !== 6) return hex;
    const n = parseInt(h, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  }

  function spendSliceColors(labels, selected, palette) {
    const colors = palette || SPEND_COLORS;
    return labels.map((lab, i) => {
      const base = colors[i % colors.length];
      if (!selected || lab === selected) return base;
      return hexToRgba(base, 0.28);
    });
  }

  function spendSliceOffset(labels, selected) {
    return labels.map((lab) => (selected && lab === selected ? 8 : 0));
  }

  function spendPct(part, whole) {
    const w = Number(whole) || 0;
    if (!w) return 0;
    return Math.round((1000 * (Number(part) || 0)) / w) / 10;
  }

  function homeSpendRows(cat) {
    const rows = [];
    const cal = state.calendar;
    (cal && cal.days ? cal.days : []).forEach((day) => {
      (day.items || []).forEach((it) => {
        if (it.is_income || it.item_type === "balance") return;
        if (itemCategoryName(it) === cat) {
          rows.push({ ...it, due_date: day.date, name: it.name });
        }
      });
    });
    return rows;
  }

  function sortSpendRows(rows, sortKey, dateKey) {
    const copy = rows.slice();
    if (sortKey === "date") {
      copy.sort((a, b) => String(b[dateKey] || "").localeCompare(String(a[dateKey] || "")));
    } else {
      copy.sort((a, b) => Number(b.amount || 0) - Number(a.amount || 0));
    }
    return copy;
  }

  function groupSpendRows(rows, nameKey, dateKey) {
    const map = new Map();
    rows.forEach((r) => {
      const key = String(r[nameKey] || "Unknown").trim() || "Unknown";
      if (!map.has(key)) {
        map.set(key, {
          name: key,
          amount: 0,
          count: 0,
          date: r[dateKey] || "",
          grouped: true,
          sample: r,
        });
      }
      const g = map.get(key);
      g.amount += Number(r.amount || 0);
      g.count += 1;
      if (String(r[dateKey] || "") > String(g.date || "")) g.date = r[dateKey] || "";
    });
    return [...map.values()];
  }

  function homeSpendBadges(it) {
    if (!it) return "";
    const bits = [];
    if (it.item_type === "bill") bits.push(`<span class="chip chip-info">bill</span>`);
    else if (it.item_type === "actual") bits.push(`<span class="chip chip-actual">actual</span>`);
    else if (it.item_type === "estimate") bits.push(`<span class="chip chip-warning">estimate</span>`);
    if (it.item_type === "bill" && it.is_paid) bits.push(`<span class="chip chip-success">paid</span>`);
    const auto = autoPayChip(it);
    if (auto) bits.push(auto.trim());
    return bits.length ? ` ${bits.join(" ")}` : "";
  }

  function renderSpendLegend(host, labels, values, selected, attr) {
    if (!host) return;
    const total = values.reduce((s, n) => s + Number(n || 0), 0);
    if (!labels.length) {
      host.innerHTML = `<p class="spend-legend-empty">No spending in this view yet.</p>`;
      return;
    }
    host.innerHTML = labels
      .map((lab, i) => {
        const val = Number(values[i] || 0);
        return `<button type="button" class="spend-legend-row${selected === lab ? " is-active" : ""}" ${attr}="${escapeAttr(lab)}" role="listitem">
          <i style="background:${SPEND_COLORS[i % SPEND_COLORS.length]}"></i>
          <span class="spend-legend-name">${escapeHtml(lab)}</span>
          <span class="spend-legend-meta"><span class="spend-legend-amt">${money(val)}</span><span class="spend-legend-pct">${spendPct(val, total)}%</span></span>
        </button>`;
      })
      .join("");
  }

  function renderCharts(m) {
    const catLabels = Object.keys(m.by_category || {});
    const catValues = Object.values(m.by_category || {});
    if (state.homeSpendCat && !catLabels.includes(state.homeSpendCat)) {
      state.homeSpendCat = "";
    }
    const selected = state.homeSpendCat || "";

    destroyChart("category");
    destroyChart("income");

    const catCtx = $("#chart-category");
    if (catCtx && window.Chart) {
      state.charts.category = new Chart(catCtx, {
        type: "doughnut",
        data: {
          labels: catLabels.length ? catLabels : ["No expenses"],
          datasets: [
            {
              data: catValues.length ? catValues : [1],
              backgroundColor: catLabels.length
                ? spendSliceColors(catLabels, selected)
                : ["#21262d"],
              offset: catLabels.length ? spendSliceOffset(catLabels, selected) : 0,
              borderWidth: 0,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: "62%",
          layout: { padding: 6 },
          onClick: (_evt, els, chart) => {
            const i = els && els[0] && els[0].index;
            if (i == null) return;
            const label = chart.data.labels[i];
            if (label && label !== "No expenses") {
              window.setTimeout(() => showHomeCategory(label), 0);
            }
          },
          plugins: { legend: { display: false } },
        },
      });
    }

    renderSpendLegend($("#spend-legend"), catLabels, catValues, selected, "data-home-spend-cat");
    const legend = $("#spend-legend");
    if (legend) {
      legend.querySelectorAll("[data-home-spend-cat]").forEach((btn) => {
        btn.addEventListener("click", () => showHomeCategory(btn.dataset.homeSpendCat));
      });
    }
    const tile = $("#spend-tile");
    if (tile) tile.classList.toggle("is-drilling", !!selected);
    const hint = $("#spend-cat-hint");
    if (hint) hint.hidden = !!selected;
    if (selected) renderHomeSpendDetail(selected);
    else {
      const box = $("#spend-cat-detail");
      if (box) {
        box.hidden = true;
        box.innerHTML = "";
      }
    }

    const incCtx = $("#chart-income");
    if (incCtx && window.Chart) {
      state.charts.income = new Chart(incCtx, {
        type: "bar",
        data: {
          labels: ["Income", "Paid", "Still due"],
          datasets: [
            {
              data: [m.month_income, m.month_paid, m.month_still_due],
              backgroundColor: ["#3fb950", "#a371f7", "#d29922"],
              borderRadius: 6,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          layout: { padding: 4 },
          plugins: { legend: { display: false } },
          scales: {
            x: {
              ticks: { color: "#8b949e" },
              grid: { color: "#21262d" },
            },
            y: {
              ticks: { color: "#8b949e" },
              grid: { color: "#21262d" },
            },
          },
        },
      });
    }
  }

  function itemCategoryName(it) {
    return (it && (it.category || it.name)) || "Other";
  }

  function showHomeCategory(cat) {
    if (!cat || cat === "No expenses") return;
    state.homeSpendCat = state.homeSpendCat === cat ? "" : cat;
    renderCharts(state.metrics || {});
  }

  function closeHomeSpendDrill() {
    if (!state.homeSpendCat) return;
    state.homeSpendCat = "";
    renderCharts(state.metrics || {});
  }

  function renderHomeSpendDetail(cat) {
    const box = $("#spend-cat-detail");
    if (!box) return;
    const monthTotal = Object.values((state.metrics && state.metrics.by_category) || {}).reduce(
      (s, n) => s + Number(n || 0),
      0
    );
    let rows = homeSpendRows(cat);
    const total = rows.reduce((s, r) => s + Number(r.amount || 0), 0);
    const grouped = !!state.homeSpendGroup;
    if (grouped) rows = groupSpendRows(rows, "name", "due_date");
    rows = sortSpendRows(rows, state.homeSpendSort, "due_date");
    const sort = state.homeSpendSort || "amount";
    box.hidden = false;
    box.innerHTML = `
      <div class="spend-drill-head">
        <button class="btn btn-outline btn-sm" type="button" id="btn-cat-detail-back">← All categories</button>
        <div class="spend-drill-crumb"><span class="text-muted">Spend</span><span aria-hidden="true">/</span><strong>${escapeHtml(cat)}</strong></div>
      </div>
      <div class="spend-drill-stats">
        <div><span class="stat-label">Total</span><strong>${money(total)}</strong></div>
        <div><span class="stat-label">Items</span><strong>${grouped ? rows.reduce((s, r) => s + r.count, 0) : rows.length}</strong></div>
        <div><span class="stat-label">Of spend</span><strong>${spendPct(total, monthTotal)}%</strong></div>
      </div>
      <div class="spend-drill-tools">
        <button type="button" class="btn btn-ghost btn-sm${sort === "amount" ? " is-active" : ""}" data-home-spend-sort="amount">Highest amount</button>
        <button type="button" class="btn btn-ghost btn-sm${sort === "date" ? " is-active" : ""}" data-home-spend-sort="date">Date</button>
        <button type="button" class="btn btn-ghost btn-sm${grouped ? " is-active" : ""}" id="btn-home-spend-group">${grouped ? "Ungroup payees" : "Group payees"}</button>
      </div>
      ${
        rows.length
          ? `<div class="spend-cat-detail-scroll"><div class="table-wrap" style="border:none"><table class="data">
              <thead><tr><th>Date</th><th>Name</th><th class="num">Amount</th><th class="num">Share</th></tr></thead>
              <tbody>${rows
                .map((r) => {
                  const day = grouped ? r.date : r.due_date;
                  const label = grouped
                    ? `${escapeHtml(r.name)} <span class="chip chip-brand">${r.count}×</span>`
                    : `${escapeHtml(r.name)}${homeSpendBadges(r)}`;
                  const clickable = !grouped && day ? ` data-cat-day="${escapeAttr(day)}" role="button"` : "";
                  return `<tr${clickable}>
                    <td>${escapeHtml(String(day || "").slice(5))}</td>
                    <td><span class="spend-item-name">${label}</span></td>
                    <td class="num">${money(r.amount)}</td>
                    <td class="num">${spendPct(r.amount, total)}%</td>
                  </tr>`;
                })
                .join("")}</tbody>
            </table></div></div>`
          : `<p class="form-hint">Nothing in this month for ${escapeHtml(cat)}.</p>`
      }
      <div class="goal-actions" style="margin-top:0.5rem">
        <button class="btn btn-outline btn-sm" type="button" id="btn-cat-to-spend">See on Spend tab</button>
      </div>`;
    box.querySelectorAll("[data-cat-day]").forEach((tr) => {
      tr.addEventListener("click", () => openDayExpand(tr.dataset.catDay, true));
    });
    box.querySelectorAll("[data-home-spend-sort]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.homeSpendSort = btn.dataset.homeSpendSort;
        renderHomeSpendDetail(cat);
      });
    });
    const groupBtn = $("#btn-home-spend-group");
    if (groupBtn) {
      groupBtn.addEventListener("click", () => {
        state.homeSpendGroup = !state.homeSpendGroup;
        renderHomeSpendDetail(cat);
      });
    }
    const go = $("#btn-cat-to-spend");
    if (go) {
      go.addEventListener("click", () => {
        state.spendCatFilter = cat;
        setView("spend");
      });
    }
    const backBtn = $("#btn-cat-detail-back");
    if (backBtn) backBtn.addEventListener("click", closeHomeSpendDrill);
  }

  function destroyChart(key) {
    if (state.charts[key]) {
      state.charts[key].destroy();
      state.charts[key] = null;
    }
  }

  function renderUpcoming(items) {
    const tbody = $("#upcoming-table tbody");
    if (!items.length) {
      tbody.innerHTML = `<tr><td colspan="5" class="text-muted">Nothing upcoming — add bills or pay on Input, or Copy last month.</td></tr>`;
      return;
    }
    tbody.innerHTML = items
      .map((it) => {
        const cls = it.is_income ? "positive" : "negative";
        const sign = it.is_income ? "+" : "−";
        const paid =
          it.item_type === "bill" && it.is_paid
            ? ` <span class="chip chip-success">paid</span>`
            : "";
        const paidBtn =
          !isViewer() && it.item_type === "bill"
            ? `<button type="button" class="btn btn-ghost btn-sm" data-up-paid="${it.id}">${it.is_paid ? "Undo" : "Paid"}</button>`
            : "";
        return `<tr>
          <td>${it.due_date}</td>
          <td>${escapeHtml(it.name)}${paid}${autoPayChip(it)}</td>
          <td><span class="chip chip-${typeChip(it)}">${it.item_type}</span></td>
          <td class="num ${cls}">${sign}${money(it.amount)}</td>
          <td>${paidBtn}</td>
        </tr>`;
      })
      .join("");
    tbody.querySelectorAll("[data-up-paid]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await api(`/api/items/${btn.dataset.upPaid}/toggle-paid`, {
            method: "POST",
          });
          await refreshDashboard();
        } catch (ex) {
          alert(ex.message || "Could not update");
        }
      });
    });
  }

  function typeChip(it) {
    const t = typeof it === "string" ? it : (it && it.item_type) || "";
    const income = t === "paycheck" || (typeof it === "object" && it && it.is_income);
    if (t === "paycheck" || (t === "actual" && income)) return "success";
    if (t === "actual") return "actual";
    if (t === "estimate") return "warning";
    if (t === "balance") return "brand";
    if (t === "bill") return "info";
    return "brand";
  }

  function pillClass(it) {
    if (it.item_type === "actual" && it.is_income) return "pill-paycheck";
    return `pill-${it.item_type}`;
  }

  function autoPayChip(it) {
    if (!it || !it.auto_pay) return "";
    return ` <span class="chip chip-info" title="Auto-pay — marked Paid on the due date">auto-pay</span>`;
  }

  function monthlyFromNet(net, freq) {
    const n = Number(net) || 0;
    if (freq === "weekly") return round2((n * 52) / 12);
    if (freq === "biweekly") return round2((n * 26) / 12);
    if (freq === "semimonthly") return round2(n * 2);
    return round2(n);
  }

  function updatePaystubMonthly() {
    const el = $("#ps-monthly");
    if (!el) return;
    el.textContent = money(monthlyFromNet($("#ps-net")?.value, $("#ps-freq")?.value));
  }

  function fillPaystubForm(p, extra = {}) {
    if (!p) return;
    if ($("#ps-employer")) $("#ps-employer").value = p.employer || extra.employer || "";
    if ($("#ps-who")) {
      $("#ps-who").value = p.employee_name || p.employee_label || extra.employee_label || "";
    }
    if ($("#ps-net") && (p.net_pay || extra.net_pay)) {
      $("#ps-net").value = p.net_pay || extra.net_pay;
    }
    if ($("#ps-gross")) $("#ps-gross").value = p.gross_pay || extra.gross_pay || 0;
    if ($("#ps-date") && (p.pay_date || extra.last_pay_date)) {
      $("#ps-date").value = p.pay_date || extra.last_pay_date;
    }
    const freq = p.frequency_guess || p.frequency || extra.frequency;
    if ($("#ps-freq") && freq && ["weekly", "biweekly", "semimonthly", "monthly"].includes(freq)) {
      $("#ps-freq").value = freq;
    }
    const conf = $("#paystub-confidence");
    if (conf) {
      conf.textContent = p.confidence
        ? `Parsed with ${p.confidence} confidence. Check net pay and pay date.`
        : "Check these numbers, then apply.";
    }
    const box = $("#paystub-deductions");
    if (box) {
      const rows = [
        ["Federal tax", p.federal_tax],
        ["State tax", p.state_tax],
        ["Social Security", p.social_security],
        ["Medicare", p.medicare],
        ["Retirement", p.retirement],
        ["Health", p.health_insurance],
      ].filter(([, v]) => v != null && Number(v) > 0);
      box.innerHTML = rows
        .map(
          ([k, v]) =>
            `<div class="stat"><div class="stat-label">${escapeHtml(k)}</div><div class="stat-value">${money(v)}</div></div>`
        )
        .join("");
    }
    updatePaystubMonthly();
  }

  async function refreshPaystub() {
    updatePaystubMonthly();
    const box = $("#jobs-list");
    if (!box) return;
    let jobs = [];
    try {
      jobs = await api("/api/jobs");
    } catch (_) {
      box.innerHTML = `<div class="empty"><h3>Could not load jobs</h3></div>`;
      return;
    }
    if (!jobs.length) {
      box.innerHTML = `<div class="empty"><h3>No saved jobs yet</h3><p>Apply a pay stub with “Save as job profile” checked.</p></div>`;
      return;
    }
    box.innerHTML = jobs
      .map((j) => {
        const title = [j.employee_label, j.employer].filter(Boolean).join(" · ") || "Job";
        const next = (j.next_pay_dates || []).slice(0, 3).join(", ") || "—";
        const actions = isViewer()
          ? ""
          : `<div class="goal-actions">
            <button class="btn btn-outline btn-sm" type="button" data-job-use="${j.id}">Use these numbers</button>
            <button class="btn btn-primary btn-sm" type="button" data-job-cal="${j.id}">Put pay on calendar</button>
            <button class="btn btn-ghost btn-sm" type="button" data-job-del="${j.id}">Delete</button>
          </div>`;
        return `<div class="goal-card">
          <h3>${escapeHtml(title)}</h3>
          <div class="goal-meta">
            <div>Net <strong>${money(j.net_pay)}</strong> · ${escapeHtml(j.frequency)}</div>
            <div>About <strong>${money(j.monthly_net_estimate)}</strong>/mo take-home</div>
            <div>Last pay: ${j.last_pay_date || "—"}</div>
            <div>Next: ${escapeHtml(next)}</div>
          </div>
          ${actions}
        </div>`;
      })
      .join("");
    box.querySelectorAll("[data-job-del]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!confirm("Remove this saved job?")) return;
        await api(`/api/jobs/${btn.dataset.jobDel}`, { method: "DELETE" });
        await refreshPaystub();
      });
    });
    box.querySelectorAll("[data-job-cal]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const res = await api(`/api/jobs/${btn.dataset.jobCal}/to-calendar`, { method: "POST" });
          alert(res.message || "Added to the calendar.");
          await refreshDashboard().catch(() => {});
          await refreshRecurring().catch(() => {});
        } catch (ex) {
          alert(ex.message);
        }
      });
    });
    box.querySelectorAll("[data-job-use]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const job = jobs.find((x) => String(x.id) === String(btn.dataset.jobUse));
        if (job) fillPaystubForm(job, job);
      });
    });
  }

  function recDueFromDay(baseIso, dueDay) {
    const parts = String(baseIso || isoDate()).split("-");
    const y = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10);
    const last = new Date(y, m, 0).getDate();
    const day = Math.min(Math.max(parseInt(dueDay, 10) || 1, 1), last);
    return `${parts[0]}-${parts[1]}-${String(day).padStart(2, "0")}`;
  }

  async function refreshRecurring() {
    const data = await api("/api/recurring");
    const box = $("#recurring-list");
    if (!box) return;
    const items = data.items || [];
    if (!items.length) {
      box.innerHTML = `<div class="empty"><h3>No repeating bills yet</h3><p>Add mortgage, car, electric, water here. For water, change This month when the bill is different — later months stay the usual amount.</p></div>`;
      return;
    }
    const viewer = isViewer();
    box.innerHTML = `
      <div class="table-wrap">
        <table class="data">
          <thead>
            <tr>
              <th>Name</th>
              <th>Type</th>
              <th>Due day</th>
              <th class="num">This month $</th>
              <th class="num">Usual $</th>
              <th>Auto-pay</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${items
              .map((r) => {
                const thisAmt = r.this_month_amount != null ? r.this_month_amount : "";
                const thisCell = r.this_month_id
                  ? `<input class="input-money" data-rec-this="${r.this_month_id}" type="number" min="0.01" step="0.01" value="${thisAmt}" style="width:6.5rem" title="${r.this_month_date || ""}" />`
                  : `<span class="text-muted">—</span>`;
                const actions = viewer
                  ? ""
                  : `<button class="btn btn-outline btn-sm" type="button" data-rec-edit="${r.id}">Edit</button>
                    <button class="btn btn-ghost btn-sm" type="button" data-rec-stop="${r.next_id}">Stop</button>`;
                return `<tr data-rec-row="${r.next_id}" data-rec-id="${r.id}" data-this-id="${r.this_month_id || ""}" data-this-date="${r.this_month_date || ""}">
                  <td>${
                    viewer
                      ? escapeHtml(r.name)
                      : `<input type="text" data-rec-name="${r.next_id}" value="${escapeAttr(r.name)}" maxlength="120" style="min-width:10rem" />`
                  }</td>
                  <td><span class="chip chip-${typeChip(r)}">${escapeHtml(r.item_type)}</span></td>
                  <td>${
                    viewer
                      ? r.due_day
                      : `<input type="number" data-rec-day="${r.next_id}" min="1" max="28" value="${r.due_day}" style="width:3.5rem" />`
                  }</td>
                  <td class="num">${thisCell}</td>
                  <td class="num">${
                    viewer
                      ? money(r.typical_amount)
                      : `<input class="input-money" data-rec-typical="${r.next_id}" type="number" min="0.01" step="0.01" value="${r.typical_amount}" style="width:6.5rem" />`
                  }</td>
                  <td>${
                    viewer
                      ? r.auto_pay
                        ? "Yes"
                        : ""
                      : `<input type="checkbox" data-rec-autopay="${r.next_id}" ${r.auto_pay ? "checked" : ""} title="Mark Paid on the due date" />`
                  }</td>
                  <td class="day-actions">${actions}</td>
                </tr>`;
              })
              .join("")}
          </tbody>
        </table>
      </div>
      <p class="form-hint" style="margin-top:0.65rem">Edit opens the full form (this month or later months). Change a name or amount in the table and click outside the box to save. Stop ends the repeat from the next date.</p>`;

    async function saveThisMonth(id) {
      const tr = box.querySelector(`[data-rec-this="${id}"]`)?.closest("tr");
      const input = box.querySelector(`[data-rec-this="${id}"]`);
      const amt = parseFloat(input && input.value);
      if (!Number.isFinite(amt) || amt <= 0) return;
      const payload = { amount: amt };
      const thisDate = (tr && tr.dataset.thisDate) || "";
      const dayEl = tr && tr.querySelector("[data-rec-day]");
      if (thisDate && dayEl) payload.due_date = recDueFromDay(thisDate, dayEl.value);
      await api(`/api/items/${id}?scope=this`, { method: "PATCH", json: payload });
      await refreshDashboard().catch(() => {});
    }

    async function saveUsual(id) {
      const rec = items.find((x) => String(x.next_id) === String(id));
      const nameEl = box.querySelector(`[data-rec-name="${id}"]`);
      const typicalEl = box.querySelector(`[data-rec-typical="${id}"]`);
      const dayEl = box.querySelector(`[data-rec-day="${id}"]`);
      const name = (nameEl && nameEl.value.trim()) || (rec && rec.name) || "";
      const typical = parseFloat(typicalEl && typicalEl.value);
      if (!Number.isFinite(typical) || typical <= 0) return;
      const base = rec && rec.next_date ? rec.next_date : isoDate();
      const due = recDueFromDay(base, dayEl && dayEl.value);
      const autoEl = box.querySelector(`[data-rec-autopay="${id}"]`);
      await api(`/api/items/${id}?scope=future`, {
        method: "PATCH",
        json: {
          name,
          amount: typical,
          due_date: due,
          auto_pay: !!(autoEl && autoEl.checked),
        },
      });
      await refreshDashboard().catch(() => {});
    }

    box.querySelectorAll("[data-rec-this]").forEach((el) => {
      el.addEventListener("change", async () => {
        try {
          await saveThisMonth(el.dataset.recThis);
        } catch (ex) {
          alert(ex.message);
        }
      });
    });
    box.querySelectorAll("[data-rec-name], [data-rec-typical], [data-rec-day]").forEach((el) => {
      el.addEventListener("change", async () => {
        const id = el.dataset.recName || el.dataset.recTypical || el.dataset.recDay;
        try {
          await saveUsual(id);
        } catch (ex) {
          alert(ex.message);
        }
      });
    });
    box.querySelectorAll("[data-rec-edit]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const item = await api(`/api/items/${btn.dataset.recEdit}`);
          openEditItemModal(item, { defaultScope: "future" });
        } catch (ex) {
          alert(ex.message || "Could not open this bill");
        }
      });
    });
    box.querySelectorAll("[data-rec-autopay]").forEach((cb) => {
      cb.addEventListener("change", async () => {
        try {
          await api(`/api/items/${cb.dataset.recAutopay}?scope=future`, {
            method: "PATCH",
            json: { auto_pay: !!cb.checked },
          });
          await refreshDashboard().catch(() => {});
        } catch (ex) {
          alert(ex.message);
        }
      });
    });
    box.querySelectorAll("[data-rec-stop]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!confirm("Stop this repeating bill from the next date onward? Past months stay.")) return;
        await api(`/api/items/${btn.dataset.recStop}?scope=future`, { method: "DELETE" });
        await refreshRecurring();
        await refreshDashboard().catch(() => {});
      });
    });
  }

  function loanDueClass(due) {
    if (!due) return "";
    const n = daysBetween(isoDate(), due);
    if (n <= 0) return "loan-due-today";
    if (n <= 7) return "loan-due-soon";
    return "";
  }

  function loanDueLabel(due) {
    if (!due) return "No date";
    const n = daysBetween(isoDate(), due);
    if (n < 0) return `${-n} day${-n === 1 ? "" : "s"} ago`;
    if (n === 0) return "Due today";
    return `In ${n} day${n === 1 ? "" : "s"}`;
  }

  async function refreshLoans() {
    const debts = await api("/api/debts");
    const loans = (debts || []).filter((d) => d.kind === "payday" || d.kind === "loan");
    const active = loans.filter((d) => Number(d.balance) > 0.005);
    const total = active.reduce((s, d) => s + Number(d.balance || 0), 0);
    const payday = active.filter((d) => d.kind === "payday").length;
    const sum = $("#loans-summary");
    if (sum) {
      sum.innerHTML = `
        <div class="stat"><div class="stat-label">Still owe</div><div class="stat-value negative">${money(total)}</div><div class="stat-hint">${active.length} open loan${active.length === 1 ? "" : "s"}</div></div>
        <div class="stat"><div class="stat-label">Payday</div><div class="stat-value">${payday}</div><div class="stat-hint">Due on a date, not a card</div></div>`;
    }
    const box = $("#loans-list");
    if (!box) return;
    if (!loans.length) {
      box.innerHTML = `<div class="empty"><h3>No loans listed</h3><p>Add a payday loan or car/personal loan above. Amount due and the date go on the calendar with the other bills.</p></div>`;
      return;
    }
    const viewer = isViewer();
    const kindLabel = (k) => (k === "payday" ? "Payday" : "Loan");
    box.innerHTML = `
      <div class="table-wrap">
        <table class="data">
          <thead>
            <tr>
              <th>Name</th>
              <th>Type</th>
              <th class="num">Amount due</th>
              <th>Due</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${loans
              .map((d) => {
                const dueCls = loanDueClass(d.due_date);
                const actions = viewer
                  ? ""
                  : `${
                      Number(d.balance) > 0.005
                        ? `<button class="btn btn-outline btn-sm" type="button" data-loan-paid="${d.id}">Paid</button>
                    <button class="btn btn-ghost btn-sm" type="button" data-loan-cal="${d.id}">Calendar</button>`
                        : ""
                    }
                    <button class="btn btn-ghost btn-sm" type="button" data-loan-del="${d.id}">Remove</button>`;
                return `<tr>
                  <td>${escapeHtml(d.name)}${Number(d.balance) <= 0.005 ? ` <span class="chip chip-success">paid</span>` : ""}</td>
                  <td><span class="chip">${kindLabel(d.kind)}</span></td>
                  <td class="num">${money(d.balance)}</td>
                  <td class="${dueCls}">${d.due_date || "—"}<div class="form-hint" style="margin:0">${loanDueLabel(d.due_date)}</div></td>
                  <td class="day-actions">${actions}</td>
                </tr>`;
              })
              .join("")}
          </tbody>
        </table>
      </div>
      <p class="form-hint" style="margin-top:0.65rem">Paid marks the loan and the calendar bill. Amount still counts in net worth until it is paid.</p>`;
    box.querySelectorAll("[data-loan-paid]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!confirm("Mark this loan paid?")) return;
        try {
          await api(`/api/debts/${btn.dataset.loanPaid}/paid`, { method: "POST" });
          await refreshLoans();
          await refreshDashboard().catch(() => {});
        } catch (ex) {
          alert(ex.message);
        }
      });
    });
    box.querySelectorAll("[data-loan-cal]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const data = await api(`/api/debts/${btn.dataset.loanCal}/to-calendar`, { method: "POST" });
          alert(data.message || "On the calendar.");
          await refreshDashboard().catch(() => {});
        } catch (ex) {
          alert(ex.message);
        }
      });
    });
    box.querySelectorAll("[data-loan-del]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!confirm("Remove this loan?")) return;
        await api(`/api/debts/${btn.dataset.loanDel}`, { method: "DELETE" });
        await refreshLoans();
        await refreshDashboard().catch(() => {});
      });
    });
  }

  function isFoodAssistance(r) {
    const cat = String(r.category || "").toLowerCase();
    const name = String(r.name || "").toLowerCase();
    return (
      cat === "food assistance" ||
      name.includes("food assistance") ||
      name.includes("snap") ||
      name.includes("ebt") ||
      name.includes("wic") ||
      name.includes("food stamp")
    );
  }

  async function refreshFood() {
    const data = await api("/api/recurring");
    const items = (data.items || []).filter(isFoodAssistance);
    const thisMo = items.reduce(
      (s, r) => s + Number(r.this_month_amount != null ? r.this_month_amount : r.typical_amount || 0),
      0
    );
    const sum = $("#food-summary");
    if (sum) {
      sum.innerHTML = `
        <div class="stat"><div class="stat-label">This month</div><div class="stat-value">${money(thisMo)}</div><div class="stat-hint">${items.length} food line${items.length === 1 ? "" : "s"}</div></div>`;
    }
    const box = $("#food-list");
    if (!box) return;
    if (!items.length) {
      box.innerHTML = `<div class="empty"><h3>No food assistance yet</h3><p>Add SNAP / EBT on a day of the month, or a grocery plan every Friday.</p></div>`;
      return;
    }
    box.innerHTML = `
      <div class="table-wrap">
        <table class="data">
          <thead>
            <tr>
              <th>Name</th>
              <th>Type</th>
              <th>When</th>
              <th class="num">This month $</th>
              <th class="num">Usual $</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${items
              .map((r) => {
                const weeklyWhen =
                  r.frequency === "weekly" && r.next_date
                    ? `Every ${WEEKDAY_NAMES[new Date(`${r.next_date}T12:00:00`).getDay()]}`
                    : r.frequency === "weekly"
                    ? "Every week"
                    : `Day ${r.due_day}`;
                return `<tr>
                  <td>${escapeHtml(r.name)}</td>
                  <td><span class="chip chip-${typeChip(r)}">${escapeHtml(r.item_type)}</span></td>
                  <td>${weeklyWhen}</td>
                  <td class="num">${r.this_month_amount != null ? money(r.this_month_amount) : "—"}</td>
                  <td class="num">${money(r.typical_amount)}</td>
                  <td class="day-actions">${
                    isViewer()
                      ? ""
                      : `<button class="btn btn-outline btn-sm" type="button" data-food-edit="${r.id}">Edit</button>
                    <button class="btn btn-ghost btn-sm" type="button" data-food-stop="${r.next_id}">Stop</button>`
                  }</td>
                </tr>`;
              })
              .join("")}
          </tbody>
        </table>
      </div>
      <p class="form-hint" style="margin-top:0.65rem">Edit opens the same form as Recurring. Change this month vs later months there.</p>`;
    box.querySelectorAll("[data-food-edit]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const item = await api(`/api/items/${btn.dataset.foodEdit}`);
          openEditItemModal(item, { defaultScope: "future" });
        } catch (ex) {
          alert(ex.message || "Could not open this item");
        }
      });
    });
    box.querySelectorAll("[data-food-stop]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!confirm("Stop this from the next date onward? Past months stay.")) return;
        await api(`/api/items/${btn.dataset.foodStop}?scope=future`, { method: "DELETE" });
        await refreshFood();
        await refreshDashboard().catch(() => {});
      });
    });
  }

  // ── Input ───────────────────────────────────────────────────

  async function refreshInput() {
    await loadNames();
    const q = `year=${state.year}&month=${state.month}`;
    const items = await api(`/api/items?${q}`);
    const tbody = $("#items-table tbody");
    if (!tbody) return;
    if (!items.length) {
      tbody.innerHTML = `<tr><td colspan="5" class="text-muted">No items this month yet — add one above, use Copy last month on Home, or import a statement.</td></tr>`;
      return;
    }
    tbody.innerHTML = items
      .map((it) => {
        const cls = it.is_income ? "positive" : "negative";
        const sign = it.is_income ? "+" : "−";
        const paid =
          it.item_type === "bill" && it.is_paid
            ? ` <span class="chip chip-success">paid</span>`
            : "";
        const paidBtn =
          !isViewer() && it.item_type === "bill"
            ? `<button class="btn btn-ghost btn-sm" data-toggle-paid="${it.id}" type="button">${it.is_paid ? "Unpaid" : "Paid"}</button>`
            : "";
        const autoChip = autoPayChip(it);
        const actions = isViewer()
          ? "<td></td>"
          : `<td class="day-actions">
            ${paidBtn}
            <button class="btn btn-ghost btn-sm" data-edit="${it.id}" type="button">Edit</button>
            <button class="btn btn-ghost btn-sm" data-del="${it.id}" type="button">Delete</button>
          </td>`;
        return `<tr>
          <td>${it.due_date}</td>
          <td>${escapeHtml(it.name)}${paid}${autoChip}</td>
          <td><span class="chip chip-${typeChip(it)}">${it.item_type}</span></td>
          <td class="num ${cls}">${sign}${money(it.amount)}</td>
          ${actions}
        </tr>`;
      })
      .join("");

    tbody.querySelectorAll("[data-del]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = Number(btn.dataset.del);
        const item = items.find((x) => x.id === id);
        const scope = await confirmDeleteItem(item || { frequency: "once" });
        if (!scope) return;
        await api(`/api/items/${id}?scope=${encodeURIComponent(scope)}`, { method: "DELETE" });
        await refreshInput();
        await refreshDashboard();
      });
    });
    tbody.querySelectorAll("[data-edit]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = Number(btn.dataset.edit);
        const item = items.find((x) => x.id === id);
        if (item) openEditItemModal(item);
      });
    });
    tbody.querySelectorAll("[data-toggle-paid]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          await api(`/api/items/${btn.dataset.togglePaid}/toggle-paid`, {
            method: "POST",
          });
          await refreshInput();
          await refreshDashboard();
        } catch (ex) {
          alert(ex.message || "Could not update");
        }
      });
    });
  }

  async function loadNames() {
    state.names = await api("/api/names");
    const sel = $("#item-name");
    const current = sel.value;
    const groups = {
      bill: "Bills",
      estimate: "Estimates / general",
      income: "Income",
      general: "General",
    };
    const byKind = {};
    state.names.forEach((n) => {
      const k = n.kind || "general";
      (byKind[k] ||= []).push(n);
    });
    let html = "";
    for (const [kind, label] of Object.entries(groups)) {
      const list = byKind[kind] || [];
      if (!list.length) continue;
      html += `<optgroup label="${label}">`;
      list.forEach((n) => {
        html += `<option value="${escapeAttr(n.name)}">${escapeHtml(n.name)}</option>`;
      });
      html += `</optgroup>`;
    }
    html += `<option value="__custom__">＋ Custom name…</option>`;
    sel.innerHTML = html;
    if (current && [...sel.options].some((o) => o.value === current)) {
      sel.value = current;
    }
    toggleCustomName();
  }

  function toggleCustomName() {
    const custom = $("#item-name").value === "__custom__";
    $("#custom-name-row").classList.toggle("show", custom);
    $("#item-name-custom").required = custom;
  }

  const SUB_CHIPS = [
    "Apple (iCloud / App Store)",
    "Netflix",
    "Spotify",
    "YouTube Premium",
    "Amazon Prime",
    "Disney+",
    "Hulu",
    "iCloud+",
    "Adobe",
    "Microsoft 365",
    "Gym / membership",
  ];

  async function refreshSubs() {
    const data = await api("/api/subscriptions");
    state.subs = data;
    const sum = $("#subs-summary");
    if (sum) {
      sum.innerHTML = `
        <div class="stat"><div class="stat-label">Per month</div><div class="stat-value">${money(data.monthly_total)}</div><div class="stat-hint">${data.count} service${data.count === 1 ? "" : "s"}</div></div>
        <div class="stat"><div class="stat-label">Per year</div><div class="stat-value" style="color:var(--brand-light)">${money(data.yearly_total)}</div><div class="stat-hint">If they keep billing</div></div>`;
    }
    const chips = $("#subs-chips");
    if (chips && !chips.dataset.ready) {
      chips.innerHTML = SUB_CHIPS.map(
        (n) => `<button type="button" class="btn btn-ghost btn-sm" data-sub-chip="${escapeAttr(n)}">${escapeHtml(n)}</button>`
      ).join("");
      chips.dataset.ready = "1";
      chips.querySelectorAll("[data-sub-chip]").forEach((btn) => {
        btn.addEventListener("click", () => {
          if ($("#sub-name")) $("#sub-name").value = btn.dataset.subChip;
        });
      });
    }
    const list = $("#subs-list");
    if (!list) return;
    if (!data.items.length) {
      list.innerHTML = `<div class="empty"><h3>No subscriptions spotted yet</h3><p>Add Apple, Netflix, or a gym. Importing a statement also picks up Apple.com/bill and similar charges.</p></div>`;
      return;
    }
    const viewer = isViewer();
    list.innerHTML = `
      <div class="table-wrap subs-table-wrap">
        <table class="data">
          <thead>
            <tr>
              <th>Service</th>
              <th>Repeats</th>
              <th>Next</th>
              <th class="num">Each time</th>
              <th class="num">/mo</th>
              <th class="num">/year</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            ${data.items
              .map((s) => {
                const freqLabel =
                  s.display_frequency === "yearly"
                    ? "Yearly"
                    : s.display_frequency === "weekly"
                      ? "Weekly"
                      : s.display_frequency === "monthly"
                        ? "Monthly"
                        : "Once";
                const guess = s.guessed
                  ? `<div class="subs-guess">Seen on statements — not a repeating bill yet</div>`
                  : "";
                let actions = "";
                if (!viewer) {
                  if (s.guessed) {
                    actions += `<button class="btn btn-outline btn-sm" type="button" data-sub-repeat="${s.item_id}" data-name="${escapeAttr(s.name)}" data-amt="${s.amount}">Repeat monthly</button> `;
                  }
                  actions += `<button class="btn btn-ghost btn-sm" type="button" data-sub-hide="${escapeAttr(s.name)}">Not a sub</button>`;
                }
                return `<tr>
                  <td>${escapeHtml(s.name)}${guess}</td>
                  <td>${freqLabel}${s.repeating ? "" : ""}</td>
                  <td>${s.next_date || "—"}</td>
                  <td class="num">${money(s.amount)}</td>
                  <td class="num">${money(s.monthly)}</td>
                  <td class="num">${money(s.yearly)}</td>
                  <td class="day-actions">${actions}</td>
                </tr>`;
              })
              .join("")}
          </tbody>
        </table>
      </div>`;
    list.querySelectorAll("[data-sub-hide]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await api(
          `/api/subscriptions/ignore?name=${encodeURIComponent(btn.dataset.subHide)}`,
          { method: "POST" }
        );
        await refreshSubs();
        await refreshDashboard().catch(() => {});
      });
    });
    list.querySelectorAll("[data-sub-repeat]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const due = isoDate();
        try {
          const res = await api("/api/subscriptions", {
            method: "POST",
            json: {
              name: btn.dataset.name,
              amount: parseFloat(btn.dataset.amt),
              due_date: due,
              frequency: "monthly",
            },
          });
          alert(res.message || "Added as a monthly bill.");
          await refreshSubs();
          await refreshDashboard();
        } catch (ex) {
          alert(ex.message || "Could not add");
        }
      });
    });
  }

  // ── Goals ───────────────────────────────────────────────────

  async function refreshGoals() {
    const goals = await api("/api/goals");
    const box = $("#goals-list");
    if (!goals.length) {
      box.innerHTML = `<div class="empty"><h3>No goals yet</h3><p>Add something she’s working toward — vacation, house fund, car, emergency savings.</p></div>`;
      return;
    }
    box.innerHTML = goals
      .map((g) => {
        const barCls = g.percent >= 100 ? "ok" : g.percent >= 60 ? "ok" : g.on_track === false ? "warn" : "";
        const badge =
          g.on_track === true
            ? `<span class="goal-badge on">On track</span>`
            : g.on_track === false
              ? `<span class="goal-badge off">Behind target date</span>`
              : "";
        const months = g.months_to_target;
        const splitAmt = g.suggested_monthly;
        const planAmt = g.monthly_contribution || splitAmt || 0;
        const suggest = splitAmt
          ? `<div>To hit <strong>${g.target_date}</strong>: about <strong>${money(splitAmt)}</strong>/mo for <strong>${months}</strong> month${months === 1 ? "" : "s"}</div>`
          : g.target_date
            ? ""
            : `<div class="text-muted">Add a target date to split the rest into monthly savings</div>`;
        const eta = g.eta_date
          ? `<div>If you keep ${money(g.monthly_contribution || 0)}/mo: <strong>${g.eta_date}</strong></div>`
          : "";
        const thisMo = g.saved_this_month || 0;
        const logDefault = planAmt || 50;
        const hist = (g.saves || []).slice(0, 8);
        const histHtml = hist.length
          ? `<table class="data" style="margin-top:0.65rem"><thead><tr><th>Month</th><th class="num">Saved</th></tr></thead><tbody>${hist
              .map(
                (s) =>
                  `<tr><td>${String(s.saved_on).slice(0, 7)}</td><td class="num">${money(s.amount)}</td></tr>`
              )
              .join("")}</tbody></table>`
          : `<p class="form-hint" style="margin-top:0.5rem">No monthly log yet — record what you actually put away.</p>`;
        return `
        <div class="goal-card">
          ${badge}
          <h3>${escapeHtml(g.name)}</h3>
          <div class="progress"><div class="progress-bar ${barCls}" style="width:${Math.min(g.percent, 100)}%"></div></div>
          <div class="goal-meta">
            <div><strong>${money(g.current_amount)}</strong> of ${money(g.target_amount)} · ${g.percent}%</div>
            <div>Still need <strong>${money(g.remaining)}</strong></div>
            ${suggest}
            ${g.monthly_contribution ? `<div>Your plan: <strong>${money(g.monthly_contribution)}</strong>/mo</div>` : ""}
            ${eta}
            <div>This month logged: <strong>${money(thisMo)}</strong>${planAmt ? ` of ${money(planAmt)} planned` : ""}</div>
            ${g.notes ? `<div class="text-muted">${escapeHtml(g.notes)}</div>` : ""}
          </div>
          ${
            isViewer()
              ? histHtml
              : `<div class="goal-actions" style="flex-wrap:wrap;align-items:center">
            <input class="input-money" data-goal-log-amt="${g.id}" type="number" min="0.01" step="0.01" value="${logDefault}" style="width:7rem" title="Amount you saved this month" />
            <button class="btn btn-primary btn-sm" type="button" data-goal-log="${g.id}">I saved this month</button>
            ${
              splitAmt
                ? `<button class="btn btn-outline btn-sm" type="button" data-goal-split="${g.id}" data-amt="${splitAmt}">Use ${money(splitAmt)}/mo split</button>`
                : ""
            }
            <button class="btn btn-outline btn-sm" type="button" data-goal-cal="${g.id}">Put this month on calendar</button>
            <button class="btn btn-ghost btn-sm" type="button" data-goal-del="${g.id}">Delete</button>
          </div>
          ${histHtml}`
          }
        </div>`;
      })
      .join("");

    box.querySelectorAll("[data-goal-del]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!confirm("Delete this goal?")) return;
        await api(`/api/goals/${btn.dataset.goalDel}`, { method: "DELETE" });
        await refreshGoals();
      });
    });
    box.querySelectorAll("[data-goal-log]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.goalLog;
        const inp = box.querySelector(`[data-goal-log-amt="${id}"]`);
        const add = parseFloat(inp && inp.value);
        if (!add || add <= 0) {
          alert("Enter how much you saved this month.");
          return;
        }
        try {
          await api(`/api/goals/${id}/saves`, {
            method: "POST",
            json: { amount: add },
          });
          await refreshGoals();
          await refreshDashboard().catch(() => {});
        } catch (ex) {
          alert(ex.message);
        }
      });
    });
    box.querySelectorAll("[data-goal-split]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const amt = parseFloat(btn.dataset.amt);
        if (!amt || amt <= 0) return;
        await api(`/api/goals/${btn.dataset.goalSplit}`, {
          method: "PATCH",
          json: { monthly_contribution: amt },
        });
        await refreshGoals();
      });
    });
    box.querySelectorAll("[data-goal-cal]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const data = await api(
            `/api/goals/${btn.dataset.goalCal}/to-calendar?year=${state.year}&month=${state.month}`,
            { method: "POST" }
          );
          alert(data.message || "Added to the calendar.");
          await refreshDashboard();
          await refreshGoals();
        } catch (ex) {
          alert(ex.message || "Could not add to calendar");
        }
      });
    });
  }

  function round2(n) {
    return Math.round(Number(n) * 100) / 100;
  }

  async function refreshCards() {
    const data = await api("/api/cards");
    const sum = $("#cards-summary");
    if (sum) {
      sum.innerHTML = `
        <div class="stat"><div class="stat-label">Card balances</div><div class="stat-value negative">${money(data.total_balance || 0)}</div><div class="stat-hint">${(data.cards || []).length} card${(data.cards || []).length === 1 ? "" : "s"}</div></div>
        <div class="stat"><div class="stat-label">Min payments / mo</div><div class="stat-value">${money(data.total_min || 0)}</div><div class="stat-hint">Feeds Debt plan</div></div>`;
    }
    const list = $("#cards-list");
    if (list) {
      if (!(data.cards || []).length) {
        list.innerHTML = `<div class="empty"><h3>No cards yet</h3><p>Upload a credit-card PDF to pull balance, APR, and minimum payment. Checking PDFs still go under Import.</p></div>`;
      } else {
        list.innerHTML = data.cards
          .map((c) => {
            const due = c.due_date ? `Due ${c.due_date}` : "No due date yet";
            const stmt = c.statement_date ? `Statement ${c.statement_date}` : "";
            const last4 =
              c.last4 && !String(c.name || "").includes(String(c.last4))
                ? `…${escapeHtml(c.last4)}`
                : "";
            const onCal = !!c.min_on_calendar;
            const calBtn = onCal
              ? `<button class="btn btn-success btn-sm btn-cal-on" type="button" data-card-min="${c.id}" aria-pressed="true" title="This minimum payment is already on the calendar. Click to update the amount.">✓ On calendar</button>`
              : `<button class="btn btn-outline btn-sm" type="button" data-card-min="${c.id}" aria-pressed="false" title="Add this card's minimum payment to the calendar as a monthly bill.">Put pay on calendar</button>`;
            const actions = isViewer()
              ? onCal
                ? `<div class="goal-actions"><span class="chip chip-success" aria-label="Minimum payment is on the calendar">✓ On calendar</span></div>`
                : ""
              : `<div class="goal-actions">
                  <button class="btn btn-outline btn-sm" type="button" data-card-edit="${c.id}">Edit</button>
                  ${calBtn}
                  <button class="btn btn-ghost btn-sm" type="button" data-go-debts="1">Open Debt plan</button>
                </div>`;
            const dueVal = c.due_date || "";
            return `<div class="goal-card">
              <h3>${escapeHtml(c.name)} ${last4}</h3>
              <div class="goal-meta">
                <div>Balance <strong class="negative">${money(c.balance)}</strong> · APR <strong>${Number(c.apr || 0).toFixed(2)}%</strong></div>
                <div>I pay <strong>${money(c.min_payment)}</strong> / mo · ${due}</div>
                <div class="text-muted">${stmt}${c.last_interest ? ` · interest charged ${money(c.last_interest)}` : ""} · ${c.txn_count || 0} charges stored</div>
              </div>
              ${actions}
              <form class="card-edit-form" data-card-form="${c.id}" hidden style="margin-top:0.85rem">
                <div class="form-row">
                  <div class="form-group">
                    <label>Name</label>
                    <input name="name" type="text" required maxlength="120" value="${escapeAttr(c.name)}" />
                  </div>
                  <div class="form-group">
                    <label>Last 4</label>
                    <input name="last4" type="text" maxlength="4" value="${escapeAttr(c.last4 || "")}" />
                  </div>
                </div>
                <div class="form-row">
                  <div class="form-group">
                    <label>Balance ($)</label>
                    <input name="balance" class="input-money" type="number" min="0" step="0.01" value="${c.balance}" />
                  </div>
                  <div class="form-group">
                    <label>APR (%)</label>
                    <input name="apr" class="input-money" type="number" min="0" max="80" step="0.01" value="${c.apr || 0}" />
                  </div>
                </div>
                <div class="form-row">
                  <div class="form-group">
                    <label>What I pay / mo ($)</label>
                    <input name="min_payment" class="input-money" type="number" min="0" step="0.01" value="${c.min_payment || 0}" />
                  </div>
                  <div class="form-group">
                    <label>Due date</label>
                    <input name="due_date" type="date" value="${dueVal}" />
                  </div>
                </div>
                <button class="btn btn-primary btn-sm" type="submit">Save card</button>
                <button class="btn btn-ghost btn-sm" type="button" data-card-edit-cancel="${c.id}">Cancel</button>
                <button class="btn btn-danger btn-sm" type="button" data-card-del="${c.id}">Delete card</button>
                <span class="form-hint" data-card-edit-msg></span>
              </form>
            </div>`;
          })
          .join("");
        list.querySelectorAll("[data-card-min]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            btn.disabled = true;
            try {
              const res = await api(`/api/cards/${btn.dataset.cardMin}/min-to-calendar`, {
                method: "POST",
              });
              if (!res.on_calendar && res.created === false && /no minimum payment/i.test(res.message || "")) {
                alert(res.message);
                btn.disabled = false;
                return;
              }
              btn.classList.remove("btn-outline");
              btn.classList.add("btn-success", "btn-cal-on");
              btn.setAttribute("aria-pressed", "true");
              btn.title = "This minimum payment is already on the calendar. Click to update the amount.";
              btn.textContent = "✓ On calendar";
              alert(res.message || "Added to calendar.");
              await refreshCards();
              await refreshDashboard().catch(() => {});
            } catch (ex) {
              btn.disabled = false;
              alert(ex.message);
            }
          });
        });
        list.querySelectorAll("[data-go-debts]").forEach((btn) => {
          btn.addEventListener("click", () => setView("debts"));
        });
        list.querySelectorAll("[data-card-edit]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const form = list.querySelector(`[data-card-form="${btn.dataset.cardEdit}"]`);
            if (form) form.hidden = !form.hidden;
          });
        });
        list.querySelectorAll("[data-card-edit-cancel]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const form = list.querySelector(`[data-card-form="${btn.dataset.cardEditCancel}"]`);
            if (form) form.hidden = true;
          });
        });
        list.querySelectorAll("[data-card-form]").forEach((form) => {
          form.addEventListener("submit", async (e) => {
            e.preventDefault();
            const id = form.dataset.cardForm;
            const msg = form.querySelector("[data-card-edit-msg]");
            const fd = new FormData(form);
            const due = (fd.get("due_date") || "").toString().trim();
            try {
              await api(`/api/debts/${id}`, {
                method: "PATCH",
                json: {
                  name: String(fd.get("name") || "").trim(),
                  last4: String(fd.get("last4") || "").trim(),
                  balance: parseFloat(fd.get("balance")) || 0,
                  apr: parseFloat(fd.get("apr")) || 0,
                  min_payment: parseFloat(fd.get("min_payment")) || 0,
                  due_date: due || null,
                },
              });
              if (msg) msg.textContent = "Saved. Debt plan and calendar min bill updated.";
              await refreshCards();
              await refreshDebts().catch(() => {});
              await refreshDashboard().catch(() => {});
            } catch (ex) {
              if (msg) msg.textContent = ex.message;
            }
          });
        });
        list.querySelectorAll("[data-card-del]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            if (!confirm("Delete this card from the tracker? Calendar bills are not auto-deleted.")) return;
            await api(`/api/debts/${btn.dataset.cardDel}`, { method: "DELETE" });
            await refreshCards();
            await refreshDebts().catch(() => {});
          });
        });
      }
    }
    const recBox = $("#cards-recurring");
    if (recBox) {
      state.cardRecurring = data.recurring || [];
      renderCardRecurring();
    }
  }

  function renderCardRecurring() {
    const recBox = $("#cards-recurring");
    if (!recBox) return;
    const rec = state.cardRecurring || [];
    if (!rec.length) {
      recBox.innerHTML = `<div class="empty"><h3>No repeating card charges spotted yet</h3><p>After a couple of statements, Apple, Netflix, and similar names show up here.</p></div>`;
      return;
    }
    const q = (state.cardRecurringQ || "").trim().toLowerCase();
    const kind = state.cardRecurringKind || "active";
    const filtered = rec.filter((r) => {
      if (kind === "active" && r.hidden) return false;
      if (kind === "hidden" && !r.hidden) return false;
      if (kind === "subs" && !r.looks_like_subscription) return false;
      if (kind === "months" && !(r.months >= 2)) return false;
      if (kind === "calendar" && !r.on_calendar) return false;
      if (q) {
        const blob = `${r.merchant} ${r.card_name || ""} ${r.last_description || ""}`.toLowerCase();
        if (!blob.includes(q)) return false;
      }
      return true;
    });
    recBox.innerHTML = `<h2>Possible recurring charges</h2>
      <p class="lead">From card statements. Hide grocery noise. Put real subscriptions on the calendar.</p>
      <div class="form-row" style="margin-bottom:0.75rem;max-width:720px">
        <div class="form-group">
          <label for="card-rec-q">Filter</label>
          <input id="card-rec-q" type="search" placeholder="Amazon, Apple…" value="${escapeAttr(state.cardRecurringQ || "")}" />
        </div>
        <div class="form-group">
          <label for="card-rec-kind">Show</label>
          <select id="card-rec-kind">
            <option value="active" ${kind === "active" ? "selected" : ""}>Active (not hidden)</option>
            <option value="subs" ${kind === "subs" ? "selected" : ""}>Looks like a subscription</option>
            <option value="months" ${kind === "months" ? "selected" : ""}>Seen in 2+ months</option>
            <option value="calendar" ${kind === "calendar" ? "selected" : ""}>On the calendar</option>
            <option value="hidden" ${kind === "hidden" ? "selected" : ""}>Hidden / not a charge</option>
            <option value="all" ${kind === "all" ? "selected" : ""}>All</option>
          </select>
        </div>
      </div>
      <div class="table-wrap"><table class="data"><thead><tr>
        <th>Merchant</th><th>Card</th><th>Times</th><th class="num">Typical</th><th>Last seen</th><th></th>
      </tr></thead><tbody>
      ${
        filtered.length
          ? filtered
              .map((r) => {
                const tag = r.looks_like_subscription
                  ? `<span class="chip chip-warning">Looks like a sub</span>`
                  : "";
                const onCal = r.on_calendar
                  ? `<span class="chip chip-success">On calendar</span>`
                  : "";
                const hidden = r.hidden ? `<span class="text-muted">Hidden</span>` : "";
                let actions = "";
                if (!isViewer()) {
                  if (!r.on_calendar && !r.hidden) {
                    actions += `<button class="btn btn-outline btn-sm" type="button" data-rec-cal="${escapeAttr(r.merchant)}" data-amt="${r.typical_amount}">Put on calendar</button> `;
                  }
                  if (r.on_calendar) {
                    actions += `<button class="btn btn-ghost btn-sm" type="button" data-rec-uncal="${escapeAttr(r.merchant)}">Remove from calendar</button> `;
                  }
                  if (r.hidden) {
                    actions += `<button class="btn btn-ghost btn-sm" type="button" data-rec-watch="${escapeAttr(r.key || r.merchant)}">Show again</button>`;
                  } else {
                    actions += `<button class="btn btn-ghost btn-sm" type="button" data-rec-hide="${escapeAttr(r.key || r.merchant)}">Not a charge</button>`;
                  }
                }
                return `<tr>
                <td>${escapeHtml(r.merchant)} ${tag} ${onCal} ${hidden}</td>
                <td>${escapeHtml(r.card_name || "")}</td>
                <td>${r.count} / ${r.months} mo</td>
                <td class="num">${money(r.typical_amount)}</td>
                <td>${r.last_date || "—"}</td>
                <td class="day-actions">${actions}</td>
              </tr>`;
              })
              .join("")
          : `<tr><td colspan="6" class="text-muted">Nothing matches this filter.</td></tr>`
      }
      </tbody></table></div>`;
    const qEl = $("#card-rec-q");
    const kEl = $("#card-rec-kind");
    if (qEl) {
      qEl.addEventListener("input", () => {
        state.cardRecurringQ = qEl.value;
        renderCardRecurring();
        const again = $("#card-rec-q");
        if (again) {
          again.focus();
          const v = again.value;
          again.setSelectionRange(v.length, v.length);
        }
      });
    }
    if (kEl) {
      kEl.addEventListener("change", () => {
        state.cardRecurringKind = kEl.value;
        renderCardRecurring();
      });
    }
    recBox.querySelectorAll("[data-rec-cal]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const res = await api(
            `/api/cards/recurring/to-calendar?merchant=${encodeURIComponent(btn.dataset.recCal)}&amount=${encodeURIComponent(btn.dataset.amt)}&year=${state.year}&month=${state.month}`,
            { method: "POST" }
          );
          alert(res.message || "Added.");
          await refreshCards();
          await refreshDashboard().catch(() => {});
          await refreshSubs().catch(() => {});
        } catch (ex) {
          alert(ex.message);
        }
      });
    });
    recBox.querySelectorAll("[data-rec-uncal]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await api(
          `/api/cards/recurring/remove-calendar?merchant=${encodeURIComponent(btn.dataset.recUncal)}`,
          { method: "POST" }
        );
        await refreshCards();
        await refreshDashboard().catch(() => {});
      });
    });
    recBox.querySelectorAll("[data-rec-hide]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await api(
          `/api/cards/recurring/mark?key=${encodeURIComponent(btn.dataset.recHide)}&status=ignore`,
          { method: "POST" }
        );
        await refreshCards();
      });
    });
    recBox.querySelectorAll("[data-rec-watch]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await api(
          `/api/cards/recurring/mark?key=${encodeURIComponent(btn.dataset.recWatch)}&status=watch`,
          { method: "POST" }
        );
        await refreshCards();
      });
    });
  }

  function renderCardPreview(data) {
    state.cardPreview = data;
    const box = $("#card-preview-box");
    const stats = $("#card-preview-stats");
    const tbody = $("#card-preview-txns tbody");
    if (!box) return;
    box.style.display = "block";
    const s = data.summary || {};
    const match = data.matched_debt_name
      ? `Will update <strong>${escapeHtml(data.matched_debt_name)}</strong>. Edit APR and auto-pay below before you save.`
      : "Will create a new card in Debt plan. Edit APR and auto-pay below if the PDF left them blank.";
    const matchEl = $("#card-preview-match");
    if (matchEl) matchEl.innerHTML = match;
    if (stats) {
      stats.innerHTML = `
        <div class="stat"><div class="stat-label">From PDF</div><div class="stat-value">${escapeHtml(s.card_name || "Card")}${s.last4 ? " …" + escapeHtml(s.last4) : ""}</div><div class="stat-hint">${(data.transactions || []).length} charge${(data.transactions || []).length === 1 ? "" : "s"}</div></div>
        <div class="stat"><div class="stat-label">Statement min</div><div class="stat-value">${s.min_payment != null ? money(s.min_payment) : "—"}</div><div class="stat-hint">${s.due_date ? "Due " + s.due_date : "Edit due date below"}</div></div>
        <div class="stat"><div class="stat-label">PDF APR</div><div class="stat-value">${s.apr != null ? Number(s.apr).toFixed(2) + "%" : "Not found"}</div><div class="stat-hint">${s.apr != null ? "You can still change it" : "Type it from the statement"}</div></div>
        <div class="stat"><div class="stat-label">Interest charged</div><div class="stat-value">${s.interest_charged != null ? money(s.interest_charged) : "—"}</div><div class="stat-hint">This statement</div></div>`;
    }
    const stmtMin = s.min_payment != null ? Number(s.min_payment) : Number(data.matched_min_payment) || 0;
    const aprVal =
      s.apr != null && Number(s.apr) > 0
        ? Number(s.apr)
        : Number(data.matched_apr) > 0
          ? Number(data.matched_apr)
          : "";
    const payDefault =
      Number(data.matched_min_payment) > stmtMin
        ? Number(data.matched_min_payment)
        : stmtMin;
    if ($("#card-edit-balance")) {
      $("#card-edit-balance").value =
        s.new_balance != null && s.new_balance !== "" ? Number(s.new_balance) : "";
    }
    if ($("#card-edit-apr")) $("#card-edit-apr").value = aprVal;
    if ($("#card-edit-stmt-min")) $("#card-edit-stmt-min").value = stmtMin || "";
    if ($("#card-edit-pay")) $("#card-edit-pay").value = payDefault || "";
    if ($("#card-edit-due")) $("#card-edit-due").value = s.due_date || "";
    const minHint = $("#card-stmt-min-hint");
    if (minHint) {
      minHint.textContent = stmtMin
        ? `PDF minimum ${money(stmtMin)} — auto-pay can be higher`
        : "Type the statement minimum if it was blank";
    }
    if (tbody) {
      const rows = data.transactions || [];
      tbody.innerHTML = rows.length
        ? rows
            .map(
              (t) => `<tr>
                <td>${t.date || "—"}</td>
                <td>${escapeHtml(t.description)}</td>
                <td class="num ${t.is_credit ? "positive" : "negative"}">${t.is_credit ? "+" : "−"}${money(t.amount)}</td>
                <td>${t.is_credit ? "Payment / credit" : escapeHtml(t.category || "")}</td>
              </tr>`
            )
            .join("")
        : `<tr><td colspan="4" class="text-muted">No individual charges parsed — totals above can still be saved.</td></tr>`;
    }
  }

  function hideCardPreviewPanels() {
    const single = $("#card-preview-box");
    const batch = $("#card-batch-box");
    if (single) single.style.display = "none";
    if (batch) batch.style.display = "none";
  }

  function cardBatchSortDate(row) {
    const s = (row && row.data && row.data.summary) || {};
    return s.statement_date || s.due_date || "";
  }

  function cardBatchGroupKey(row) {
    const s = (row && row.data && row.data.summary) || {};
    const last4 = String(s.last4 || "").trim().slice(-4);
    if (last4) return `last4:${last4}`;
    if (row && row.data && row.data.matched_debt_id) return `debt:${row.data.matched_debt_id}`;
    return `name:${String(s.card_name || row.filename || "").trim().toLowerCase()}`;
  }

  function orderCardBatchForApply(rows) {
    const grouped = new Map();
    const order = [];
    rows.forEach((row, idx) => {
      const key = cardBatchGroupKey(row);
      if (!grouped.has(key)) {
        grouped.set(key, []);
        order.push(key);
      }
      grouped.get(key).push({ row, idx, date: cardBatchSortDate(row) || "0000-00-00" });
    });
    const out = [];
    order.forEach((key) => {
      grouped
        .get(key)
        .sort((a, b) => (a.date === b.date ? a.idx - b.idx : a.date < b.date ? -1 : 1))
        .forEach((item) => out.push(item.row));
    });
    return out;
  }

  function batchMoneyInput(idx, field, value, missing) {
    const shown = value != null && value !== "" ? Number(value) : "";
    const hint = missing ? ' placeholder="Needed"' : "";
    return `<input class="input-money" type="number" min="0" step="0.01" data-batch-idx="${idx}" data-batch-field="${escapeAttr(field)}" value="${shown === "" ? "" : escapeAttr(shown)}"${hint} />`;
  }

  function renderCardBatch(rows) {
    state.cardPreview = null;
    state.cardBatch = rows || [];
    const single = $("#card-preview-box");
    const box = $("#card-batch-box");
    const tbody = $("#card-batch-table tbody");
    if (single) single.style.display = "none";
    if (!box || !tbody) return;
    box.style.display = "block";
    tbody.innerHTML = state.cardBatch
      .map((row, idx) => {
        if (!row.ok) {
          return `<tr>
            <td></td>
            <td>${escapeHtml(row.filename || "statement.pdf")}</td>
            <td colspan="8" class="batch-error">${escapeHtml(row.error || "Could not read this PDF")}</td>
          </tr>`;
        }
        const data = row.data || {};
        const s = data.summary || {};
        const cardLabel = `${s.card_name || "Card"}${s.last4 ? " …" + s.last4 : ""}`;
        const balMissing = s.new_balance == null || s.new_balance === "";
        const minMissing = s.min_payment == null || s.min_payment === "";
        const aprMissing = s.apr == null || s.apr === "";
        const aprVal =
          s.apr != null && Number(s.apr) > 0
            ? Number(s.apr)
            : Number(data.matched_apr) > 0
              ? Number(data.matched_apr)
              : "";
        const minVal =
          s.min_payment != null
            ? Number(s.min_payment)
            : Number(data.matched_min_payment) || "";
        return `<tr>
          <td><input type="checkbox" data-batch-include="${idx}" ${row.include === false ? "" : "checked"} /></td>
          <td>${escapeHtml(row.filename || data.filename || "statement.pdf")}</td>
          <td>${escapeHtml(cardLabel)}</td>
          <td>${escapeHtml(s.statement_date || "—")}</td>
          <td class="num">${balMissing ? batchMoneyInput(idx, "new_balance", s.new_balance, true) : batchMoneyInput(idx, "new_balance", s.new_balance, false)}</td>
          <td class="num">${minMissing ? batchMoneyInput(idx, "min_payment", minVal, true) : batchMoneyInput(idx, "min_payment", minVal, false)}</td>
          <td>${escapeHtml(s.due_date || "—")}</td>
          <td class="num">${aprMissing ? batchMoneyInput(idx, "apr", aprVal, true) : escapeHtml(aprVal !== "" ? Number(aprVal).toFixed(2) + "%" : "—")}${aprMissing ? "" : `<input type="hidden" data-batch-idx="${idx}" data-batch-field="apr" value="${escapeAttr(aprVal)}" />`}</td>
          <td class="num">${s.interest_charged != null ? money(s.interest_charged) : "—"}</td>
          <td class="num">${(data.transactions || []).length}</td>
        </tr>`;
      })
      .join("");
  }

  function readCardBatchEdits() {
    $$("#card-batch-table [data-batch-field]").forEach((el) => {
      const idx = Number(el.dataset.batchIdx);
      const field = el.dataset.batchField;
      const row = state.cardBatch[idx];
      if (!row || !row.ok) return;
      row.edits = row.edits || {};
      const num = parseFloat(el.value);
      row.edits[field] = Number.isFinite(num) ? num : null;
    });
    $$("#card-batch-table [data-batch-include]").forEach((el) => {
      const idx = Number(el.dataset.batchInclude);
      const row = state.cardBatch[idx];
      if (row) row.include = !!el.checked;
    });
  }

  async function previewOneCardPdf(file) {
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch("/api/cards/preview", {
      method: "POST",
      headers: csrfHeaders(),
      credentials: "include",
      body: fd,
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      throw new Error(j.detail || "Could not read PDF");
    }
    const data = await res.json();
    const s = data.summary || {};
    const hasData =
      (data.transactions || []).length > 0 ||
      s.last4 ||
      s.new_balance != null ||
      s.min_payment != null ||
      s.due_date ||
      s.statement_date ||
      s.apr != null ||
      s.interest_charged != null;
    if (!hasData) {
      throw new Error("Could not read this as a credit-card statement");
    }
    return data;
  }

  // ── Debts ───────────────────────────────────────────────────

  let spendCatChart = null;
  let spendCardChart = null;

  const SPEND_MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  function formatSpendMonth(ym) {
    const raw = String(ym || "");
    const m = raw.match(/^(\d{4})-(\d{2})$/);
    if (!m) return raw;
    const idx = Number(m[2]) - 1;
    return `${SPEND_MONTH_NAMES[idx] || m[2]} ${m[1]}`;
  }

  function fillSpendMonthSelect(data) {
    const sel = $("#spend-month");
    if (!sel) return;
    const months = Array.isArray(data && data.available_months) ? data.available_months : [];
    const selected = (data && data.selected_month) || state.spendMonth || "all";
    const options = [`<option value="all">All months</option>`].concat(
      months.map((ym) => `<option value="${escapeAttr(ym)}">${escapeHtml(formatSpendMonth(ym))}</option>`)
    );
    sel.innerHTML = options.join("");
    sel.value = selected === "all" || months.includes(selected) ? selected : months[0] || "all";
  }

  async function refreshSpend() {
    if (state.spendMonth == null) {
      const probe = await api("/api/cards/spend?month=all");
      const latest = (probe.available_months || [])[0];
      state.spendMonth = latest || "all";
    }
    const month = state.spendMonth || "all";
    const data = await api(`/api/cards/spend?month=${encodeURIComponent(month)}`);
    state.spendData = data;
    state.spendMonth = data.selected_month || month;
    fillSpendMonthSelect(data);
    renderSpendView();
  }

  function spendTabBadges(it) {
    if (!it) return "";
    if (it.source === "checking") return ` <span class="chip chip-actual">checking</span>`;
    const card = it.card_name ? escapeHtml(it.card_name) : "card";
    return ` <span class="chip chip-info">${card}</span>`;
  }

  function toggleSpendTabCat(cat) {
    if (!cat) return;
    state.spendCatFilter = state.spendCatFilter === cat ? "" : cat;
    renderSpendView();
  }

  function closeSpendTabDrill() {
    if (!state.spendCatFilter) return;
    state.spendCatFilter = "";
    if ($("#view-spend") && $("#view-spend").classList.contains("active")) renderSpendView();
  }

  function renderSpendTabDetail(cat, data) {
    const box = $("#spend-tab-detail");
    if (!box) return;
    const totalSpend = Number(data.total || 0);
    let rows = (data.items || []).filter((it) => (it.category || "Other") === cat);
    const total = rows.reduce((s, r) => s + Number(r.amount || 0), 0);
    const grouped = !!state.spendGroup;
    if (grouped) rows = groupSpendRows(rows, "description", "date");
    rows = sortSpendRows(rows, state.spendSort, "date");
    const sort = state.spendSort || "amount";
    const itemCount = grouped ? rows.reduce((s, r) => s + r.count, 0) : rows.length;
    box.hidden = false;
    box.innerHTML = `
      <div class="spend-drill-head">
        <button class="btn btn-outline btn-sm" type="button" id="btn-spend-tab-back">← All categories</button>
        <div class="spend-drill-crumb"><span class="text-muted">Spend</span><span aria-hidden="true">/</span><strong>${escapeHtml(cat)}</strong></div>
      </div>
      <div class="spend-drill-stats">
        <div><span class="stat-label">Total</span><strong>${money(total)}</strong></div>
        <div><span class="stat-label">Items</span><strong>${itemCount}</strong></div>
        <div><span class="stat-label">Of spend</span><strong>${spendPct(total, totalSpend)}%</strong></div>
      </div>
      <div class="spend-drill-tools">
        <button type="button" class="btn btn-ghost btn-sm${sort === "amount" ? " is-active" : ""}" data-spend-tab-sort="amount">Highest amount</button>
        <button type="button" class="btn btn-ghost btn-sm${sort === "date" ? " is-active" : ""}" data-spend-tab-sort="date">Date</button>
        <button type="button" class="btn btn-ghost btn-sm${grouped ? " is-active" : ""}" id="btn-spend-tab-group">${grouped ? "Ungroup payees" : "Group payees"}</button>
      </div>
      ${
        rows.length
          ? `<div class="spend-cat-detail-scroll"><div class="table-wrap" style="border:none"><table class="data">
              <thead><tr><th>Date</th><th>Merchant</th><th class="num">Amount</th><th class="num">Share</th></tr></thead>
              <tbody>${rows
                .map((r) => {
                  const day = grouped ? r.date : r.date;
                  const label = grouped
                    ? `${escapeHtml(r.name)} <span class="chip chip-brand">${r.count}×</span>`
                    : `${escapeHtml(r.description || r.name || "")}${spendTabBadges(r)}`;
                  return `<tr>
                    <td>${escapeHtml(String(day || "").slice(5) || "—")}</td>
                    <td><span class="spend-item-name">${label}</span></td>
                    <td class="num">${money(r.amount)}</td>
                    <td class="num">${spendPct(r.amount, total)}%</td>
                  </tr>`;
                })
                .join("")}</tbody>
            </table></div></div>`
          : `<p class="form-hint">No charges in ${escapeHtml(cat)}.</p>`
      }`;
    box.querySelectorAll("[data-spend-tab-sort]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.spendSort = btn.dataset.spendTabSort;
        renderSpendView();
      });
    });
    const groupBtn = $("#btn-spend-tab-group");
    if (groupBtn) {
      groupBtn.addEventListener("click", () => {
        state.spendGroup = !state.spendGroup;
        renderSpendView();
      });
    }
    const backBtn = $("#btn-spend-tab-back");
    if (backBtn) backBtn.addEventListener("click", closeSpendTabDrill);
  }

  function renderSpendView() {
    const data = state.spendData || {};
    const filter = (state.spendCatFilter || "").trim();
    const sum = $("#spend-summary");
    if (sum) {
      sum.innerHTML = `
        <div class="stat"><div class="stat-label">Card spend</div><div class="stat-value negative">${money(data.total || 0)}</div><div class="stat-hint">${data.count || 0} charges · payments left out</div></div>
        <div class="stat"><div class="stat-label">Dining / coffee</div><div class="stat-value">${money(data.dining_total || 0)}</div><div class="stat-hint">${data.dining_count || 0} charges across all cards</div></div>
        <div class="stat"><div class="stat-label">Cards in mix</div><div class="stat-value">${(data.by_card || []).length}</div><div class="stat-hint">From uploaded statements</div></div>`;
    }
    const catBody = $("#spend-cat-table tbody");
    if (catBody) {
      const rows = data.by_category || [];
      catBody.innerHTML = rows.length
        ? rows
            .map(
              (c) => `<tr data-spend-cat="${escapeAttr(c.category)}" role="button" class="${filter === c.category ? "row-paid" : ""}">
                <td>${escapeHtml(c.category)}</td>
                <td class="num">${c.count}</td>
                <td class="num">${money(c.amount)}</td>
                <td class="num">${c.pct}%</td>
              </tr>`
            )
            .join("")
        : `<tr><td colspan="4" class="text-muted">Upload card PDFs under Cards first.</td></tr>`;
      catBody.querySelectorAll("[data-spend-cat]").forEach((tr) => {
        tr.addEventListener("click", () => toggleSpendTabCat(tr.dataset.spendCat));
      });
    }
    const cardBody = $("#spend-card-table tbody");
    if (cardBody) {
      const rows = data.by_card || [];
      cardBody.innerHTML = rows.length
        ? rows
            .map(
              (c) => `<tr>
                <td>${escapeHtml(c.name)}${c.last4 ? ` …${escapeHtml(c.last4)}` : ""}</td>
                <td class="num">${c.count}</td>
                <td class="num">${money(c.amount)}</td>
                <td class="num">${c.pct}%</td>
              </tr>`
            )
            .join("")
        : `<tr><td colspan="4" class="text-muted">No card charges yet.</td></tr>`;
    }
    const merchBody = $("#spend-merch-table tbody");
    if (merchBody) {
      let rows = data.merchants || [];
      if (filter) rows = rows.filter((m) => m.category === filter);
      merchBody.innerHTML = rows.length
        ? rows
            .map(
              (m) => `<tr>
                <td>${escapeHtml(m.merchant)}</td>
                <td>${escapeHtml(m.category)}</td>
                <td>${escapeHtml((m.cards || []).join(", "))}</td>
                <td class="num">${m.count}</td>
                <td class="num">${money(m.amount)}</td>
              </tr>`
            )
            .join("")
        : `<tr><td colspan="5" class="text-muted">${filter ? `No merchants in ${escapeHtml(filter)}.` : "No merchants yet."}</td></tr>`;
    }
    let filterBar = $("#spend-filter-bar");
    if (!filterBar) {
      const host = $("#spend-cat-table");
      if (host && host.parentElement) {
        filterBar = document.createElement("p");
        filterBar.id = "spend-filter-bar";
        filterBar.className = "form-hint";
        host.parentElement.insertBefore(filterBar, host);
      }
    }
    if (filterBar) {
      filterBar.innerHTML = filter
        ? `Showing <strong>${escapeHtml(filter)}</strong>. <button type="button" class="btn btn-ghost btn-sm" id="btn-spend-clear">← All categories</button>`
        : "Tap a category (or a pie slice) to see the charges.";
      const clr = $("#btn-spend-clear");
      if (clr) {
        clr.addEventListener("click", closeSpendTabDrill);
      }
    }
    const catLabels = (data.by_category || []).map((c) => c.category);
    const catVals = (data.by_category || []).map((c) => c.amount);
    renderSpendLegend($("#spend-tab-legend"), catLabels, catVals, filter, "data-spend-tab-cat");
    const tabLegend = $("#spend-tab-legend");
    if (tabLegend) {
      tabLegend.querySelectorAll("[data-spend-tab-cat]").forEach((btn) => {
        btn.addEventListener("click", () => toggleSpendTabCat(btn.dataset.spendTabCat));
      });
    }
    const catCard = $("#spend-cat-card");
    if (catCard) catCard.classList.toggle("is-drilling", !!filter);
    const tabHint = $("#spend-tab-hint");
    if (tabHint) tabHint.hidden = !!filter;
    if (filter) renderSpendTabDetail(filter, data);
    else {
      const detail = $("#spend-tab-detail");
      if (detail) {
        detail.hidden = true;
        detail.innerHTML = "";
      }
    }
    if (typeof Chart !== "undefined") {
      const cardLabels = (data.by_card || []).map((c) => c.name);
      const cardVals = (data.by_card || []).map((c) => c.amount);
      const catEl = document.getElementById("chart-spend-cat");
      const cardEl = document.getElementById("chart-spend-card");
      if (spendCatChart) spendCatChart.destroy();
      if (spendCardChart) spendCardChart.destroy();
      spendCatChart = null;
      spendCardChart = null;
      if (catEl && catLabels.length) {
        spendCatChart = new Chart(catEl, {
          type: "doughnut",
          data: {
            labels: catLabels,
            datasets: [
              {
                data: catVals,
                backgroundColor: spendSliceColors(catLabels, filter),
                offset: spendSliceOffset(catLabels, filter),
                borderWidth: 0,
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: "62%",
            onClick: (_evt, els, chart) => {
              const i = els && els[0] && els[0].index;
              if (i == null) return;
              window.setTimeout(() => toggleSpendTabCat(chart.data.labels[i]), 0);
            },
            plugins: { legend: { display: false } },
          },
        });
      }
      if (cardEl && cardLabels.length) {
        spendCardChart = new Chart(cardEl, {
          type: "doughnut",
          data: {
            labels: cardLabels,
            datasets: [
              {
                data: cardVals,
                backgroundColor: cardLabels.map((_, i) => SPEND_COLORS[i % SPEND_COLORS.length]),
                borderWidth: 0,
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: "62%",
            plugins: { legend: { position: "bottom", labels: { color: "#8b949e", boxWidth: 12 } } },
          },
        });
      }
    }
  }

  async function refreshDebts() {
    const [debts, hh] = await Promise.all([
      api("/api/debts"),
      api("/api/household").catch(() => state.household),
    ]);
    if (hh) state.household = hh;
    const hint = $("#debt-profile-hint");
    if (hint) {
      const age = hh && hh.primary_age;
      const st = hh && (hh.state || "").trim();
      if (!age || !st) {
        hint.style.display = "block";
        hint.innerHTML =
          `Add <strong>age</strong> and <strong>US state</strong> under Household. ` +
          `Debt payoff and later benefits tips work better with that context ` +
          `(stays on this PC — not tax advice). ` +
          `<button type="button" class="btn btn-outline btn-sm" id="debt-go-profile" style="margin-left:0.5rem">Open Household</button>`;
        const go = $("#debt-go-profile");
        if (go) go.addEventListener("click", () => setView("settings"));
      } else {
        hint.style.display = "none";
        hint.innerHTML = "";
      }
    }
    const tbody = $("#debts-table tbody");
    if (!debts.length) {
      tbody.innerHTML = `<tr><td colspan="5" class="text-muted">No debts listed — add cards or loans above to build a plan.</td></tr>`;
    } else {
      tbody.innerHTML = debts
        .map(
          (d) => `<tr>
          <td>${escapeHtml(d.name)}${d.last4 ? ` <span class="text-muted">…${escapeHtml(d.last4)}</span>` : ""}</td>
          <td class="num">${money(d.balance)}</td>
          <td class="num">${Number(d.apr).toFixed(2)}%</td>
          <td class="num">${money(d.min_payment)}</td>
          <td>${isViewer() ? "" : `<button class="btn btn-ghost btn-sm" type="button" data-debt-del="${d.id}">Delete</button>`}</td>
        </tr>`
        )
        .join("");
      tbody.querySelectorAll("[data-debt-del]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          if (!confirm("Remove this debt?")) return;
          await api(`/api/debts/${btn.dataset.debtDel}`, { method: "DELETE" });
          await refreshDebts();
        });
      });
    }
    await renderDebtPresets();
  }

  async function renderDebtPresets() {
    const el = $("#debt-presets");
    if (!el) return;
    let data;
    try {
      data = await api("/api/debts/plans");
    } catch (_) {
      el.innerHTML = "";
      return;
    }
    const plans = data.plans || [];
    state.debtSurplus = data.monthly_surplus || null;
    syncDebtSurplusUi();
    if (!plans.length) {
      el.innerHTML = "";
      return;
    }
    el.innerHTML = `<h2 style="margin:0 0 0.65rem">Ready-made plans</h2>
      <p class="lead">Same cards, different extra amounts. Extra is on top of all minimums. Pick what fits now; you can switch when pay is steadier. Tap a plan for the month-by-month.</p>
      <div class="plan-presets">
        ${plans
          .map((p) => {
            const order = (p.payoff_order || []).map(escapeHtml).join(" → ") || "—";
            const monthsLabel = p.paid_off === false ? "Not paid off" : `${p.months} mo`;
            return `<button type="button" class="plan-preset" data-plan-id="${escapeAttr(p.id)}" data-strategy="${escapeAttr(p.strategy)}" data-extra="${p.extra_monthly}">
              <div class="section-label">${escapeHtml(p.title)}</div>
              <div class="plan-preset-free">${escapeHtml(p.debt_free_label)}</div>
              <div class="text-secondary" style="font-size:0.82rem;margin-top:0.35rem">${monthsLabel} · interest ${money(p.total_interest)}</div>
              <p class="form-hint" style="margin:0.45rem 0 0">${escapeHtml(p.blurb)}</p>
              <div class="text-muted" style="font-size:0.75rem;margin-top:0.4rem">First paid off: ${escapeHtml(p.first_paid_off || order)}</div>
            </button>`;
          })
          .join("")}
      </div>`;
    el.querySelectorAll("[data-plan-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if ($("#plan-strategy")) $("#plan-strategy").value = btn.dataset.strategy;
        setDebtExtra(btn.dataset.extra);
        runDebtPlan();
      });
    });
  }

  function setDebtExtra(value) {
    const extra = Math.max(parseFloat(value) || 0, 0);
    const input = $("#plan-extra");
    const slider = $("#plan-extra-slider");
    if (input) input.value = extra.toFixed(2).replace(/\.00$/, "");
    if (slider) {
      const max = Math.max(parseFloat(slider.max) || 1000, extra, 1000);
      slider.max = String(Math.ceil(max / 10) * 10);
      slider.value = String(Math.min(extra, parseFloat(slider.max)));
    }
  }

  function syncDebtSurplusUi() {
    const surplus = state.debtSurplus || {};
    const btn = $("#btn-use-surplus");
    const hint = $("#plan-extra-hint");
    const slider = $("#plan-extra-slider");
    const leftover = Number(surplus.extra_available);
    const rawSurplus = Number(surplus.monthly_surplus);
    const usable = surplus.available && Number.isFinite(leftover) ? leftover : rawSurplus;
    if (btn) {
      if (surplus.available && usable > 0) {
        btn.hidden = false;
        btn.textContent = `Use monthly surplus (${money(usable)})`;
        btn.dataset.extraPick = String(Math.round(usable * 100) / 100);
      } else {
        btn.hidden = true;
      }
    }
    if (hint) {
      if (surplus.available) {
        hint.textContent =
          `On top of all minimums. Income ${money(surplus.monthly_income)} − recurring bills ${money(surplus.monthly_recurring_bills)}` +
          (surplus.monthly_debt_minimums
            ? ` − debt mins ${money(surplus.monthly_debt_minimums)} = ${money(surplus.extra_available)} left for extra.`
            : ` = ${money(surplus.monthly_surplus)} surplus.`);
      } else {
        hint.textContent = "On top of all minimums combined";
      }
    }
    if (slider && usable > 0) {
      slider.max = String(Math.max(1000, Math.ceil(usable / 10) * 10));
    }
  }

  function compareCard(key, label, row, selected) {
    const paid = row && row.paid_off !== false && row.months != null;
    const saved = row && row.interest_saved_vs_minimums;
    const savedText =
      saved == null
        ? "—"
        : saved > 0
          ? money(saved)
          : saved < 0
            ? `−${money(Math.abs(saved))}`
            : money(0);
    return `<div class="card ${selected ? "card-featured" : ""}" data-compare-strategy="${escapeAttr(key)}">
      <div class="section-label">${escapeHtml(label)}</div>
      <div class="text-primary" style="font-weight:700">${escapeHtml((row && row.debt_free_label) || "—")}</div>
      <div class="text-secondary" style="font-size:0.85rem;margin-top:0.35rem">${paid ? `${row.months} mo to debt-free` : "Not paid off"}</div>
      <div class="text-secondary" style="font-size:0.85rem;margin-top:0.2rem">Interest ${money((row && row.total_interest) || 0)}</div>
      <div class="text-secondary" style="font-size:0.85rem;margin-top:0.2rem">Saved vs mins ${savedText}</div>
      <div class="text-muted" style="font-size:0.75rem;margin-top:0.35rem">First paid off: ${escapeHtml((row && row.first_paid_off) || "—")}</div>
    </div>`;
  }

  async function runDebtPlan() {
    const msg = $("#plan-msg");
    const box = $("#plan-results");
    msg.textContent = "Calculating…";
    try {
      const strategy = $("#plan-strategy").value;
      const extraMonthly = strategy === "minimums" ? 0 : parseFloat($("#plan-extra").value) || 0;
      const plan = await api("/api/debts/plan", {
        method: "POST",
        json: {
          strategy,
          extra_monthly: extraMonthly,
        },
      });
      if (plan.monthly_surplus) {
        state.debtSurplus = plan.monthly_surplus;
        syncDebtSurplusUi();
      }
      msg.textContent = "";
      if (!plan.months && !(plan.payoff_order || []).length && !(plan.payoff_sequence || []).length) {
        box.innerHTML = `<div class="empty"><h3>Nothing to plan</h3><p>Add at least one debt with a balance.</p></div>`;
        return;
      }
      const cmp = plan.compare || {};
      const notes = (plan.planning_notes || [])
        .map((n) => `<li>${escapeHtml(n)}</li>`)
        .join("");
      const notesBlock = notes
        ? `<div class="card" style="margin-bottom:1rem;padding:1rem">
            <h3 class="card-title" style="margin:0 0 0.5rem">Age &amp; state context</h3>
            <ul class="planning-notes" style="margin:0;padding-left:1.15rem;color:var(--text-secondary);font-size:0.88rem;line-height:1.45">${notes}</ul>
          </div>`
        : "";
      const warningBlock = plan.warning
        ? `<div class="alert alert-warning" style="margin-bottom:1rem">${escapeHtml(plan.warning)}</div>`
        : "";
      const sequenceRows = (plan.payoff_sequence || [])
        .map(
          (row) => `<tr>
            <td data-label="#">${row.extra_rank || "—"}</td>
            <td data-label="Debt">${escapeHtml(row.name)}</td>
            <td class="num" data-label="APR">${Number(row.apr || 0).toFixed(2)}%</td>
            <td class="num" data-label="Balance">${money(row.balance)}</td>
            <td data-label="Paid off">${escapeHtml(row.payoff_label || "—")}</td>
          </tr>`
        )
        .join("");
      box.innerHTML = `
        <div class="card" style="margin-bottom:1rem;padding:0.9rem 1rem">${escapeHtml(plan.strategy_blurb)}</div>
        ${warningBlock}
        ${notesBlock}
        <div class="plan-summary">
          <div class="stat"><div class="stat-label">Debt free</div><div class="stat-value" style="font-size:1.25rem;color:var(--brand-light)">${escapeHtml(plan.debt_free_label)}</div><div class="stat-hint">${plan.paid_off === false ? "Needs a higher payment" : `${plan.months} months`}</div></div>
          <div class="stat"><div class="stat-label">Total interest</div><div class="stat-value negative" style="font-size:1.25rem">${money(plan.total_interest)}</div></div>
          <div class="stat"><div class="stat-label">Monthly budget</div><div class="stat-value" style="font-size:1.25rem">${money(plan.monthly_budget)}</div><div class="stat-hint">Mins ${money(plan.total_min_payments)} + extra ${money(plan.extra_monthly)}</div></div>
          <div class="stat"><div class="stat-label">Total paid</div><div class="stat-value" style="font-size:1.25rem">${money(plan.total_paid)}</div></div>
        </div>
        <h3 style="margin-bottom:0.5rem">Payoff sequence</h3>
        <p class="form-hint" style="margin-bottom:0.5rem">${plan.strategy === "minimums" ? "Debts in the order they are projected to hit $0. APR and starting balance are shown with the payoff month." : "Order extra payments go out. APR and starting balance are shown with the projected payoff month."}</p>
        <div class="table-wrap" style="margin-bottom:1rem">
          <table class="data" id="plan-sequence-table">
            <thead><tr><th>#</th><th>Debt</th><th class="num">APR</th><th class="num">Balance</th><th>Paid off</th></tr></thead>
            <tbody>${sequenceRows || `<tr><td colspan="5" class="text-muted">—</td></tr>`}</tbody>
          </table>
        </div>
        <h3 style="margin:1rem 0 0.5rem">Compare strategies (same extra payment)</h3>
        <div class="plan-compare">
          ${compareCard("minimums", "Minimums only", cmp.minimums || {}, plan.strategy === "minimums")}
          ${compareCard("avalanche", "Avalanche", cmp.avalanche || {}, plan.strategy === "avalanche")}
          ${compareCard("snowball", "Snowball", cmp.snowball || {}, plan.strategy === "snowball")}
          ${compareCard("hybrid", "Quick-Win Avalanche", cmp.hybrid || {}, plan.strategy === "hybrid")}
        </div>
        <p class="text-secondary" style="font-size:0.875rem;margin-bottom:0.75rem">${escapeHtml(cmp.recommendation || "")}
          ${cmp.interest_saved_with_avalanche > 0 ? ` Avalanche saves about <strong class="text-primary">${money(cmp.interest_saved_with_avalanche)}</strong> vs snowball.` : ""}
        </p>
        <h3 style="margin-bottom:0.5rem">Month-by-month (first ${Math.min((plan.steps || []).length, 120)})</h3>
        <div class="plan-steps-wrap">
          <table class="data">
            <thead><tr><th>Month</th><th>Payments</th><th>Paid off</th><th class="num">Interest so far</th></tr></thead>
            <tbody>
              ${(plan.steps || [])
                .map((s) => {
                  const pays = Object.entries(s.payments || {})
                    .map(([k, v]) => `${escapeHtml(k)} ${money(v)}`)
                    .join(" · ");
                  const done = (s.paid_off || []).map(escapeHtml).join(", ") || "—";
                  return `<tr>
                    <td>${escapeHtml(s.date_label)}</td>
                    <td style="font-size:0.8rem">${pays || "—"}</td>
                    <td>${done}</td>
                    <td class="num">${money(s.total_interest)}</td>
                  </tr>`;
                })
                .join("")}
            </tbody>
          </table>
        </div>`;
    } catch (ex) {
      msg.textContent = ex.message;
      box.innerHTML = "";
    }
  }

  // ── Investments ─────────────────────────────────────────────

  async function refreshInvestments() {
    const rows = await api("/api/investments");
    const total = rows.reduce((s, r) => s + (r.current_value || 0), 0);
    const monthly = rows.reduce((s, r) => s + (r.monthly_contribution || 0), 0);
    const basis = rows.reduce((s, r) => s + (r.cost_basis || 0), 0);
    const gain = basis > 0 ? total - basis : 0;
    const sum = $("#invest-summary");
    if (sum) {
      sum.innerHTML = `
        <div class="stat"><div class="stat-label">Total value</div><div class="stat-value positive">${money(total)}</div></div>
        <div class="stat"><div class="stat-label">Monthly contributions</div><div class="stat-value">${money(monthly)}</div></div>
        <div class="stat"><div class="stat-label">Gain / loss</div><div class="stat-value ${gain >= 0 ? "positive" : "negative"}">${basis > 0 ? money(gain) : "—"}</div><div class="stat-hint">${basis > 0 ? "vs what you put in" : "Add cost basis to track"}</div></div>
        <div class="stat"><div class="stat-label">Accounts</div><div class="stat-value">${rows.length}</div></div>`;
    }
    const tbody = $("#invest-table tbody");
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="text-muted">No investments yet — add a 401k, IRA, or simple savings bucket above.</td></tr>`;
      return;
    }
    tbody.innerHTML = rows
      .map((r) => {
        const gl =
          r.cost_basis > 0
            ? `<span class="${r.gain_loss >= 0 ? "positive" : "negative"}">${money(r.gain_loss)}${r.gain_loss_pct != null ? ` (${r.gain_loss_pct}%)` : ""}</span>`
            : `<span class="text-muted">—</span>`;
        return `<tr>
          <td>${escapeHtml(r.name)}</td>
          <td><span class="chip chip-info">${escapeHtml(r.account_type)}</span></td>
          <td class="num">${money(r.current_value)}</td>
          <td class="num">${gl}</td>
          <td class="num">${money(r.monthly_contribution)}</td>
          <td class="text-muted">${r.last_updated || "—"}</td>
          <td style="white-space:nowrap">
            ${
              isViewer()
                ? ""
                : `<button class="btn btn-outline btn-sm" type="button" data-inv-upd="${r.id}" data-val="${r.current_value}">Update $</button>
            <button class="btn btn-ghost btn-sm" type="button" data-inv-del="${r.id}">Delete</button>`
            }
          </td>
        </tr>`;
      })
      .join("");

    tbody.querySelectorAll("[data-inv-del]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        if (!confirm("Remove this investment?")) return;
        await api(`/api/investments/${btn.dataset.invDel}`, { method: "DELETE" });
        await refreshInvestments();
      });
    });
    tbody.querySelectorAll("[data-inv-upd]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const v = parseFloat(prompt("New current value?", btn.dataset.val));
        if (Number.isNaN(v) || v < 0) return;
        await api(`/api/investments/${btn.dataset.invUpd}`, {
          method: "PATCH",
          json: { current_value: v },
        });
        await refreshInvestments();
      });
    });
  }

  // ── Settings ────────────────────────────────────────────────

  async function refreshSettings() {
    const [hh, members] = await Promise.all([
      api("/api/household"),
      api("/api/members"),
    ]);
    state.household = hh;
    $("#hh-name").value = hh.name;
    $("#hh-balance").value = hh.starting_balance;
    if ($("#hh-threshold")) {
      $("#hh-threshold").value =
        hh.safety_threshold != null ? hh.safety_threshold : 0;
    }
    if ($("#hh-primary-age")) {
      $("#hh-primary-age").value =
        hh.primary_age != null && hh.primary_age > 0 ? hh.primary_age : "";
    }
    if ($("#hh-partner-age")) {
      $("#hh-partner-age").value =
        hh.partner_age != null && hh.partner_age > 0 ? hh.partner_age : "";
    }
    if ($("#hh-state")) {
      $("#hh-state").value = (hh.state || "").toUpperCase();
    }
    if ($("#hh-idle")) {
      const idle = String(hh.idle_minutes || DEFAULT_IDLE_MIN);
      $("#hh-idle").value = ["10", "20", "30", "60", "120"].includes(idle) ? idle : "30";
    }
    const rescueStatus = $("#rescue-status");
    if (rescueStatus) {
      rescueStatus.textContent = hh.has_recovery_key
        ? "A rescue code is already set. If you lost the paper, make a new one (the old one stops working)."
        : "You do not have a rescue code yet. Make one now and write it down.";
    }
    await refreshBackupStatus();
    const list = $("#members-list");
    const meName = (state.user && (state.user.username || "")).toLowerCase();
    await refreshUpdatePanel();
    if (list) {
      list.innerHTML = members
        .map((m) => {
          const isMe = (m.username || "").toLowerCase() === meName;
          const delBtn = isMe
            ? `<span class="text-muted" style="font-size:0.75rem">you</span>`
            : isViewer()
              ? ""
              : `<button class="btn btn-danger btn-sm" type="button" data-member-del="${m.id}" data-member-name="${escapeAttr(m.display_name || m.username)}">Delete</button>`;
          return `<div style="display:flex;justify-content:space-between;align-items:center;gap:0.75rem;padding:0.55rem 0;border-bottom:1px solid var(--border)">
          <div>
            <strong class="text-primary">${escapeHtml(m.display_name)}</strong>
            <span class="text-muted" style="font-size:0.8rem"> · @${escapeHtml(m.username)}</span>
            <div style="margin-top:0.25rem">
              <span class="chip chip-info">${escapeHtml(roleLabel(m.role))}</span>
              ${m.must_change_password ? `<span class="chip chip-warning">must change password</span>` : ""}
              ${isMe ? `<span class="chip chip-brand">signed in</span>` : ""}
            </div>
          </div>
          <div>${delBtn}</div>
        </div>`;
        })
        .join("") || `<p class="text-muted">No members</p>`;

      list.querySelectorAll("[data-member-del]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const name = btn.dataset.memberName || "this user";
          if (!confirm(`Delete login “${name}”? They will no longer be able to sign in on this computer.`)) {
            return;
          }
          try {
            await api(`/api/members/${btn.dataset.memberDel}`, { method: "DELETE" });
            await refreshSettings();
          } catch (ex) {
            alert(ex.message || "Could not delete user");
          }
        });
      });
    }
  }

  async function refreshBackupStatus() {
    const el = $("#backup-local-status");
    if (!el) return;
    try {
      const st = await api("/api/backup/status");
      if (st.last_backup) {
        el.textContent = st.backup_this_month
          ? `A copy was saved this month (${st.last_backup}). Folder: data/backups.`
          : `Last copy: ${st.last_backup}. Save a new one this month.`;
      } else {
        el.textContent = "No copy saved yet on this computer.";
      }
    } catch (_) {
      el.textContent = "";
    }
  }

  function setUpdateBusy(busy) {
    const checkBtn = $("#btn-update-check");
    const applyBtn = $("#btn-update-apply");
    if (checkBtn) checkBtn.disabled = busy;
    if (applyBtn && busy) applyBtn.disabled = true;
  }

  async function refreshUpdatePanel() {
    const currentEl = $("#update-current");
    const msgEl = $("#update-msg");
    const applyBtn = $("#btn-update-apply");
    if (!currentEl || !msgEl) return;
    try {
      const st = await api("/api/update/status");
      currentEl.innerHTML = `This computer has version <strong class="text-primary">${escapeHtml(st.current || "unknown")}</strong>.`;
      msgEl.textContent = st.message || "";
      msgEl.classList.remove("is-error", "is-ready", "is-ok");
      if (!st.check_ok) msgEl.classList.add("is-error");
      else if (st.update_available) msgEl.classList.add("is-ready");
      else msgEl.classList.add("is-ok");
      const updaterOff = st.updater_enabled === false;
      const helpEl = $("#update-help");
      if (applyBtn) {
        applyBtn.hidden = updaterOff;
        applyBtn.disabled = updaterOff || !st.can_update;
        if (updaterOff) {
          applyBtn.title = "In-app updates are turned off on this install.";
        } else if (!st.can_update) {
          applyBtn.title = "Ask the person who set up this app to tap Update now.";
        } else {
          applyBtn.title = "Download the latest from GitHub. Your budget stays here.";
        }
      }
      const checkBtn = $("#btn-update-check");
      if (checkBtn) checkBtn.hidden = updaterOff;
      if (helpEl) {
        helpEl.hidden = updaterOff;
      }
    } catch (ex) {
      currentEl.textContent = "Could not read the version on this computer.";
      msgEl.textContent = ex.message || "Try Check for a newer version.";
      msgEl.classList.add("is-error");
      if (applyBtn) applyBtn.disabled = true;
    }
  }

  async function waitForAppBack(timeoutMs = 90000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      await new Promise((r) => setTimeout(r, 1500));
      try {
        const res = await fetch("/api/version", { cache: "no-store" });
        if (res.ok) return true;
      } catch (_) {}
    }
    return false;
  }

  async function runAppUpdate() {
    const msgEl = $("#update-msg");
    const applyBtn = $("#btn-update-apply");
    if (
      !confirm(
        "Update Household Money on this computer?\n\nYour bills, passwords, and budget stay here.\nThe page will pause for about a minute, then come back."
      )
    ) {
      return;
    }
    setUpdateBusy(true);
    if (msgEl) {
      msgEl.classList.remove("is-error", "is-ready", "is-ok");
      msgEl.textContent = "Downloading the update. Please leave this page open…";
    }
    try {
      const result = await api("/api/update/apply", { method: "POST" });
      if (msgEl) msgEl.textContent = result.message || "Update installed. Waiting for the app to come back…";
      if (result.restarting) {
        const back = await waitForAppBack();
        if (back) {
          const next = `${window.location.pathname}?v=${Date.now()}`;
          window.location.replace(next);
          return;
        }
        if (msgEl) {
          msgEl.classList.add("is-error");
          msgEl.textContent =
            "The update finished, but this page did not come back by itself. Close this tab, open the app the same way you usually do, then sign in again.";
        }
      } else {
        await refreshUpdatePanel();
      }
    } catch (ex) {
      if (msgEl) {
        msgEl.classList.add("is-error");
        msgEl.textContent = ex.message || "The update did not finish. Nothing was erased. Try again.";
      }
    } finally {
      setUpdateBusy(false);
      if (applyBtn && msgEl && msgEl.classList.contains("is-error")) {
        applyBtn.disabled = false;
      }
    }
  }

  // ── Import ──────────────────────────────────────────────────

  const DEFAULT_IMPORT_CATS = [
    "Income",
    "Housing",
    "Utilities",
    "Electric",
    "Water",
    "Internet / Phone",
    "Insurance",
    "Groceries / Food",
    "Gas / Transport",
    "Credit card payment",
    "Transfer",
    "Medical",
    "Shopping",
    "Subscriptions",
    "Kids",
    "Debt payment",
    "Savings / Investment",
    "Fees",
    "Other",
    "Imported",
  ];

  function importCategoryOptions(selected) {
    const cats = state.importCategories.length
      ? state.importCategories
      : DEFAULT_IMPORT_CATS;
    return cats
      .map(
        (c) =>
          `<option value="${escapeAttr(c)}" ${c === selected ? "selected" : ""}>${escapeHtml(c)}</option>`
      )
      .join("");
  }

  function updateImportSelectedCount() {
    const el = $("#import-selected-count");
    if (!el) return;
    const n = state.importRows.filter((r) => r.selected && r.date && r.amount > 0).length;
    const total = state.importRows.length;
    const dups = state.importRows.filter((r) => r.possible_duplicate).length;
    if (!total) {
      el.textContent = "";
      return;
    }
    el.textContent = dups
      ? `${n} of ${total} selected · ${dups} possible duplicate(s)`
      : `${n} of ${total} selected`;
  }

  function isCreditCardRow(r) {
    const cat = (r.category || "").toLowerCase();
    if (cat.includes("credit card") || cat === "debt payment") return true;
    const d = (r.description || "").toLowerCase();
    return (
      d.includes("payment to chase card") ||
      d.includes("credit crd") ||
      d.includes("crcardpmt") ||
      d.includes("citi autopay") ||
      d.includes("card ending") ||
      d.includes("capital one") ||
      d.includes("synchrony")
    );
  }

  function suggestCardName(description) {
    const d = String(description || "");
    const end = d.match(/card ending\s*(?:in\s*)?(\d{4})/i);
    if (end) {
      let brand = "Card";
      if (/chase/i.test(d)) brand = "Chase";
      else if (/citi/i.test(d)) brand = "Citi";
      else if (/capital one/i.test(d)) brand = "Capital One";
      return `${brand} Card …${end[1]}`;
    }
    if (/chase credit crd|chase credit card/i.test(d)) return "Chase Credit Card";
    if (/citi autopay|citi card/i.test(d)) return "Citi Card";
    if (/capital one/i.test(d)) return "Capital One";
    if (/synchrony/i.test(d)) return "Synchrony";
    if (/usaa/i.test(d) && /cc|payment/i.test(d)) return "USAA Credit Card";
    if (/amex|american express/i.test(d)) return "Amex";
    if (/discover/i.test(d)) return "Discover";
    return d.split(/\s+/).slice(0, 4).join(" ").slice(0, 80) || "Credit card";
  }

  function rebuildImportDebtsFromSelection() {
    const prev = {};
    (state.importDebts || []).forEach((d) => {
      prev[d.key] = d;
    });
    const map = new Map();
    state.importRows.forEach((r) => {
      if (!r.selected || !r.date || !(r.amount > 0)) return;
      if (!isCreditCardRow(r)) return;
      const name = suggestCardName(r.description);
      const key = name.toLowerCase();
      if (!map.has(key)) {
        const old = prev[key];
        map.set(key, {
          key,
          name: old?.name || name,
          apr: old?.apr ?? "",
          balance: old?.balance ?? "",
          min_payment: old?.min_payment ?? "",
        });
      }
    });
    state.importDebts = [...map.values()];
    renderImportDebtPanel();
  }

  function renderImportDebtPanel() {
    const panel = $("#import-debt-panel");
    const tbody = $("#import-debt-table tbody");
    if (!panel || !tbody) return;
    if (!state.importDebts.length) {
      panel.style.display = "none";
      tbody.innerHTML = "";
      return;
    }
    panel.style.display = "block";
    tbody.innerHTML = state.importDebts
      .map(
        (d, i) => `<tr data-debt-idx="${i}">
          <td><input type="text" data-debt-name="${i}" value="${escapeAttr(d.name)}" style="width:100%;background:var(--bg-dark-2);border:1px solid var(--border-hover);border-radius:var(--radius);color:var(--text-primary);padding:0.35rem 0.5rem;font-size:0.85rem" /></td>
          <td class="num"><input class="input-money" type="number" min="0" max="100" step="0.01" placeholder="22.9" data-debt-apr="${i}" value="${escapeAttr(d.apr)}" style="width:5.5rem" /></td>
          <td class="num"><input class="input-money" type="number" min="0" step="0.01" placeholder="optional" data-debt-bal="${i}" value="${escapeAttr(d.balance)}" style="width:7rem" /></td>
          <td class="num"><input class="input-money" type="number" min="0" step="0.01" placeholder="optional" data-debt-min="${i}" value="${escapeAttr(d.min_payment)}" style="width:7rem" /></td>
        </tr>`
      )
      .join("");

    const bind = (sel, field) => {
      tbody.querySelectorAll(sel).forEach((inp) => {
        inp.addEventListener("input", () => {
          const i = Number(inp.dataset[field === "name" ? "debtName" : field === "apr" ? "debtApr" : field === "balance" ? "debtBal" : "debtMin"]);
          // dataset keys from data-debt-name etc.
        });
      });
    };
    tbody.querySelectorAll("[data-debt-name]").forEach((inp) => {
      inp.addEventListener("input", () => {
        const i = Number(inp.dataset.debtName);
        if (state.importDebts[i]) state.importDebts[i].name = inp.value;
      });
    });
    tbody.querySelectorAll("[data-debt-apr]").forEach((inp) => {
      inp.addEventListener("input", () => {
        const i = Number(inp.dataset.debtApr);
        if (state.importDebts[i]) state.importDebts[i].apr = inp.value;
      });
    });
    tbody.querySelectorAll("[data-debt-bal]").forEach((inp) => {
      inp.addEventListener("input", () => {
        const i = Number(inp.dataset.debtBal);
        if (state.importDebts[i]) state.importDebts[i].balance = inp.value;
      });
    });
    tbody.querySelectorAll("[data-debt-min]").forEach((inp) => {
      inp.addEventListener("input", () => {
        const i = Number(inp.dataset.debtMin);
        if (state.importDebts[i]) state.importDebts[i].min_payment = inp.value;
      });
    });
  }

  function renderImportTable() {
    const tbody = $("#import-table tbody");
    const toolbar = $("#import-toolbar");
    if (!tbody) return;
    if (!state.importRows.length) {
      if (toolbar) toolbar.style.display = "none";
      tbody.innerHTML = `<tr><td colspan="8" class="text-muted">Preview a checking statement, then Preview the credit-card file — both stay in this list.</td></tr>`;
      updateImportSelectedCount();
      return;
    }
    if (toolbar) toolbar.style.display = "flex";
    tbody.innerHTML = state.importRows
      .map((r, i) => {
        const cls = r.is_income ? "positive" : "negative";
        const missing = !r.date || !(r.amount > 0);
        const off = !r.selected || missing ? "import-off" : "";
        const dup = r.possible_duplicate ? "import-dup" : "";
        const note = r.possible_duplicate
          ? `<span class="chip chip-warning" title="Same date, amount, and similar name already in your budget">Possible duplicate</span>`
          : missing
            ? `<span class="text-muted">Skipped</span>`
            : "";
        return `<tr class="${off} ${dup}" data-import-idx="${i}">
          <td>
            <input class="import-check" type="checkbox" data-import-check="${i}"
              ${r.selected && !missing ? "checked" : ""} ${missing ? "disabled" : ""} />
          </td>
          <td>${r.date || "— missing"}</td>
          <td class="text-muted" style="font-size:0.78rem">${escapeHtml(r.source || "")}</td>
          <td>${escapeHtml(r.description)}</td>
          <td class="num ${cls}">${money(r.amount)}</td>
          <td>${r.is_income ? "In" : "Out"}</td>
          <td>
            <select class="import-cat" data-import-cat="${i}" ${missing ? "disabled" : ""}>
              ${importCategoryOptions(r.category || (r.is_income ? "Income" : "Other"))}
            </select>
          </td>
          <td>${note}</td>
        </tr>`;
      })
      .join("");

    tbody.querySelectorAll("[data-import-check]").forEach((box) => {
      box.addEventListener("change", () => {
        const i = Number(box.dataset.importCheck);
        if (state.importRows[i]) {
          state.importRows[i].selected = box.checked;
          renderImportTable();
          rebuildImportDebtsFromSelection();
        }
      });
    });
    tbody.querySelectorAll("[data-import-cat]").forEach((sel) => {
      sel.addEventListener("change", () => {
        const i = Number(sel.dataset.importCat);
        if (state.importRows[i]) {
          state.importRows[i].category = sel.value;
          if (sel.value === "Income") state.importRows[i].is_income = true;
          rebuildImportDebtsFromSelection();
        }
      });
    });
    updateImportSelectedCount();
    rebuildImportDebtsFromSelection();
  }

  function setImportSelection(mode) {
    state.importRows.forEach((r) => {
      if (!r.date || !(r.amount > 0)) {
        r.selected = false;
        return;
      }
      if (mode === "all") r.selected = true;
      else if (mode === "none") r.selected = false;
      else if (mode === "income") r.selected = !!r.is_income;
      else if (mode === "expenses") r.selected = !r.is_income;
      else if (mode === "skip-dups") {
        if (r.possible_duplicate) r.selected = false;
      }
    });
    renderImportTable();
    rebuildImportDebtsFromSelection();
  }

  function importRowKey(r) {
    return `${r.date || ""}|${Number(r.amount || 0).toFixed(2)}|${(r.description || "").trim().toLowerCase().slice(0, 80)}`;
  }

  async function previewOneFile(file, bank) {
    const fd = new FormData();
    fd.append("file", file);
    const qs = `commit=false&bank=${encodeURIComponent(bank)}`;
    const res = await fetch(`/api/import/statement?${qs}`, {
      method: "POST",
      headers: csrfHeaders(),
      credentials: "include",
      body: fd,
    });
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      let detail = j.detail || "Import failed";
      if (Array.isArray(detail)) {
        detail = detail.map((d) => d.msg || JSON.stringify(d)).join("; ");
      }
      throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
    }
    return res.json();
  }

  async function runImportPreview() {
    const input = $("#statement-file");
    const files = input && input.files ? [...input.files] : [];
    if (!files.length) {
      $("#import-msg").textContent = "Choose one or more CSV/PDF files first (checking and card can both go in).";
      return;
    }
    const msgEl = $("#import-msg");
    if (msgEl) {
      msgEl.textContent = files.length > 1 ? `Reading ${files.length} files…` : "Reading file…";
      msgEl.style.color = "";
    }
    const bank = $("#import-bank")?.value || "auto";
    const existingKeys = new Set(state.importRows.map(importRowKey));
    let added = 0;
    let skippedDup = 0;
    const labels = [];
    for (const file of files) {
      const data = await previewOneFile(file, bank);
      if (data.categories && data.categories.length) {
        state.importCategories = data.categories;
      }
      const label = data.bank_label || "Import";
      const source = `${label} · ${file.name}`;
      labels.push(source);
      const incoming = (data.rows || []).map((r) => ({
        date: r.date,
        description: r.description,
        amount: r.amount,
        is_income: !!r.is_income,
        category: r.category || (r.is_income ? "Income" : "Other"),
        selected: r.selected === true && !!r.date && r.amount > 0,
        possible_duplicate: !!r.possible_duplicate,
        raw: r.raw || "",
        source,
      }));
      for (const row of incoming) {
        const key = importRowKey(row);
        if (existingKeys.has(key)) {
          skippedDup += 1;
          continue;
        }
        existingKeys.add(key);
        state.importRows.push(row);
        added += 1;
      }
    }
    state.importBankLabel = labels[labels.length - 1] || state.importBankLabel || "Import";
    if (input) input.value = "";
    const parts = [`Added ${added} row(s) from ${files.length} file(s).`];
    if (skippedDup) parts.push(`${skippedDup} already in this list were skipped.`);
    parts.push("Preview another file to add it, then Import selected. This does not erase the calendar.");
    if (msgEl) msgEl.textContent = parts.join(" ");
    const badge = $("#import-bank-badge");
    if (badge) {
      const sources = [...new Set(state.importRows.map((r) => r.source).filter(Boolean))];
      badge.innerHTML = sources.length
        ? `In the list: <strong class="text-primary">${escapeHtml(sources.join(" · "))}</strong>`
        : "";
    }
    renderImportTable();
  }

  function clearImportList() {
    state.importRows = [];
    state.importDebts = [];
    const input = $("#statement-file");
    if (input) input.value = "";
    const badge = $("#import-bank-badge");
    if (badge) badge.innerHTML = "";
    const msgEl = $("#import-msg");
    if (msgEl) {
      msgEl.textContent = "Preview list cleared. Calendar items already saved were not deleted.";
      msgEl.style.color = "";
    }
    renderImportTable();
  }

  async function runImportSelected() {
    if (!state.importRows.length) {
      throw new Error(
        "No transactions were found in that file. Chase PDFs from chase.com (not a phone photo) work best. You can also download CSV: Account → See all activity → Download. If the preview table is empty, there is nothing to import yet."
      );
    }
    const dated = state.importRows.filter((r) => r.date && r.amount > 0);
    const selected = dated.filter((r) => r.selected);
    if (!dated.length) {
      throw new Error(
        "The PDF opened, but no row has both a date and an amount. This layout may be a scanned image or a credit-card PDF we could not read. Try Chase CSV, or add the charges by hand on Money in / out."
      );
    }
    if (!selected.length) {
      throw new Error(
        "No rows are checked. Tick the boxes on the left (or tap Select all), then Import selected. Possible duplicates start unchecked on purpose."
      );
    }
    const msgEl = $("#import-msg");
    if (msgEl) {
      msgEl.textContent = `Saving ${selected.length} selected row(s)…`;
      msgEl.style.color = "";
    }

    // Capture debt fields from panel (APR etc.)
    const debts = (state.importDebts || [])
      .map((d) => {
        const apr = parseFloat(d.apr);
        const balance = parseFloat(d.balance);
        const min_payment = parseFloat(d.min_payment);
        return {
          name: (d.name || "").trim(),
          apr: Number.isFinite(apr) ? apr : 0,
          balance: Number.isFinite(balance) ? balance : 0,
          min_payment: Number.isFinite(min_payment) ? min_payment : 0,
          update_existing: true,
        };
      })
      .filter((d) => d.name && (d.apr > 0 || d.balance > 0 || d.min_payment > 0));

    const payload = {
      bank_label: state.importBankLabel || "Import",
      rows: selected.map((r) => ({
        date: r.date,
        description: r.description,
        amount: r.amount,
        is_income: r.category === "Income" ? true : !!r.is_income,
        category: r.category || "Other",
        item_type: r.category === "Income" || r.is_income ? "paycheck" : "actual",
        source: r.source || state.importBankLabel || "Import",
      })),
      debts,
    };
    const data = await api("/api/import/commit", {
      method: "POST",
      json: payload,
    });
    if (msgEl) {
      msgEl.textContent = data.message || `Saved ${data.imported}`;
      msgEl.style.color = "var(--success)";
    }
    const jump = data.last_date || data.first_date;
    if (jump) {
      const d = new Date(String(jump) + "T12:00:00");
      if (!Number.isNaN(d.getTime())) {
        state.year = d.getFullYear();
        state.month = d.getMonth() + 1;
      }
    }
    let extra = "";
    if (data.debts_created || data.debts_updated) {
      extra =
        `\n\nDebt plan: ${data.debts_created || 0} card(s) added, ` +
        `${data.debts_updated || 0} updated with APR/balance. Open Debt plan to run paydown.`;
    }
    const savedKeys = new Set(selected.map(importRowKey));
    state.importRows = state.importRows.filter((r) => !savedKeys.has(importRowKey(r)));
    renderImportTable();
    const leftover = state.importRows.length;
    const stayMsg = leftover
      ? ` ${leftover} other preview row(s) are still here.`
      : " Preview another statement (checking or card) to add it — it will not replace what you just saved.";
    if (msgEl) {
      msgEl.textContent = (data.message || `Saved ${data.imported}`) + extra + stayMsg;
    }
    alert(
      `${data.message || `Saved ${data.imported} item(s).`}${extra}\n\n` +
        `Those stay on the calendar. You can Preview the other statement next (checking + card both keep).`
    );
  }

  function escapeHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function escapeAttr(s) {
    return escapeHtml(s).replace(/'/g, "&#39;");
  }

  async function refreshAll() {
    await refreshDashboard();
  }

  function payFrequencyLabel(freq) {
    return (
      {
        semi_monthly: "Twice a month (15th and last day)",
        biweekly: "Every 2 weeks",
        monthly: "Once a month",
      }[freq] || "Not set"
    );
  }

  function syncPayScheduleFields() {
    const freq = $("#pay-frequency")?.value || "semi_monthly";
    const dayWrap = $("#pay-day-wrap");
    const anchorWrap = $("#pay-anchor-wrap");
    if (dayWrap) dayWrap.hidden = freq !== "monthly";
    if (anchorWrap) anchorWrap.hidden = freq !== "biweekly";
  }

  async function refreshForecast() {
    const box = $("#forecast-windows");
    const billsBox = $("#forecast-bills-list");
    if (!box) return;
    try {
      const [schedule, bills, forecast] = await Promise.all([
        api("/api/pay-schedule"),
        api("/api/recurring-bills"),
        api("/api/paycheck-forecast?windows=4"),
      ]);
      if ($("#pay-frequency")) {
        $("#pay-frequency").value = schedule.pay_frequency || "semi_monthly";
      }
      if ($("#pay-amount")) $("#pay-amount").value = schedule.pay_amount || "";
      if ($("#pay-day")) $("#pay-day").value = schedule.pay_day || 1;
      if ($("#pay-anchor") && schedule.pay_anchor_date) {
        $("#pay-anchor").value = schedule.pay_anchor_date;
      }
      syncPayScheduleFields();

      const viewer = isViewer();
      if (billsBox) {
        if (!bills.length) {
          billsBox.innerHTML = `<div class="empty"><h3>No forecast bills yet</h3><p>Add rent, utilities, and other repeating bills. Turn a bill off with Active if it pauses.</p></div>`;
        } else {
          billsBox.innerHTML = `
            <div class="table-wrap">
              <table class="data">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Cadence</th>
                    <th>Due day</th>
                    <th>Category</th>
                    <th class="num">Amount</th>
                    <th>Active</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  ${bills
                    .map(
                      (b) => `
                    <tr>
                      <td>${escapeHtml(b.name)}</td>
                      <td>${escapeHtml(b.cadence)}</td>
                      <td>${b.due_day}</td>
                      <td>${escapeHtml(b.category || "—")}</td>
                      <td class="num">${money(b.amount)}</td>
                      <td>${b.active ? "Yes" : "Off"}</td>
                      <td>${
                        viewer
                          ? ""
                          : `<button class="btn btn-ghost btn-sm" data-bill-toggle="${b.id}" type="button">${
                              b.active ? "Turn off" : "Turn on"
                            }</button>
                             <button class="btn btn-ghost btn-sm" data-bill-del="${b.id}" type="button">Delete</button>`
                      }</td>
                    </tr>`
                    )
                    .join("")}
                </tbody>
              </table>
            </div>`;
          billsBox.querySelectorAll("[data-bill-toggle]").forEach((btn) => {
            btn.addEventListener("click", async () => {
              const id = btn.getAttribute("data-bill-toggle");
              const row = bills.find((b) => String(b.id) === String(id));
              await api(`/api/recurring-bills/${id}`, {
                method: "PATCH",
                json: { active: !(row && row.active) },
              });
              await refreshForecast();
            });
          });
          billsBox.querySelectorAll("[data-bill-del]").forEach((btn) => {
            btn.addEventListener("click", async () => {
              if (!confirm("Delete this forecast bill?")) return;
              await api(`/api/recurring-bills/${btn.getAttribute("data-bill-del")}`, {
                method: "DELETE",
              });
              await refreshForecast();
            });
          });
        }
      }

      if (forecast.needs_schedule) {
        box.innerHTML = `<div class="empty"><h3>Set a pay schedule</h3><p>Choose twice a month, every 2 weeks, or once a month, then save. The forecast will split bills into each pay window.</p></div>`;
        return;
      }
      box.innerHTML = (forecast.windows || [])
        .map((w, idx) => {
          const leftClass = w.leftover >= 0 ? "positive" : "negative";
          const billsHtml = (w.bills || []).length
            ? w.bills
                .map(
                  (b) =>
                    `<div class="forecast-bill-row"><span>${escapeHtml(b.due_date)} · ${escapeHtml(
                      b.name
                    )}</span><span>${money(b.amount)}</span></div>`
                )
                .join("")
            : `<p class="form-hint">No forecast bills due in this window.</p>`;
          return `
            <article class="forecast-window">
              <h3>${idx === 0 ? "Current window" : "Upcoming"} · ${escapeHtml(w.label)}</h3>
              <div class="forecast-meta">${escapeHtml(w.start)} to ${escapeHtml(w.end)} · payday ${escapeHtml(
                w.payday
              )} · ${escapeHtml(payFrequencyLabel(forecast.pay_frequency))}</div>
              <div class="metrics-grid">
                <div class="stat"><div class="stat-label">Paycheck</div><div class="stat-value">${money(
                  w.paycheck
                )}</div></div>
                <div class="stat"><div class="stat-label">Bills due</div><div class="stat-value">${money(
                  w.bills_total
                )}</div></div>
                <div class="stat"><div class="stat-label">Left after bills</div><div class="stat-value forecast-leftover ${leftClass}">${money(
                  w.leftover
                )}</div></div>
              </div>
              ${billsHtml}
            </article>`;
        })
        .join("");
    } catch (ex) {
      box.innerHTML = `<div class="empty"><h3>Could not load forecast</h3><p>${escapeHtml(
        ex.message || "Try again"
      )}</p></div>`;
    }
  }

  async function downloadCsv(path, fallbackName, msgSel) {
    const msg = msgSel ? $(msgSel) : null;
    try {
      if (msg) msg.textContent = "Preparing CSV…";
      const res = await fetch(path, {
        credentials: "include",
        headers: csrfHeaders(),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.detail || "Export failed");
      }
      const blob = await res.blob();
      const cd = res.headers.get("content-disposition") || "";
      const match = cd.match(/filename="?([^"]+)"?/i);
      const fname = match?.[1] || fallbackName;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fname;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      if (msg) msg.textContent = "CSV downloaded.";
    } catch (ex) {
      if (msg) msg.textContent = ex.message || "Export failed";
      alert(ex.message || "Export failed");
    }
  }

  // ── Wire events ─────────────────────────────────────────────

  function wire() {
    $("#login-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const err = $("#login-error");
      err.classList.remove("show");
      try {
        await login($("#username").value.trim(), $("#password").value);
      } catch (ex) {
        err.textContent = ex.message || "Login failed";
        err.classList.add("show");
      }
    });

    const forgotBtn = $("#btn-forgot");
    const recoverForm = $("#recover-form");
    if (forgotBtn && recoverForm) {
      forgotBtn.addEventListener("click", () => {
        recoverForm.hidden = !recoverForm.hidden;
      });
    }
    if (recoverForm) {
      recoverForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const msg = $("#recover-msg");
        if (msg) msg.textContent = "Checking the rescue code…";
        try {
          const res = await fetch("/api/recover", {
            method: "POST",
            credentials: "include",
            headers: csrfHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({
              rescue_code: $("#recover-code").value,
              new_password: $("#recover-pass").value,
              username: $("#recover-user").value.trim() || null,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(data.detail || "Could not reset the password");
          }
          if (msg) msg.textContent = data.message || "Password reset. Sign in above.";
          if ($("#password")) $("#password").value = "";
          if ($("#username") && data.username) $("#username").value = data.username;
        } catch (ex) {
          if (msg) msg.textContent = ex.message || "Could not reset the password";
        }
      });
    }

    $("#btn-logout").addEventListener("click", () => logout(true));
    $("#logo-home").addEventListener("click", (e) => {
      e.preventDefault();
      setView("dashboard");
    });

    const dashEdit = $("#dash-name-edit");
    const dashSave = $("#dash-name-save");
    const dashCancel = $("#dash-name-cancel");
    const dashInput = $("#dash-name-input");
    if (dashEdit) {
      dashEdit.addEventListener("click", () => {
        const msg = $("#dash-name-msg");
        if (msg) msg.textContent = "";
        setDashNameEditing(true);
      });
    }
    if (dashSave) dashSave.addEventListener("click", () => saveDashHouseholdName());
    if (dashCancel) {
      dashCancel.addEventListener("click", () => {
        setDashNameEditing(false);
        const msg = $("#dash-name-msg");
        if (msg) msg.textContent = "";
      });
    }
    if (dashInput) {
      dashInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          saveDashHouseholdName();
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setDashNameEditing(false);
        }
      });
    }

    $$(".nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => setView(btn.dataset.view));
    });

    const spendMonth = $("#spend-month");
    if (spendMonth) {
      spendMonth.addEventListener("change", async () => {
        state.spendMonth = spendMonth.value || "all";
        state.spendCatFilter = "";
        await refreshSpend();
      });
    }

    $("#prev-month").addEventListener("click", async () => {
      state.month -= 1;
      if (state.month < 1) {
        state.month = 12;
        state.year -= 1;
      }
      await refreshDashboard();
    });
    $("#next-month").addEventListener("click", async () => {
      state.month += 1;
      if (state.month > 12) {
        state.month = 1;
        state.year += 1;
      }
      await refreshDashboard();
    });
    $("#today-month").addEventListener("click", async () => {
      const n = new Date();
      state.year = n.getFullYear();
      state.month = n.getMonth() + 1;
      await refreshDashboard();
    });

    const printBtn = $("#btn-print-month");
    if (printBtn) {
      printBtn.addEventListener("click", () => printMonthOverview());
    }
    const copyMonthBtn = $("#btn-copy-month");
    if (copyMonthBtn) {
      copyMonthBtn.addEventListener("click", () => copyLastMonth());
    }

    const editForm = $("#edit-item-form");
    if (editForm) {
      editForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const msg = $("#edit-item-msg");
        const id = $("#edit-item-id").value;
        try {
          const itemType = $("#edit-item-type").value;
          const scope = editScopeValue();
          const freq = itemType === "balance" ? "once" : $("#edit-item-freq").value;
          let due = $("#edit-item-date").value;
          if (freq === "weekly" && $("#edit-item-weekday")) {
            due = onWeekdayFrom(due || isoDate(), $("#edit-item-weekday").value);
          }
          await api(`/api/items/${id}?scope=${encodeURIComponent(scope)}`, {
            method: "PATCH",
            json: {
              name: $("#edit-item-name").value.trim(),
              amount: parseFloat($("#edit-item-amount").value),
              due_date: due,
              item_type: itemType,
              frequency: freq,
              notes: $("#edit-item-notes").value,
              category: $("#edit-item-category").value,
              is_income: itemType === "paycheck",
              is_paid: !!$("#edit-item-paid")?.checked,
              auto_pay: !!$("#edit-item-autopay")?.checked,
              is_subscription: !!$("#edit-item-sub")?.checked,
            },
          });
          if (msg) msg.textContent = "Saved.";
          closeEditItemModal();
          await refreshDashboard();
          await refreshInput().catch(() => {});
          await refreshRecurring().catch(() => {});
          await refreshFood().catch(() => {});
        } catch (ex) {
          if (msg) msg.textContent = ex.message;
          else alert(ex.message);
        }
      });
    }
    const editFreq = $("#edit-item-freq");
    if (editFreq) {
      editFreq.addEventListener("change", () => {
        const wrap = $("#edit-item-weekday-wrap");
        if (wrap) wrap.hidden = editFreq.value !== "weekly";
        if (editFreq.value === "weekly") {
          const dateEl = $("#edit-item-date");
          const wdEl = $("#edit-item-weekday");
          if (dateEl && wdEl) dateEl.value = onWeekdayFrom(dateEl.value || isoDate(), wdEl.value);
        }
      });
    }
    const editWd = $("#edit-item-weekday");
    if (editWd) {
      editWd.addEventListener("change", () => {
        const dateEl = $("#edit-item-date");
        if (dateEl) dateEl.value = onWeekdayFrom(dateEl.value || isoDate(), editWd.value);
      });
    }
    const editCancel = $("#edit-item-cancel");
    if (editCancel) editCancel.addEventListener("click", () => closeEditItemModal());
    const editModal = $("#edit-item-modal");
    if (editModal) {
      editModal.addEventListener("click", (e) => {
        if (e.target === editModal) closeEditItemModal();
      });
    }

    const efForm = $("#emergency-fund-form");
    if (efForm) {
      efForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (isViewer()) return;
        const msg = $("#ef-msg");
        try {
          const saved = await api("/api/emergency-fund", {
            method: "PUT",
            json: {
              balance: parseFloat($("#ef-balance").value),
              target: parseFloat($("#ef-target").value),
              monthly_contribution: parseFloat($("#ef-monthly").value),
              deduct_from_eom: !!$("#ef-deduct")?.checked,
            },
          });
          state.emergencyFund = saved;
          if (msg) msg.textContent = "Saved.";
          closeEmergencyFundModal();
          await refreshDashboard();
        } catch (ex) {
          if (msg) msg.textContent = ex.message || "Could not save emergency fund.";
        }
      });
    }
    const efContribute = $("#ef-contribute-btn");
    if (efContribute) {
      efContribute.addEventListener("click", async () => {
        if (isViewer()) return;
        const msg = $("#ef-msg");
        const amount = parseFloat($("#ef-contribute-amount").value);
        if (!Number.isFinite(amount) || amount === 0) {
          if (msg) msg.textContent = "Enter an amount to add or withdraw.";
          return;
        }
        try {
          const saved = await api("/api/emergency-fund/contribute", {
            method: "POST",
            json: { amount },
          });
          state.emergencyFund = saved;
          $("#ef-balance").value = Number(saved.balance || 0).toFixed(2);
          $("#ef-contribute-amount").value = "";
          if (msg) msg.textContent = "Fund updated.";
          await refreshDashboard();
        } catch (ex) {
          if (msg) msg.textContent = ex.message || "Could not update the fund.";
        }
      });
    }
    const efCancel = $("#ef-cancel");
    if (efCancel) efCancel.addEventListener("click", () => closeEmergencyFundModal());
    const efModal = $("#emergency-fund-modal");
    if (efModal) {
      efModal.addEventListener("click", (e) => {
        if (e.target === efModal) closeEmergencyFundModal();
      });
    }

    const payFreq = $("#pay-frequency");
    if (payFreq) payFreq.addEventListener("change", syncPayScheduleFields);
    const payForm = $("#pay-schedule-form");
    if (payForm) {
      payForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const msg = $("#pay-schedule-msg");
        try {
          await api("/api/pay-schedule", {
            method: "PUT",
            json: {
              pay_frequency: $("#pay-frequency").value,
              pay_amount: parseFloat($("#pay-amount").value) || 0,
              pay_day: parseInt($("#pay-day").value || "1", 10),
              pay_anchor_date: $("#pay-anchor").value || null,
            },
          });
          if (msg) msg.textContent = "Pay schedule saved.";
          await refreshForecast();
        } catch (ex) {
          if (msg) msg.textContent = ex.message;
        }
      });
    }
    const billForm = $("#forecast-bill-form");
    if (billForm) {
      billForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const msg = $("#forecast-bill-msg");
        try {
          await api("/api/recurring-bills", {
            method: "POST",
            json: {
              name: $("#fb-name").value.trim(),
              amount: parseFloat($("#fb-amount").value),
              cadence: $("#fb-cadence").value,
              due_day: parseInt($("#fb-due-day").value || "1", 10),
              category: $("#fb-category").value.trim(),
              active: !!$("#fb-active").checked,
            },
          });
          if (msg) msg.textContent = "Bill added.";
          $("#fb-name").value = "";
          $("#fb-amount").value = "";
          await refreshForecast();
        } catch (ex) {
          if (msg) msg.textContent = ex.message;
        }
      });
    }
    const exportTx = () =>
      downloadCsv("/api/export/transactions.csv", "household-transactions.csv", "#export-msg");
    const exportSum = () =>
      downloadCsv(
        "/api/export/monthly-summary.csv",
        "household-monthly-summary.csv",
        "#export-msg"
      );
    ["#btn-export-transactions", "#btn-export-transactions-settings"].forEach((sel) => {
      const btn = $(sel);
      if (btn) btn.addEventListener("click", exportTx);
    });
    ["#btn-export-summary", "#btn-export-summary-settings"].forEach((sel) => {
      const btn = $(sel);
      if (btn) btn.addEventListener("click", exportSum);
    });
    const sampleBtn = $("#btn-load-sample");
    if (sampleBtn) {
      sampleBtn.addEventListener("click", async () => {
        const msg = $("#sample-load-msg");
        if (
          !confirm(
            "Load the sample household?\n\nThis fills example pay, bills, categories, and transactions so you can explore the app."
          )
        ) {
          return;
        }
        try {
          const res = await api("/api/demo/load", {
            method: "POST",
            json: { confirm: true, overwrite: false },
          });
          if (msg) msg.textContent = res.message || "Sample household loaded.";
          await refreshAll();
        } catch (ex) {
          if (/already has budget data/i.test(ex.message || "")) {
            if (
              !confirm(
                "This household already has budget data.\n\nOverwrite it with the sample household? This replaces bills, pay, and transactions."
              )
            ) {
              if (msg) msg.textContent = "Sample load cancelled. Your budget was not changed.";
              return;
            }
            try {
              const res = await api("/api/demo/load", {
                method: "POST",
                json: { confirm: true, overwrite: true },
              });
              if (msg) msg.textContent = res.message || "Sample household loaded.";
              await refreshAll();
            } catch (ex2) {
              if (msg) msg.textContent = ex2.message;
            }
            return;
          }
          if (msg) msg.textContent = ex.message;
        }
      });
    }

    const backupBtn = $("#btn-backup");
    if (backupBtn) backupBtn.addEventListener("click", () => downloadBackup());
    const backupLocalBtn = $("#btn-backup-local");
    if (backupLocalBtn) {
      backupLocalBtn.addEventListener("click", async () => {
        const msg = $("#backup-msg");
        try {
          const res = await api("/api/backup/local", { method: "POST" });
          if (msg) msg.textContent = res.message || "Saved on this computer.";
          await refreshBackupStatus();
          await renderHomeNotes();
        } catch (ex) {
          if (msg) msg.textContent = ex.message || "Could not save a copy.";
        }
      });
    }
    const rescueNewBtn = $("#btn-rescue-new");
    if (rescueNewBtn) {
      rescueNewBtn.addEventListener("click", async () => {
        if (
          !confirm(
            "Make a new rescue code?\n\nWrite the next code down. The old code will stop working. Your budget is not erased."
          )
        ) {
          return;
        }
        const out = $("#rescue-settings-code");
        const msg = $("#rescue-settings-msg");
        try {
          const res = await api("/api/household/rescue-code", { method: "POST" });
          if (out) out.textContent = res.rescue_code || "";
          if (msg) msg.textContent = "Write this down now. It will not be shown again.";
          const st = $("#rescue-status");
          if (st) st.textContent = "A rescue code is set. Keep the paper somewhere safe.";
          await renderHomeNotes();
        } catch (ex) {
          if (msg) msg.textContent = ex.message || "Could not make a rescue code.";
        }
      });
    }
    const rescueOk = $("#rescue-code-ok");
    if (rescueOk) {
      rescueOk.addEventListener("click", async () => {
        showPasswordGate(false);
        showApp(true);
        await refreshAll();
      });
    }
    const restoreFile = $("#restore-file");
    if (restoreFile) {
      restoreFile.addEventListener("change", async () => {
        const f = restoreFile.files?.[0];
        if (f) await restoreBackup(f);
        restoreFile.value = "";
      });
    }

    $("#item-name").addEventListener("change", toggleCustomName);

    function updateItemFreqHint() {
      const hint = $("#item-freq-hint");
      const freqEl = $("#item-freq");
      const typeEl = $("#item-type");
      if (!hint || !freqEl) return;
      const itemType = typeEl ? typeEl.value : "bill";
      if (itemType === "balance") {
        freqEl.value = "once";
        freqEl.disabled = true;
        hint.textContent = "Bank balance is always one time (the day you checked).";
        return;
      }
      freqEl.disabled = false;
      const f = freqEl.value;
      const wdWrap = $("#item-weekday-wrap");
      if (wdWrap) wdWrap.hidden = f !== "weekly";
      if (f === "monthly") {
        hint.textContent =
          "Same day each month (like rent). Later months fill in by themselves.";
      } else if (f === "yearly") {
        hint.textContent =
          "Once a year (Amazon Prime, some Apple plans). Next year fills in by itself.";
      } else if (f === "biweekly") {
        hint.textContent =
          "Every 2 weeks (like many paychecks). Later months fill in by themselves.";
      } else if (f === "weekly") {
        hint.textContent = "Every week on that day (Friday groceries, a weekly bill).";
        const dateEl = $("#item-date");
        const wdEl = $("#item-weekday");
        if (dateEl && wdEl) {
          dateEl.value = onWeekdayFrom(dateEl.value || isoDate(), wdEl.value);
        }
      } else {
        hint.textContent = "Only the date you pick — nothing repeats.";
      }
    }
    $("#item-type").addEventListener("change", () => {
      const t = $("#item-type").value;
      const freq = $("#item-freq");
      if (t === "paycheck" && freq && freq.value === "once") {
        freq.value = "biweekly";
      }
      if ((t === "bill" || t === "estimate") && freq && freq.value === "once") {
        freq.value = "monthly";
      }
      syncAmountFieldForType($("#item-amount"), t, $("#item-amount-hint"));
      updateItemFreqHint();
    });
    const editType = $("#edit-item-type");
    if (editType) {
      editType.addEventListener("change", () => {
        syncAmountFieldForType(
          $("#edit-item-amount"),
          editType.value,
          $("#edit-item-amount-hint")
        );
      });
    }
    syncAmountFieldForType(
      $("#item-amount"),
      $("#item-type") ? $("#item-type").value : "bill",
      $("#item-amount-hint")
    );
    const itemFreq = $("#item-freq");
    if (itemFreq) itemFreq.addEventListener("change", updateItemFreqHint);
    const itemWd = $("#item-weekday");
    if (itemWd) {
      itemWd.addEventListener("change", () => {
        const dateEl = $("#item-date");
        if (dateEl) dateEl.value = onWeekdayFrom(dateEl.value || isoDate(), itemWd.value);
      });
    }
    updateItemFreqHint();

    $("#item-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const msg = $("#item-form-msg");
      msg.textContent = "";
      try {
        let name = $("#item-name").value;
        if (name === "__custom__") {
          name = $("#item-name-custom").value.trim();
          if (!name) throw new Error("Enter a custom name");
        }
        const itemType = $("#item-type").value;
        if (itemType === "balance" && !name) name = "Bank balance";
        if (itemType === "balance" && name === "__custom__") {
          name = $("#item-name-custom").value.trim() || "Bank balance";
        }
        const freq = itemType === "balance" ? "once" : $("#item-freq").value;
        let due = $("#item-date").value;
        if (freq === "weekly") {
          const wd = $("#item-weekday") ? $("#item-weekday").value : "5";
          due = onWeekdayFrom(due || isoDate(), wd);
        }
        await api("/api/items", {
          method: "POST",
          json: {
            name: itemType === "balance" ? name || "Bank balance" : name,
            item_type: itemType,
            amount: parseFloat($("#item-amount").value),
            is_income: itemType === "paycheck",
            due_date: due,
            frequency: freq,
            notes: $("#item-notes").value,
            category: itemType === "balance" ? "Balance" : $("#item-category").value,
            retain_name: $("#item-retain").checked,
            is_subscription: !!$("#item-sub")?.checked,
            auto_pay: !!$("#item-autopay")?.checked,
          },
        });
        if (itemType === "balance") {
          msg.textContent =
            "Bank balance saved — calendar act/est restart from that date.";
        } else if (freq === "monthly") {
          msg.textContent = "Saved. It will keep showing up on that day each month.";
        } else if (freq === "biweekly") {
          msg.textContent = "Saved. It will keep showing up every 2 weeks.";
        } else if (freq === "weekly") {
          msg.textContent = "Saved. It will keep showing up every week on that day.";
        } else {
          msg.textContent = "Saved.";
        }
        $("#item-amount").value = "";
        $("#item-notes").value = "";
        await refreshInput();
        await refreshDashboard();
      } catch (ex) {
        msg.textContent = ex.message;
      }
    });

    const btnUpdateCheck = $("#btn-update-check");
    const btnUpdateApply = $("#btn-update-apply");
    if (btnUpdateCheck) {
      btnUpdateCheck.addEventListener("click", async () => {
        setUpdateBusy(true);
        const msgEl = $("#update-msg");
        if (msgEl) {
          msgEl.classList.remove("is-error", "is-ready", "is-ok");
          msgEl.textContent = "Checking for a newer version…";
        }
        try {
          await refreshUpdatePanel();
        } finally {
          setUpdateBusy(false);
        }
      });
    }
    if (btnUpdateApply) {
      btnUpdateApply.addEventListener("click", () => runAppUpdate());
    }

    $("#settings-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const msg = $("#settings-msg");
      try {
        const thrRaw = $("#hh-threshold") ? parseFloat($("#hh-threshold").value) : 0;
        const ageRaw = $("#hh-primary-age")
          ? parseInt($("#hh-primary-age").value, 10)
          : 0;
        const partnerRaw = $("#hh-partner-age")
          ? parseInt($("#hh-partner-age").value, 10)
          : 0;
        await api("/api/household", {
          method: "PATCH",
          json: {
            name: $("#hh-name").value.trim(),
            starting_balance: parseFloat($("#hh-balance").value),
            safety_threshold: Number.isFinite(thrRaw) ? Math.max(thrRaw, 0) : 0,
            // 0 clears age
            primary_age: Number.isFinite(ageRaw) ? ageRaw : 0,
            partner_age: Number.isFinite(partnerRaw) ? partnerRaw : 0,
            state: $("#hh-state") ? $("#hh-state").value : "",
            idle_minutes: $("#hh-idle") ? parseInt($("#hh-idle").value, 10) : DEFAULT_IDLE_MIN,
          },
        });
        if ($("#hh-idle")) applyIdleMinutes(parseInt($("#hh-idle").value, 10));
        msg.textContent = "Saved.";
        await refreshDashboard();
      } catch (ex) {
        msg.textContent = ex.message;
      }
    });

    $("#btn-preview-import").addEventListener("click", async () => {
      try {
        await runImportPreview();
      } catch (ex) {
        $("#import-msg").textContent = ex.message;
      }
    });
    const clearImport = $("#btn-import-clear");
    if (clearImport) {
      clearImport.addEventListener("click", () => clearImportList());
    }
    $("#btn-commit-import").addEventListener("click", async () => {
      try {
        await runImportSelected();
      } catch (ex) {
        $("#import-msg").textContent = ex.message;
        alert(ex.message || "Import failed");
      }
    });
    const impAll = $("#btn-import-all");
    const impNone = $("#btn-import-none");
    const impInc = $("#btn-import-income");
    const impExp = $("#btn-import-expenses");
    if (impAll) impAll.addEventListener("click", () => setImportSelection("all"));
    if (impNone) impNone.addEventListener("click", () => setImportSelection("none"));
    if (impInc) impInc.addEventListener("click", () => setImportSelection("income"));
    if (impExp) impExp.addEventListener("click", () => setImportSelection("expenses"));
    const impSkip = $("#btn-import-skip-dups");
    if (impSkip) impSkip.addEventListener("click", () => setImportSelection("skip-dups"));

    const closeBtn = $("#day-expand-close");
    if (closeBtn) closeBtn.addEventListener("click", () => closeDayExpand());

    function updateGoalSplitHint() {
      const el = $("#goal-split-hint");
      if (!el) return;
      const target = parseFloat($("#goal-target")?.value) || 0;
      const current = parseFloat($("#goal-current")?.value) || 0;
      const dateStr = $("#goal-date")?.value;
      if (!dateStr || target <= 0) {
        el.textContent =
          "Set a target date to see the monthly split. Leave monthly at 0 to use that split. Log a different amount each month on the goal card.";
        return;
      }
      const remaining = Math.max(target - current, 0);
      const t = new Date(`${dateStr}T12:00:00`);
      const now = new Date();
      let months = (t.getFullYear() - now.getFullYear()) * 12 + (t.getMonth() - now.getMonth());
      months = Math.max(months, 1);
      if (remaining <= 0) {
        el.textContent = "Already at the target.";
        return;
      }
      const split = remaining / months;
      el.textContent = `Split: about ${money(split)}/mo for ${months} month${months === 1 ? "" : "s"} to hit that date. Leave monthly at 0 to use this. You can still log a different amount each month.`;
    }
    ["goal-target", "goal-current", "goal-date"].forEach((id) => {
      const n = document.getElementById(id);
      if (n) n.addEventListener("input", updateGoalSplitHint);
      if (n) n.addEventListener("change", updateGoalSplitHint);
    });

    $("#goal-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const msg = $("#goal-form-msg");
      try {
        await api("/api/goals", {
          method: "POST",
          json: {
            name: $("#goal-name").value.trim(),
            target_amount: parseFloat($("#goal-target").value),
            current_amount: parseFloat($("#goal-current").value) || 0,
            target_date: $("#goal-date").value || null,
            monthly_contribution: parseFloat($("#goal-monthly").value) || 0,
            notes: $("#goal-notes").value,
          },
        });
        msg.textContent = "Goal saved.";
        $("#goal-name").value = "";
        $("#goal-target").value = "";
        $("#goal-notes").value = "";
        await refreshGoals();
      } catch (ex) {
        msg.textContent = ex.message;
      }
    });

    $("#debt-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const msg = $("#debt-form-msg");
      try {
        await api("/api/debts", {
          method: "POST",
          json: {
            name: $("#debt-name").value.trim(),
            balance: parseFloat($("#debt-balance").value),
            apr: parseFloat($("#debt-apr").value) || 0,
            min_payment: parseFloat($("#debt-min").value) || 0,
          },
        });
        msg.textContent = "Debt saved.";
        $("#debt-name").value = "";
        $("#debt-balance").value = "";
        await refreshDebts();
      } catch (ex) {
        msg.textContent = ex.message;
      }
    });

    const parseStub = $("#btn-parse-paystub");
    if (parseStub) {
      parseStub.addEventListener("click", async () => {
        const file = $("#paystub-file")?.files?.[0];
        const msg = $("#paystub-parse-msg");
        if (!file) {
          if (msg) msg.textContent = "Choose a PDF first.";
          return;
        }
        if (msg) msg.textContent = "Reading pay stub…";
        try {
          const fd = new FormData();
          fd.append("file", file);
          const res = await fetch("/api/paystub/parse", {
            method: "POST",
            headers: csrfHeaders(),
            credentials: "include",
            body: fd,
          });
          if (!res.ok) {
            const j = await res.json().catch(() => ({}));
            throw new Error(j.detail || "Could not read PDF");
          }
          const data = await res.json();
          fillPaystubForm(data.parsed || {});
          if (msg) msg.textContent = data.message || "Check the numbers, then apply.";
        } catch (ex) {
          if (msg) msg.textContent = ex.message || "Could not read PDF";
        }
      });
    }
    const psNet = $("#ps-net");
    const psFreq = $("#ps-freq");
    if (psNet) psNet.addEventListener("input", updatePaystubMonthly);
    if (psFreq) psFreq.addEventListener("change", updatePaystubMonthly);
    const psForm = $("#paystub-apply-form");
    if (psForm) {
      psForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const msg = $("#paystub-apply-msg");
        try {
          const data = await api("/api/paystub/apply", {
            method: "POST",
            json: {
              employer: $("#ps-employer")?.value.trim() || "Paycheck",
              employee_label: $("#ps-who")?.value.trim() || "",
              net_pay: parseFloat($("#ps-net").value),
              gross_pay: parseFloat($("#ps-gross")?.value) || 0,
              pay_date: $("#ps-date").value,
              frequency: $("#ps-freq")?.value || "biweekly",
              create_paycheck: !!$("#ps-create")?.checked,
              save_job_profile: !!$("#ps-save-job")?.checked,
              schedule_future: parseInt($("#ps-future")?.value || "0", 10),
              notes: $("#ps-notes")?.value || "",
            },
          });
          if (msg) msg.textContent = data.message || "Saved.";
          await refreshPaystub();
          await refreshDashboard();
        } catch (ex) {
          if (msg) msg.textContent = ex.message;
        }
      });
    }

    const subsForm = $("#subs-form");
    if (subsForm) {
      const subDate = $("#sub-date");
      if (subDate && !subDate.value) subDate.value = isoDate();
      subsForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const msg = $("#subs-form-msg");
        try {
          const data = await api("/api/subscriptions", {
            method: "POST",
            json: {
              name: $("#sub-name").value.trim(),
              amount: parseFloat($("#sub-amount").value),
              due_date: $("#sub-date").value,
              frequency: $("#sub-freq").value || "monthly",
            },
          });
          if (msg) msg.textContent = data.message || "Saved.";
          $("#sub-name").value = "";
          $("#sub-amount").value = "";
          await refreshSubs();
          await refreshDashboard().catch(() => {});
        } catch (ex) {
          if (msg) msg.textContent = ex.message;
        }
      });
    }

    const cardMan = $("#card-manual-form");
    if (cardMan) {
      cardMan.addEventListener("submit", async (e) => {
        e.preventDefault();
        const msg = $("#card-man-msg");
        const due = ($("#card-man-due")?.value || "").trim();
        try {
          const data = await api("/api/debts", {
            method: "POST",
            json: {
              name: $("#card-man-name").value.trim(),
              last4: ($("#card-man-last4")?.value || "").trim(),
              balance: parseFloat($("#card-man-balance").value),
              apr: parseFloat($("#card-man-apr")?.value) || 0,
              min_payment: parseFloat($("#card-man-pay")?.value) || 0,
              due_date: due || null,
              notes: ($("#card-man-notes")?.value || "").trim(),
              kind: "card",
              put_min_on_calendar: !!$("#card-man-cal")?.checked,
            },
          });
          if (msg) msg.textContent = `Saved ${data.name || "card"}.`;
          cardMan.reset();
          if ($("#card-man-apr")) $("#card-man-apr").value = "0";
          if ($("#card-man-cal")) $("#card-man-cal").checked = true;
          await refreshCards();
          await refreshDebts().catch(() => {});
          await refreshDashboard().catch(() => {});
        } catch (ex) {
          if (msg) msg.textContent = ex.message;
        }
      });
    }

    const cardPrev = $("#btn-card-preview");
    if (cardPrev) {
      cardPrev.addEventListener("click", async () => {
        const files = [...($("#card-stmt-file")?.files || [])];
        const msg = $("#card-preview-msg");
        if (!files.length) {
          if (msg) msg.textContent = "Choose one or more credit-card PDFs first.";
          return;
        }
        hideCardPreviewPanels();
        state.cardPreview = null;
        state.cardBatch = [];
        if (files.length === 1) {
          if (msg) msg.textContent = "Reading statement…";
          try {
            const data = await previewOneCardPdf(files[0]);
            renderCardPreview(data);
            if (msg) msg.textContent = data.message || "Check the totals, then save.";
          } catch (ex) {
            if (msg) msg.textContent = ex.message;
          }
          return;
        }
        const rows = [];
        for (let i = 0; i < files.length; i++) {
          if (msg) msg.textContent = `Reading ${i + 1} of ${files.length} statements…`;
          try {
            const data = await previewOneCardPdf(files[i]);
            rows.push({
              ok: true,
              include: true,
              filename: files[i].name,
              data,
              edits: {},
            });
          } catch (ex) {
            rows.push({
              ok: false,
              include: false,
              filename: files[i].name,
              error: ex.message || "Could not read PDF",
            });
          }
        }
        renderCardBatch(rows);
        const okCount = rows.filter((r) => r.ok).length;
        const failCount = rows.length - okCount;
        if (msg) {
          msg.textContent = failCount
            ? `Read ${okCount} of ${rows.length} statements. ${failCount} could not be read.`
            : `Read ${okCount} statements. Uncheck any to skip, then save.`;
        }
      });
    }
    const cardApply = $("#btn-card-apply");
    if (cardApply) {
      cardApply.addEventListener("click", async () => {
        const p = state.cardPreview;
        const msg = $("#card-apply-msg");
        if (!p || !p.summary) {
          if (msg) msg.textContent = "Read a statement first.";
          return;
        }
        const s = p.summary;
        const stmtMin = parseFloat($("#card-edit-stmt-min")?.value);
        const pay = parseFloat($("#card-edit-pay")?.value);
        const monthlyPay = Number.isFinite(pay) && pay > 0 ? pay : Number.isFinite(stmtMin) ? stmtMin : 0;
        try {
          const data = await api("/api/cards/apply", {
            method: "POST",
            json: {
              debt_id: p.matched_debt_id || null,
              name: s.card_name || "Credit card",
              last4: s.last4 || "",
              new_balance: parseFloat($("#card-edit-balance")?.value) || 0,
              apr: parseFloat($("#card-edit-apr")?.value) || 0,
              min_payment: monthlyPay,
              due_date: $("#card-edit-due")?.value || s.due_date || null,
              statement_date: s.statement_date || null,
              last_interest: Number(s.interest_charged) || 0,
              transactions: (p.transactions || []).map((t) => ({
                date: t.date,
                description: t.description,
                amount: t.amount,
                is_credit: !!t.is_credit,
                category: t.category || "",
              })),
              put_min_on_calendar: !!$("#card-put-min")?.checked,
            },
          });
          if (msg) msg.textContent = data.message || "Saved.";
          state.cardPreview = null;
          hideCardPreviewPanels();
          const file = $("#card-stmt-file");
          if (file) file.value = "";
          await refreshCards();
          await refreshDebts().catch(() => {});
          await refreshDashboard().catch(() => {});
        } catch (ex) {
          if (msg) msg.textContent = ex.message;
        }
      });
    }
    const cardBatchApply = $("#btn-card-batch-apply");
    if (cardBatchApply) {
      cardBatchApply.addEventListener("click", async () => {
        const msg = $("#card-batch-apply-msg");
        readCardBatchEdits();
        const selected = (state.cardBatch || []).filter((row) => row.ok && row.include);
        if (!selected.length) {
          if (msg) msg.textContent = "Select at least one statement to save.";
          return;
        }
        const ordered = orderCardBatchForApply(selected);
        const statements = ordered.map((row) => {
          const data = row.data || {};
          const s = data.summary || {};
          const edits = row.edits || {};
          const balance =
            edits.new_balance != null
              ? edits.new_balance
              : s.new_balance != null
                ? Number(s.new_balance)
                : 0;
          const apr =
            edits.apr != null
              ? edits.apr
              : s.apr != null
                ? Number(s.apr)
                : Number(data.matched_apr) || 0;
          const minPay =
            edits.min_payment != null
              ? edits.min_payment
              : s.min_payment != null
                ? Number(s.min_payment)
                : Number(data.matched_min_payment) || 0;
          return {
            debt_id: data.matched_debt_id || null,
            name: s.card_name || "Credit card",
            last4: s.last4 || "",
            new_balance: Number.isFinite(balance) ? balance : 0,
            apr: Number.isFinite(apr) ? apr : 0,
            min_payment: Number.isFinite(minPay) ? minPay : 0,
            due_date: s.due_date || null,
            statement_date: s.statement_date || null,
            last_interest: Number(s.interest_charged) || 0,
            transactions: (data.transactions || []).map((t) => ({
              date: t.date,
              description: t.description,
              amount: t.amount,
              is_credit: !!t.is_credit,
              category: t.category || "",
            })),
            put_min_on_calendar: !!$("#card-batch-put-min")?.checked,
          };
        });
        if (msg) msg.textContent = `Saving ${statements.length} statement${statements.length === 1 ? "" : "s"}…`;
        try {
          const data = await api("/api/cards/apply-batch", {
            method: "POST",
            json: {
              statements,
              put_min_on_calendar: !!$("#card-batch-put-min")?.checked,
            },
          });
          if (msg) msg.textContent = data.message || "Saved.";
          state.cardBatch = [];
          hideCardPreviewPanels();
          const file = $("#card-stmt-file");
          if (file) file.value = "";
          const previewMsg = $("#card-preview-msg");
          if (previewMsg) previewMsg.textContent = data.message || "Saved.";
          if (msg) msg.textContent = "";
          await refreshCards();
          await refreshDebts().catch(() => {});
          await refreshDashboard().catch(() => {});
        } catch (ex) {
          if (msg) msg.textContent = ex.message;
        }
      });
    }

    const recAddFreq = $("#rec-add-freq");
    if (recAddFreq) {
      recAddFreq.addEventListener("change", () => {
        const wrap = $("#rec-add-weekday-wrap");
        if (wrap) wrap.hidden = recAddFreq.value !== "weekly";
      });
    }

    function syncLoanExtraFields() {
      const extra = $("#loan-extra-fields");
      const kind = $("#loan-kind");
      if (extra && kind) extra.hidden = kind.value === "payday";
    }
    const loanKind = $("#loan-kind");
    if (loanKind) loanKind.addEventListener("change", syncLoanExtraFields);
    syncLoanExtraFields();

    const loanForm = $("#loan-form");
    if (loanForm) {
      loanForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const msg = $("#loan-form-msg");
        const kind = ($("#loan-kind")?.value || "payday");
        const amt = parseFloat($("#loan-amount").value);
        const minRaw = parseFloat($("#loan-min")?.value);
        const minPay = kind === "payday" ? amt : Number.isFinite(minRaw) && minRaw > 0 ? minRaw : amt;
        try {
          await api("/api/debts", {
            method: "POST",
            json: {
              name: $("#loan-name").value.trim(),
              balance: amt,
              apr: parseFloat($("#loan-apr")?.value) || 0,
              min_payment: minPay,
              due_date: $("#loan-due").value,
              notes: ($("#loan-notes")?.value || "").trim(),
              kind,
              put_min_on_calendar: !!$("#loan-cal")?.checked,
            },
          });
          if (msg) msg.textContent = "Loan saved.";
          loanForm.reset();
          if ($("#loan-kind")) $("#loan-kind").value = "payday";
          if ($("#loan-cal")) $("#loan-cal").checked = true;
          if ($("#loan-apr")) $("#loan-apr").value = "0";
          syncLoanExtraFields();
          await refreshLoans();
          await refreshDebts().catch(() => {});
          await refreshDashboard().catch(() => {});
        } catch (ex) {
          if (msg) msg.textContent = ex.message;
        }
      });
    }

    function syncFoodSchedule() {
      const freq = $("#food-freq")?.value || "monthly";
      const dayWrap = $("#food-day-wrap");
      const wdWrap = $("#food-weekday-wrap");
      if (dayWrap) dayWrap.hidden = freq !== "monthly";
      if (wdWrap) wdWrap.hidden = freq !== "weekly";
    }
    const foodFreq = $("#food-freq");
    if (foodFreq) foodFreq.addEventListener("change", syncFoodSchedule);
    syncFoodSchedule();

    const foodForm = $("#food-form");
    if (foodForm) {
      foodForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const msg = $("#food-form-msg");
        const freq = $("#food-freq")?.value || "monthly";
        const t = new Date();
        let dueStr;
        if (freq === "weekly") {
          dueStr = onWeekdayFrom(isoDate(t), $("#food-weekday")?.value || "5");
        } else {
          const day = parseInt($("#food-day").value, 10) || 1;
          const last = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate();
          const d = Math.min(Math.max(day, 1), last);
          const due = new Date(t.getFullYear(), t.getMonth(), d);
          dueStr = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, "0")}-${String(due.getDate()).padStart(2, "0")}`;
        }
        const itemType = $("#food-kind")?.value || "paycheck";
        try {
          await api("/api/items", {
            method: "POST",
            json: {
              name: $("#food-name").value.trim() || "Food assistance",
              item_type: itemType,
              amount: parseFloat($("#food-amount").value),
              due_date: dueStr,
              frequency: freq,
              is_income: itemType === "paycheck",
              category: "Food assistance",
              retain_name: true,
            },
          });
          if (msg) msg.textContent = "Added to the calendar.";
          $("#food-amount").value = "";
          await refreshFood();
          await refreshRecurring().catch(() => {});
          await refreshDashboard().catch(() => {});
        } catch (ex) {
          if (msg) msg.textContent = ex.message;
        }
      });
    }

    const recAdd = $("#recurring-add-form");
    if (recAdd) {
      recAdd.addEventListener("submit", async (e) => {
        e.preventDefault();
        const msg = $("#rec-add-msg");
        const freq = $("#rec-add-freq")?.value || "monthly";
        const t = new Date();
        let dueStr = ($("#rec-add-start")?.value || "").trim();
        if (freq === "monthly") {
          const day = parseInt($("#rec-add-day").value, 10) || 1;
          const last = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate();
          const d = Math.min(Math.max(day, 1), last);
          const due = new Date(t.getFullYear(), t.getMonth(), d);
          dueStr = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, "0")}-${String(due.getDate()).padStart(2, "0")}`;
        } else if (freq === "weekly") {
          dueStr = onWeekdayFrom(dueStr || isoDate(t), $("#rec-add-weekday")?.value || "5");
        } else if (!dueStr) {
          dueStr = isoDate(t);
        }
        try {
          await api("/api/items", {
            method: "POST",
            json: {
              name: $("#rec-add-name").value.trim(),
              item_type: $("#rec-add-type").value || "bill",
              amount: parseFloat($("#rec-add-amount").value),
              due_date: dueStr,
              frequency: freq,
              is_income: ($("#rec-add-type").value || "") === "paycheck",
              retain_name: true,
              auto_pay: !!$("#rec-add-autopay")?.checked,
            },
          });
          if (msg) msg.textContent = "Added.";
          $("#rec-add-name").value = "";
          $("#rec-add-amount").value = "";
          await refreshRecurring();
          await refreshDashboard().catch(() => {});
        } catch (ex) {
          if (msg) msg.textContent = ex.message;
        }
      });
    }

    $("#btn-run-plan").addEventListener("click", () => runDebtPlan());
    const extraInput = $("#plan-extra");
    const extraSlider = $("#plan-extra-slider");
    const strategySel = $("#plan-strategy");
    const strategyHint = $("#plan-strategy-hint");
    const strategyHints = {
      avalanche: "Highest APR first. Usually the least interest.",
      hybrid: "Clears balances of $500 or less first (smallest first), then highest APR.",
      snowball: "Smallest balance first for quicker wins.",
      minimums: "Pays only stated minimums. Extra is ignored.",
    };
    function refreshStrategyHint() {
      if (strategyHint && strategySel) {
        strategyHint.textContent = strategyHints[strategySel.value] || strategyHints.avalanche;
      }
    }
    if (strategySel) {
      strategySel.addEventListener("change", () => {
        refreshStrategyHint();
        if (strategySel.value === "minimums") setDebtExtra(0);
      });
      refreshStrategyHint();
    }
    if (extraInput) {
      extraInput.addEventListener("input", () => {
        const extra = Math.max(parseFloat(extraInput.value) || 0, 0);
        if (extraSlider) {
          const max = Math.max(parseFloat(extraSlider.max) || 1000, extra, 1000);
          extraSlider.max = String(Math.ceil(max / 10) * 10);
          extraSlider.value = String(Math.min(extra, parseFloat(extraSlider.max)));
        }
      });
      extraInput.addEventListener("change", () => {
        setDebtExtra(extraInput.value);
        runDebtPlan();
      });
    }
    if (extraSlider) {
      extraSlider.addEventListener("input", () => {
        setDebtExtra(extraSlider.value);
      });
      extraSlider.addEventListener("change", () => runDebtPlan());
    }
    document.querySelectorAll("[data-extra-pick]").forEach((btn) => {
      btn.addEventListener("click", () => {
        setDebtExtra(btn.dataset.extraPick);
        runDebtPlan();
      });
    });
    const surplusBtn = $("#btn-use-surplus");
    if (surplusBtn) {
      surplusBtn.addEventListener("click", () => {
        const amount = surplusBtn.dataset.extraPick || "0";
        setDebtExtra(amount);
        runDebtPlan();
      });
    }
    const debtCalBtn = $("#btn-debt-cal");
    if (debtCalBtn) {
      debtCalBtn.addEventListener("click", async () => {
        const extra = parseFloat($("#plan-extra")?.value);
        if (!extra || extra <= 0) {
          alert("Enter an extra monthly payment first (above).");
          return;
        }
        try {
          const data = await api(
            `/api/debts/extra-to-calendar?extra_monthly=${encodeURIComponent(extra)}&year=${state.year}&month=${state.month}`,
            { method: "POST" }
          );
          alert(data.message || "Added to the calendar.");
          await refreshDashboard();
        } catch (ex) {
          alert(ex.message || "Could not add to calendar");
        }
      });
    }

    const invForm = $("#invest-form");
    if (invForm) {
      invForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const msg = $("#invest-form-msg");
        try {
          await api("/api/investments", {
            method: "POST",
            json: {
              name: $("#inv-name").value.trim(),
              account_type: $("#inv-type").value,
              current_value: parseFloat($("#inv-value").value) || 0,
              cost_basis: parseFloat($("#inv-basis").value) || 0,
              monthly_contribution: parseFloat($("#inv-monthly").value) || 0,
              notes: $("#inv-notes").value,
            },
          });
          msg.textContent = "Saved.";
          $("#inv-name").value = "";
          await refreshInvestments();
        } catch (ex) {
          msg.textContent = ex.message;
        }
      });
    }

    const memForm = $("#member-form");
    if (memForm) {
      memForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const msg = $("#member-msg");
        try {
          await api("/api/members", {
            method: "POST",
            json: {
              username: $("#mem-user").value.trim(),
              password: $("#mem-pass").value,
              display_name: $("#mem-name").value.trim(),
              role: $("#mem-role")?.value || "partner",
              require_password_change: !!$("#mem-force-pw")?.checked,
            },
          });
          msg.textContent = "Login added — they can sign in on this computer.";
          $("#mem-user").value = "";
          $("#mem-pass").value = "";
          $("#mem-name").value = "";
          if ($("#mem-role")) $("#mem-role").value = "partner";
          if ($("#mem-force-pw")) $("#mem-force-pw").checked = false;
          await refreshSettings();
        } catch (ex) {
          msg.textContent = ex.message;
        }
      });
    }

    const pwGateForm = $("#pw-gate-form");
    if (pwGateForm) {
      pwGateForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const err = $("#pw-gate-error");
        err?.classList.remove("show");
        const cur = $("#pw-current").value;
        const n1 = $("#pw-new").value;
        const n2 = $("#pw-new2").value;
        if (n1 !== n2) {
          if (err) {
            err.textContent = "New passwords do not match.";
            err.classList.add("show");
          }
          return;
        }
        try {
          await submitPasswordChange(cur, n1);
        } catch (ex) {
          if (err) {
            err.textContent = ex.message || "Could not change password";
            err.classList.add("show");
          }
        }
      });
    }

    const passwordForm = $("#password-form");
    if (passwordForm) {
      passwordForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const msg = $("#password-msg");
        const n1 = $("#set-pw-new").value;
        const n2 = $("#set-pw-new2").value;
        if (n1 !== n2) {
          if (msg) msg.textContent = "New passwords do not match.";
          return;
        }
        try {
          const res = await api("/api/me/password", {
            method: "POST",
            json: {
              current_password: $("#set-pw-current").value,
              new_password: n1,
            },
          });
          if (res && res.rescue_code) {
            if (msg) {
              msg.textContent =
                "Password updated. Write this rescue code down — it will not be shown again: " +
                res.rescue_code;
            }
            const out = $("#rescue-settings-code");
            if (out) out.textContent = res.rescue_code;
          } else if (msg) {
            msg.textContent =
              (res && res.message) || "Password updated. Other devices were signed out.";
          }
          $("#set-pw-current").value = "";
          $("#set-pw-new").value = "";
          $("#set-pw-new2").value = "";
        } catch (ex) {
          if (msg) msg.textContent = ex.message;
        }
      });
    }

    // default date = today
    const t = new Date();
    const iso = t.toISOString().slice(0, 10);
    $("#item-date").value = iso;
  }

  async function boot() {
    wireHelp();
    wireIdleTimeout();
    wire();
    try {
      const me = await api("/api/me");
      await afterAuth(me);
    } catch (_) {
      logout(false);
    }
  }

  boot();
})();
