(function () {
  "use strict";
  var C = window.SalesHubCore;
  if (!C) return;
  var sb = C.sb, el = C.el, toast = C.toast, state = C.state, openForm = C.openForm;

  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var NOW_YEAR = new Date().getFullYear();
  var S = { year: NOW_YEAR, loadedYear: null, lines: [], lineRows: [], terrRows: [], line: "all", level: "line", metric: "ach", through: null, pulling: false };

  function $(id) { return document.getElementById(id); }
  function zeros() { var a = []; for (var i = 0; i < 12; i++) a.push(0); return a; }
  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function fmt(n) { return Math.round(n).toLocaleString("en-US"); }
  function ratio(s, t) { return t > 0 ? (s / t) * 100 : null; }
  function pct(s, t) { var r = ratio(s, t); return r === null ? "-" : r.toFixed(1) + "%"; }
  function achClass(s, t) {
    var r = ratio(s, t);
    if (r === null) return "";
    return r >= 100 ? "ach-ok" : r >= 80 ? "ach-mid" : "ach-low";
  }
  function sum(arr, upTo) { var x = 0; for (var i = 0; i <= upTo; i++) x += arr[i]; return x; }
  function svg(tag, attrs, text) {
    var n = document.createElementNS("http://www.w3.org/2000/svg", tag);
    Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function lineCode(id) {
    for (var i = 0; i < S.lines.length; i++) if (S.lines[i].id === id) return S.lines[i].code;
    return "Line " + id;
  }

  /* ---------- data ---------- */
  async function pageAll(table, cols, orders) {
    var out = [], from = 0, step = 1000;
    for (;;) {
      var q = sb.from(table).select(cols).eq("year", S.year);
      orders.forEach(function (c) { q = q.order(c); });
      var r = await q.range(from, from + step - 1);
      if (r.error) throw r.error;
      out = out.concat(r.data);
      if (r.data.length < step) break;
      from += step;
    }
    return out;
  }

  async function loadSales(force) {
    if (!S.lines.length) {
      var l = await sb.from("lines").select("id, code, sort_order, is_active").order("sort_order");
      if (l.error) throw l.error;
      S.lines = l.data.filter(function (x) { return x.is_active; });
    }
    if (!force && S.loadedYear === S.year) return;
    var a = await pageAll("sales_line_month", "month, line_id, product_name, sales_value, target_value", ["month", "line_id", "product_name"]);
    var b = await pageAll("sales_territory_month", "month, line_id, territory, rep_name, sales_value, target_value", ["month", "line_id", "territory"]);
    S.lineRows = a.map(function (r) { return { month: r.month, line_id: r.line_id, product: r.product_name, s: num(r.sales_value), t: num(r.target_value) }; });
    S.terrRows = b.map(function (r) { return { month: r.month, line_id: r.line_id, territory: r.territory, rep: r.rep_name || "", s: num(r.sales_value), t: num(r.target_value) }; });
    S.loadedYear = S.year;
    var latest = -1;
    var byMonth = zeros();
    S.lineRows.forEach(function (r) { byMonth[r.month - 1] += r.s; });
    byMonth.forEach(function (v, i) { if (v !== 0) latest = i; });
    S.through = latest >= 0 ? latest : 0;
  }

  function lineFilter(rows) {
    return S.line === "all" ? rows : rows.filter(function (r) { return String(r.line_id) === String(S.line); });
  }

  // rows -> [{key,label,sub,s[12],t[12]}]
  function aggregate(rows, keyOf, labelOf, subOf) {
    var map = {}, order = [];
    rows.forEach(function (r) {
      var k = keyOf(r), o = map[k];
      if (!o) { o = map[k] = { key: k, label: labelOf(r), sub: subOf ? subOf(r) : "", s: zeros(), t: zeros(), rep: "" }; order.push(k); }
      o.s[r.month - 1] += r.s;
      o.t[r.month - 1] += r.t;
      if (r.rep) o.rep = r.rep;
    });
    return order.map(function (k) { return map[k]; });
  }
  function totalOf(list, label) {
    var tot = { key: "__total", label: label, sub: "", s: zeros(), t: zeros(), total: true };
    list.forEach(function (o) { for (var i = 0; i < 12; i++) { tot.s[i] += o.s[i]; tot.t[i] += o.t[i]; } });
    return tot;
  }

  /* ---------- filters ---------- */
  function select(id, label, options, value, onChange) {
    var sel = el("select", { id: id, "aria-label": label });
    options.forEach(function (o) { sel.appendChild(el("option", { value: String(o.value), text: o.label })); });
    sel.value = String(value);
    sel.addEventListener("change", function () { onChange(sel.value); });
    return el("label", { class: "flt" }, [el("span", { text: label }), sel]);
  }
  function yearOptions() { var o = []; for (var y = NOW_YEAR; y >= NOW_YEAR - 2; y--) o.push({ value: y, label: String(y) }); return o; }
  function lineOptions() {
    return [{ value: "all", label: "All lines" }].concat(S.lines.map(function (l) { return { value: l.id, label: l.code }; }));
  }
  function monthOptions() { return MONTHS.map(function (m, i) { return { value: i, label: m }; }); }

  function renderFilters(host, withSales, rerender) {
    host.textContent = "";
    host.appendChild(select(host.id + "-y", "Year", yearOptions(), S.year, async function (v) {
      S.year = Number(v);
      try { await loadSales(true); } catch (e) { $("app-error").textContent = "Could not load data: " + e.message; return; }
      rerender();
    }));
    host.appendChild(select(host.id + "-l", "Line", lineOptions(), S.line, function (v) {
      S.line = v;
      if (withSales && S.level === "territory" && v === "all") S.level = "line";
      rerender();
    }));
    if (withSales) {
      host.appendChild(select(host.id + "-v", "View by", [{ value: "line", label: "Line" }, { value: "product", label: "Product" }, { value: "territory", label: "Territory" }], S.level, function (v) {
        S.level = v;
        if (v === "territory" && S.line === "all" && S.lines.length) S.line = S.lines[0].id;
        rerender();
      }));
      host.appendChild(select(host.id + "-m", "Show", [{ value: "ach", label: "Achievement %" }, { value: "sales", label: "Sales" }, { value: "target", label: "Target" }], S.metric, function (v) { S.metric = v; rerender(); }));
    }
    host.appendChild(select(host.id + "-t", "Year to date through", monthOptions(), S.through, function (v) { S.through = Number(v); rerender(); }));
  }

  /* ---------- Sales Analysis ---------- */
  function analysisRows() {
    var rows;
    if (S.level === "territory") {
      var line = S.line === "all" ? (S.lines[0] && S.lines[0].id) : Number(S.line);
      rows = aggregate(S.terrRows.filter(function (r) { return r.line_id === line; }),
        function (r) { return r.territory; },
        function (r) { return r.territory === "(Unassigned)" ? "Unassigned bricks" : (r.rep || "Vacant"); },
        function (r) { return r.territory === "(Unassigned)" ? "Sales on bricks that belong to no territory" : r.territory; });
      rows.forEach(function (o) { if (o.key !== "(Unassigned)") o.label = o.rep || "Vacant"; });
    } else if (S.level === "product") {
      var multi = S.line === "all";
      rows = aggregate(lineFilter(S.lineRows),
        function (r) { return r.line_id + "|" + r.product; },
        function (r) { return multi ? lineCode(r.line_id) + " - " + r.product : r.product; });
    } else {
      rows = aggregate(lineFilter(S.lineRows), function (r) { return r.line_id; }, function (r) { return lineCode(r.line_id); });
    }
    var T = S.through;
    if (S.level !== "line") {
      rows.sort(function (a, b) {
        if (a.key === "(Unassigned)") return 1;
        if (b.key === "(Unassigned)") return -1;
        return sum(b.s, T) - sum(a.s, T);
      });
    }
    // keep rows that have any sales or target in the year
    rows = rows.filter(function (o) { return sum(o.s, 11) !== 0 || sum(o.t, 11) !== 0; });
    return rows;
  }

  function cellFor(o, m) {
    var s = o.s[m], t = o.t[m];
    if (S.metric === "sales") return { text: s === 0 && m > S.through ? "-" : fmt(s), cls: "" };
    if (S.metric === "target") return { text: t === 0 ? "-" : fmt(t), cls: "" };
    return { text: s === 0 && m > S.through ? "-" : pct(s, t), cls: s === 0 && m > S.through ? "" : achClass(s, t) };
  }

  function renderSales() {
    var host = $("sales-filters");
    renderFilters(host, true, renderSales);
    var root = $("sales-root");
    root.textContent = "";
    if (!S.lineRows.length) {
      root.appendChild(el("p", { class: "empty", text: "No sales for " + S.year + " yet. Use Refresh from CRM to pull them." }));
      return;
    }
    var rows = analysisRows();
    var T = S.through;
    var table = el("table", { class: "sa" });
    var head = el("tr", {});
    head.appendChild(el("th", { class: "sticky", text: S.level === "territory" ? "Rep / territory" : S.level === "product" ? "Product" : "Line" }));
    ["YTD sales", "YTD target", "YTD %"].forEach(function (h) { head.appendChild(el("th", { class: "num ytd", text: h })); });
    MONTHS.forEach(function (m, i) { head.appendChild(el("th", { class: "num" + (i > T ? " future" : ""), text: m })); });
    table.appendChild(el("thead", {}, [head]));
    var body = el("tbody", {});
    var list = rows.slice();
    if (rows.length > 1) list.push(totalOf(rows, S.line === "all" && S.level === "line" ? "All lines" : "Total"));
    list.forEach(function (o) {
      var tr = el("tr", { class: o.total ? "total" : "" });
      var name = el("td", { class: "sticky" }, [el("span", { class: "nm", text: o.label })]);
      if (o.sub) name.appendChild(el("span", { class: "sub", text: o.sub, title: o.sub }));
      tr.appendChild(name);
      var ys = sum(o.s, T), yt = sum(o.t, T);
      tr.appendChild(el("td", { class: "num ytd", text: fmt(ys) }));
      tr.appendChild(el("td", { class: "num ytd", text: fmt(yt) }));
      tr.appendChild(el("td", { class: "num ytd " + achClass(ys, yt), text: pct(ys, yt) }));
      for (var m = 0; m < 12; m++) {
        var c = cellFor(o, m);
        tr.appendChild(el("td", { class: "num " + c.cls + (m > T ? " future" : ""), text: c.text }));
      }
      body.appendChild(tr);
    });
    table.appendChild(body);
    var wrap = el("div", { class: "sa-wrap" }, [table]);
    root.appendChild(wrap);
    root.appendChild(el("p", { class: "muted note", text: "Year to date is January through " + MONTHS[T] + " " + S.year + ". Achievement = sales / target. Values are in the CRM currency." }));
  }

  /* ---------- Dashboard ---------- */
  function kpi(label, value, sub, cls) {
    return el("div", { class: "kpi" }, [
      el("div", { class: "kpi-l", text: label }),
      el("div", { class: "kpi-v " + (cls || ""), text: value }),
      el("div", { class: "kpi-s", text: sub || "" })
    ]);
  }
  function card(title, child, wide) {
    return el("section", { class: "card" + (wide ? " wide" : "") }, [el("h2", { text: title }), child]);
  }

  function monthlyChart(s, t, T) {
    var W = 720, H = 270, L = 52, R = 10, Tp = 14, B = 28;
    var max = 0;
    for (var i = 0; i < 12; i++) max = Math.max(max, s[i], t[i]);
    if (max <= 0) max = 1;
    var step = Math.pow(10, Math.floor(Math.log10(max)));
    var top = Math.ceil(max / step) * step;
    var root = svg("svg", { viewBox: "0 0 " + W + " " + H, role: "img", "aria-label": "Monthly sales against target", class: "chart" });
    for (var g = 0; g <= 4; g++) {
      var y = Tp + (H - Tp - B) * (1 - g / 4);
      root.appendChild(svg("line", { x1: L, x2: W - R, y1: y, y2: y, stroke: "var(--border)", "stroke-width": "1" }));
      root.appendChild(svg("text", { x: L - 8, y: y + 4, "text-anchor": "end", class: "ax" }, (top * g / 4 >= 1e6 ? (top * g / 4 / 1e6).toFixed(1) + "M" : Math.round(top * g / 4 / 1000) + "K")));
    }
    var cw = (W - L - R) / 12, bw = cw * 0.52;
    for (var m = 0; m < 12; m++) {
      var x = L + cw * m + (cw - bw) / 2;
      var hS = (H - Tp - B) * (s[m] / top), hT = (H - Tp - B) * (t[m] / top);
      var tip = MONTHS[m] + ": sales " + fmt(s[m]) + ", target " + fmt(t[m]) + ", " + pct(s[m], t[m]);
      var gEl = svg("g", {});
      gEl.appendChild(svg("title", {}, tip));
      if (m <= T && s[m] > 0) gEl.appendChild(svg("rect", { x: x, y: H - B - hS, width: bw, height: hS, rx: 3, fill: "var(--accent)", stroke: "none" }));
      if (t[m] > 0) gEl.appendChild(svg("line", { x1: x - 5, x2: x + bw + 5, y1: H - B - hT, y2: H - B - hT, stroke: "var(--text)", "stroke-width": "2.5", "stroke-linecap": "round" }));
      gEl.appendChild(svg("rect", { x: L + cw * m, y: Tp, width: cw, height: H - Tp - B, fill: "transparent", stroke: "none" }));
      root.appendChild(gEl);
      root.appendChild(svg("text", { x: L + cw * m + cw / 2, y: H - 8, "text-anchor": "middle", class: "ax" + (m > T ? " dim" : "") }, MONTHS[m]));
    }
    var legend = el("div", { class: "legend" }, [
      el("span", {}, [el("i", { class: "sw bar" }), document.createTextNode("Sales")]),
      el("span", {}, [el("i", { class: "sw tick" }), document.createTextNode("Target")])
    ]);
    return el("div", {}, [root, legend]);
  }

  function barRows(items) {
    // items: [{label, sub, value, target, max}]
    var box = el("div", { class: "hbars" });
    items.forEach(function (it) {
      var r = ratio(it.value, it.target);
      var row = el("div", { class: "hb" }, [
        el("div", { class: "hb-l" }, [el("span", { text: it.label }), it.sub ? el("small", { text: it.sub }) : document.createTextNode("")]),
        el("div", { class: "hb-t" }, [el("div", { class: "hb-f " + achClass(it.value, it.target), style: "width:" + Math.max(2, Math.min(100, it.max > 0 ? (it.value / it.max) * 100 : 0)) + "%" })]),
        el("div", { class: "hb-n" }, [el("b", { text: fmt(it.value) }), el("span", { class: achClass(it.value, it.target), text: r === null ? "no target" : r.toFixed(1) + "%" })])
      ]);
      box.appendChild(row);
    });
    return box;
  }

  function rankTable(list) {
    var t = el("table", { class: "mini" });
    t.appendChild(el("thead", {}, [el("tr", {}, [el("th", { text: "Rep / territory" }), el("th", { class: "num", text: "Sales" }), el("th", { class: "num", text: "Target" }), el("th", { class: "num", text: "%" })])]));
    var b = el("tbody", {});
    list.forEach(function (o) {
      var ys = o.ys, yt = o.yt;
      b.appendChild(el("tr", {}, [
        el("td", {}, [el("span", { text: o.label }), o.sub ? el("small", { text: o.sub }) : document.createTextNode("")]),
        el("td", { class: "num", text: fmt(ys) }), el("td", { class: "num", text: fmt(yt) }),
        el("td", { class: "num " + achClass(ys, yt), text: pct(ys, yt) })
      ]));
    });
    t.appendChild(b);
    return t;
  }

  function renderDashboard() {
    renderFilters($("dash-filters"), false, renderDashboard);
    var root = $("dash-root");
    root.textContent = "";
    if (!S.lineRows.length) {
      root.appendChild(el("p", { class: "empty", text: "No sales for " + S.year + " yet. Open Sales Analysis and use Refresh from CRM." }));
      return;
    }
    var T = S.through;
    var lr = lineFilter(S.lineRows);
    var s = zeros(), t = zeros();
    lr.forEach(function (r) { s[r.month - 1] += r.s; t[r.month - 1] += r.t; });
    var ys = sum(s, T), yt = sum(t, T);
    var cur = s[T], prev = T > 0 ? s[T - 1] : 0;
    var mom = prev > 0 ? ((cur - prev) / prev) * 100 : null;
    var scope = S.line === "all" ? "All lines" : lineCode(Number(S.line));

    var kpis = el("div", { class: "kpis" }, [
      kpi("Sales, year to date", fmt(ys), "Jan - " + MONTHS[T] + " " + S.year + " · " + scope),
      kpi("Target, year to date", fmt(yt), "Gap " + (ys - yt >= 0 ? "+" : "-") + fmt(Math.abs(ys - yt))),
      kpi("Achievement, year to date", pct(ys, yt), ys >= yt ? "Ahead of target" : "Behind target", achClass(ys, yt)),
      kpi(MONTHS[T] + " sales", fmt(cur), mom === null ? "No previous month" : (mom >= 0 ? "+" : "") + mom.toFixed(1) + "% vs " + MONTHS[Math.max(T - 1, 0)]),
      kpi(MONTHS[T] + " achievement", pct(cur, t[T]), "Target " + fmt(t[T]), achClass(cur, t[T]))
    ]);
    root.appendChild(kpis);

    var grid = el("div", { class: "dgrid" });
    grid.appendChild(card("Monthly sales against target", monthlyChart(s, t, T), true));

    // by line (always all lines for comparison)
    var byLine = aggregate(S.lineRows, function (r) { return r.line_id; }, function (r) { return lineCode(r.line_id); });
    var maxL = 0;
    var lineItems = byLine.map(function (o) { var v = sum(o.s, T); maxL = Math.max(maxL, v); return { label: o.label, value: v, target: sum(o.t, T) }; });
    lineItems.forEach(function (i) { i.max = maxL; });
    grid.appendChild(card("Year to date by line", barRows(lineItems)));

    // by product
    var byProd = aggregate(lr, function (r) { return r.line_id + "|" + r.product; }, function (r) { return r.product; }, function (r) { return S.line === "all" ? lineCode(r.line_id) : ""; });
    var pItems = byProd.map(function (o) { return { label: o.label, sub: o.sub, value: sum(o.s, T), target: sum(o.t, T) }; })
      .filter(function (i) { return i.value > 0 || i.target > 0; })
      .sort(function (a, b) { return b.value - a.value; }).slice(0, 8);
    var maxP = pItems.length ? pItems[0].value : 0;
    pItems.forEach(function (i) { i.max = maxP; });
    grid.appendChild(card("Top products, year to date", barRows(pItems)));

    // territories
    var tr = S.terrRows.filter(function (r) { return r.territory !== "(Unassigned)" && (S.line === "all" || String(r.line_id) === String(S.line)); });
    var byT = aggregate(tr, function (r) { return r.line_id + "|" + r.territory; }, function (r) { return r.rep || "Vacant"; }, function (r) { return S.line === "all" ? lineCode(r.line_id) : ""; });
    var tItems = byT.map(function (o) { return { label: o.rep || "Vacant", sub: o.sub, ys: sum(o.s, T), yt: sum(o.t, T) }; })
      .filter(function (i) { return i.yt > 0 && i.ys > 0; });
    tItems.sort(function (a, b) { return (a.ys / a.yt) - (b.ys / b.yt); });
    var worst = tItems.slice(0, 5), best = tItems.slice(-5).reverse();
    if (tItems.length) {
      grid.appendChild(card("Highest achievement, year to date", rankTable(best)));
      grid.appendChild(card("Lowest achievement, year to date", rankTable(worst)));
    }
    root.appendChild(grid);
    root.appendChild(el("p", { class: "muted note", text: "Territories are as the CRM shows them each month. A rep who changed territory during the year appears once per territory." }));
  }

  /* ---------- pull from CRM ---------- */
  async function errText(error) {
    try {
      if (error && error.context && typeof error.context.json === "function") {
        var j = await error.context.json();
        if (j && j.error) return j.error;
      }
    } catch (e) { /* fall through */ }
    return error && error.message ? error.message : String(error);
  }

  async function runPull(lineIds, from, to) {
    var bar = $("sales-status");
    var btn = $("sales-pull");
    S.pulling = true;
    btn.disabled = true;
    bar.hidden = false;
    var jobs = [];
    lineIds.forEach(function (id) { for (var m = from; m <= to; m++) jobs.push({ line: id, month: m + 1 }); });
    var ok = 0, failed = [];
    for (var i = 0; i < jobs.length; i++) {
      var j = jobs[i];
      bar.textContent = "Pulling " + (i + 1) + " of " + jobs.length + ": " + lineCode(j.line) + ", " + MONTHS[j.month - 1] + " " + S.year + "…";
      var res = await sb.functions.invoke("crm-pull", { body: { year: S.year, month: j.month, line_id: j.line, kind: "v" } });
      if (res.error || !res.data || res.data.ok !== true) {
        var msg = res.error ? await errText(res.error) : (res.data && res.data.error) || "Unknown error";
        failed.push(lineCode(j.line) + " " + MONTHS[j.month - 1] + ": " + msg);
        if (/login failed|blocked|secrets/i.test(msg)) break;
      } else ok++;
      await new Promise(function (r) { setTimeout(r, 1200); });
    }
    S.pulling = false;
    btn.disabled = false;
    bar.textContent = failed.length
      ? "Pulled " + ok + " of " + jobs.length + ". Problems: " + failed.slice(0, 3).join(" | ")
      : "Done. Pulled " + ok + " month" + (ok === 1 ? "" : "s") + " from the CRM.";
    try { await loadSales(true); } catch (e) { /* shown below */ }
    if (location.hash === "#/dashboard") renderDashboard(); else renderSales();
    toast(failed.length ? "Pull finished with problems" : "Sales updated from the CRM");
  }

  function openPull() {
    if (S.pulling) return;
    openForm({
      title: "Refresh from CRM",
      intro: "Pulls sales and targets for the months you pick and replaces what is stored for them. Each month takes a few seconds.",
      submitLabel: "Start",
      fields: [
        { name: "line", label: "Line", type: "select", required: true, options: lineOptions(), value: S.line },
        { name: "from", label: "From month", type: "select", required: true, options: monthOptions(), value: S.through === null ? 0 : S.through },
        { name: "to", label: "To month", type: "select", required: true, options: monthOptions(), value: S.through === null ? 0 : S.through }
      ],
      onSubmit: async function (v) {
        var from = Number(v.from), to = Number(v.to);
        if (to < from) throw new Error("To month must not be before From month.");
        var ids = v.line === "all" ? S.lines.map(function (l) { return l.id; }) : [Number(v.line)];
        runPull(ids, from, to);
      }
    });
  }

  /* ---------- wiring ---------- */
  C.ROUTES.sales = { title: "Sales Analysis", load: function () { return loadSales(false); }, render: renderSales };
  C.ROUTES.dashboard = { title: "Sales Dashboard", load: function () { return loadSales(false); }, render: renderDashboard };
  $("sales-pull").addEventListener("click", openPull);
})();
