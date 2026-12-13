(function () {
  "use strict";
  var C = window.SalesHubCore;
  if (!C) return;
  var sb = C.sb, el = C.el, toast = C.toast, friendly = C.friendly;

  var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var DISTS = { ibnsina: "Ibn Sina", pos: "POS" };
  var BRAND = "#0b8340", RED = "#c8102e", INK = "#17202b", SUB = "#5d6b7c", PREVC = "#9fb3c8", RULE = "#dfe5ea";
  var FONT = "Segoe UI, Arial, sans-serif";

  var D = {
    loaded: false, snaps: [], products: [], lines: [], price: {}, nameMap: { ibnsina: {}, pos: {} },
    month: null, week: null, tab: "ibnsina", itemsCache: {}, report: null, busy: false
  };

  function $(id) { return document.getElementById(id); }
  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function fmt(n) { return Math.round(n).toLocaleString("en-US"); }
  function pad(n) { return (n < 10 ? "0" : "") + n; }
  function svg(tag, attrs, text) {
    var n = document.createElementNS("http://www.w3.org/2000/svg", tag);
    Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function norm(s) { return String(s == null ? "" : s).replace(/\s+/g, " ").trim().toUpperCase(); }

  /* ---------- dates ---------- */
  function parseKey(k) { var p = String(k).split("-"); return { y: Number(p[0]), m: Number(p[1]), d: Number(p[2] || 1) }; }
  function monthKey(y, m) { return y + "-" + pad(m) + "-01"; }
  function prevMonthKey(k) { var p = parseKey(k); return p.m === 1 ? monthKey(p.y - 1, 12) : monthKey(p.y, p.m - 1); }
  function monLabel(k) { return MON[parseKey(k).m - 1]; }
  function monLong(k) { var p = parseKey(k); return MON[p.m - 1] + " " + p.y; }
  function dayLabel(iso) { var p = parseKey(iso); return p.d + " " + MON[p.m - 1]; }
  function toDate(v) {
    if (Object.prototype.toString.call(v) === "[object Date]") return v;
    if (typeof v === "number") return new Date(Math.round((v - 25569) * 86400000));
    if (typeof v === "string" && v) { var d = new Date(v); return isNaN(d) ? null : d; }
    return null;
  }
  function ymd(d) {
    var x = new Date(d.getTime() + 12 * 3600 * 1000);
    return { y: x.getFullYear(), m: x.getMonth() + 1, d: x.getDate() };
  }
  function defaultWeek(day) { return Math.min(5, Math.max(1, Math.ceil((day - 1) / 7))); }

  /* ---------- data ---------- */
  async function must(q) { var r = await q; if (r.error) throw r.error; return r.data; }

  async function loadAll() {
    var r = await Promise.all([
      must(sb.from("dist_snapshots").select("id, dist, month, week_no, as_of").order("month", { ascending: false }).order("week_no", { ascending: false })),
      must(sb.from("products").select("id, line_id, name, is_active").order("name")),
      must(sb.from("product_codes").select("product_id, approved_price")),
      must(sb.from("lines").select("id, code, sort_order").order("sort_order")),
      must(sb.from("dist_name_map").select("dist, raw_name, product_id").range(0, 4999))
    ]);
    D.snaps = r[0]; D.products = r[1]; D.lines = r[3];
    D.price = {};
    r[2].forEach(function (c) { var p = num(c.approved_price); if (p > (D.price[c.product_id] || 0)) D.price[c.product_id] = p; });
    D.nameMap = { ibnsina: {}, pos: {} };
    r[4].forEach(function (m) { if (D.nameMap[m.dist]) D.nameMap[m.dist][norm(m.raw_name)] = m.product_id; });
    D.itemsCache = {};
    D.loaded = true;
    if (!D.month || !monthsAvailable().length || monthsAvailable().indexOf(D.month) < 0) pickLatest();
    else if (weeksFor(D.month).indexOf(D.week) < 0) D.week = weeksFor(D.month)[0] || null;
  }

  function monthsAvailable() {
    var seen = {}, out = [];
    D.snaps.forEach(function (s) { if (!seen[s.month]) { seen[s.month] = 1; out.push(s.month); } });
    return out;
  }
  function weeksFor(m) {
    var seen = {}, out = [];
    D.snaps.forEach(function (s) { if (s.month === m && !seen[s.week_no]) { seen[s.week_no] = 1; out.push(s.week_no); } });
    return out.sort(function (a, b) { return b - a; });
  }
  function pickLatest() {
    var m = monthsAvailable();
    D.month = m[0] || null;
    D.week = D.month ? weeksFor(D.month)[0] : null;
  }
  function findSnap(dist, m, w) {
    for (var i = 0; i < D.snaps.length; i++) {
      var s = D.snaps[i];
      if (s.dist === dist && s.month === m && s.week_no === w) return s;
    }
    return null;
  }
  async function getItems(snap) {
    if (!snap) return [];
    if (!D.itemsCache[snap.id]) D.itemsCache[snap.id] = await must(sb.from("dist_snapshot_items").select("product_id, units, stock").eq("snapshot_id", snap.id).range(0, 4999));
    return D.itemsCache[snap.id];
  }

  function lineCode(id) {
    for (var i = 0; i < D.lines.length; i++) if (D.lines[i].id === id) return D.lines[i].code;
    return "Line " + id;
  }
  function lineOrder(id) {
    for (var i = 0; i < D.lines.length; i++) if (D.lines[i].id === id) return i;
    return 99;
  }

  function blank(p) { return { pid: p.id, name: p.name, line_id: p.line_id, prev: 0, cur: 0, stock: 0, pv: 0, cv: 0, sv: 0 }; }

  async function compute() {
    var pById = {};
    D.products.forEach(function (p) { pById[p.id] = p; });
    var prevM = D.month ? prevMonthKey(D.month) : null;
    var rep = { snaps: {}, rows: { ibnsina: {}, pos: {}, total: {} }, noPrice: {} };
    var keys = ["ibnsina", "pos"];
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var sc = D.month ? findSnap(k, D.month, D.week) : null;
      var sp = D.month ? findSnap(k, prevM, D.week) : null;
      rep.snaps[k] = { cur: sc, prev: sp };
      var ic = await getItems(sc), ip = await getItems(sp);
      var map = rep.rows[k];
      function row(pid) { return map[pid] || (map[pid] = blank(pById[pid] || { id: pid, name: "Product " + pid, line_id: 0 })); }
      ic.forEach(function (it) { var r = row(it.product_id); r.cur += num(it.units); r.stock += num(it.stock); });
      ip.forEach(function (it) { var r = row(it.product_id); r.prev += num(it.units); });
    }
    var tot = rep.rows.total;
    keys.forEach(function (k) {
      Object.keys(rep.rows[k]).forEach(function (pid) {
        var r = rep.rows[k][pid], t = tot[pid] || (tot[pid] = blank({ id: r.pid, name: r.name, line_id: r.line_id }));
        t.prev += r.prev; t.cur += r.cur; t.stock += r.stock;
      });
    });
    ["ibnsina", "pos", "total"].forEach(function (k) {
      Object.keys(rep.rows[k]).forEach(function (pid) {
        var r = rep.rows[k][pid], pr = D.price[pid] || 0;
        if (!pr && (r.prev || r.cur || r.stock)) rep.noPrice[r.name] = 1;
        r.pv = r.prev * pr; r.cv = r.cur * pr; r.sv = r.stock * pr;
      });
    });
    rep.list = {};
    ["ibnsina", "pos", "total"].forEach(function (k) {
      var arr = Object.keys(rep.rows[k]).map(function (p) { return rep.rows[k][p]; })
        .filter(function (r) { return r.prev || r.cur || r.stock; });
      arr.sort(function (a, b) {
        return lineOrder(a.line_id) - lineOrder(b.line_id) || b.cur - a.cur || a.name.localeCompare(b.name);
      });
      rep.list[k] = arr;
    });
    D.report = rep;
  }

  function sums(rows) {
    var t = { prev: 0, cur: 0, stock: 0, pv: 0, cv: 0, sv: 0 };
    rows.forEach(function (r) { Object.keys(t).forEach(function (k) { t[k] += r[k]; }); });
    return t;
  }
  function growth(prev, cur) { return prev > 0 ? (cur - prev) / prev : null; }
  function growthText(prev, cur) {
    var g = growth(prev, cur);
    if (g === null) return cur > 0 ? "new" : "-";
    return Math.round(g * 100) + "%";
  }
  function growthCell(prev, cur) {
    var g = growth(prev, cur), td = el("td", { class: "gr", text: growthText(prev, cur) });
    if (g !== null && g < 0) { td.style.background = "#fde8ea"; td.style.color = "#b3122a"; }
    else if (g !== null && g > 0) { td.style.background = "#e6f4ec"; td.style.color = "#0a6e37"; }
    return td;
  }

  /* ---------- report building blocks ---------- */
  function asOfText() {
    var rep = D.report, parts = {};
    ["ibnsina", "pos"].forEach(function (k) {
      var s = rep.snaps[k];
      if (s.cur && !parts.cur) parts.cur = s.cur.as_of;
      if (s.prev && !parts.prev) parts.prev = s.prev.as_of;
    });
    var cl = monLabel(D.month), pl = monLabel(prevMonthKey(D.month));
    return "Month to date, week " + D.week + ": " + (parts.cur ? dayLabel(parts.cur) : cl) + " vs " + (parts.prev ? dayLabel(parts.prev) : pl);
  }

  function pageHeader(title, sub) {
    var left = el("div", { class: "dh-text" }, [el("h2", { text: title }), el("p", { text: sub })]);
    var logo = el("img", { class: "dh-logo", src: "cira-logo.png", alt: "Cira Pharma" });
    return el("div", { class: "dh" }, [left, logo]);
  }

  // flat = [{group}|{row}] -> table
  function buildTable(flat, cols, total) {
    var t = el("table", { class: "dt" });
    var h = el("tr");
    cols.forEach(function (c, i) { h.appendChild(el("th", { class: i ? "n" : "", text: c })); });
    t.appendChild(el("thead", {}, [h]));
    var b = el("tbody");
    flat.forEach(function (f) {
      if (f.group) {
        var tr = el("tr", { class: "grp" });
        tr.appendChild(el("td", { colspan: String(cols.length), text: f.group }));
        b.appendChild(tr);
        return;
      }
      var r = f.row, row = el("tr");
      row.appendChild(el("td", { class: "pn", text: r.name }));
      row.appendChild(el("td", { class: "n", text: fmt(f.a) }));
      row.appendChild(el("td", { class: "n", text: fmt(f.b) }));
      row.appendChild(growthCell(f.a, f.b));
      row.appendChild(el("td", { class: "n", text: fmt(f.c) }));
      b.appendChild(row);
    });
    if (total) {
      var tt = el("tr", { class: "tot" });
      tt.appendChild(el("td", { text: "Total" }));
      tt.appendChild(el("td", { class: "n", text: fmt(total.a) }));
      tt.appendChild(el("td", { class: "n", text: fmt(total.b) }));
      tt.appendChild(growthCell(total.a, total.b));
      tt.appendChild(el("td", { class: "n", text: fmt(total.c) }));
      b.appendChild(tt);
    }
    t.appendChild(b);
    return t;
  }

  function flatRows(rows, mode) {
    // mode "units" -> prev/cur/stock units; mode "value" -> values
    var out = [], last = null;
    rows.forEach(function (r) {
      if (r.line_id !== last) { out.push({ group: lineCode(r.line_id) }); last = r.line_id; }
      out.push(mode === "value" ? { row: r, a: r.pv, b: r.cv, c: r.sv } : { row: r, a: r.prev, b: r.cur, c: r.stock });
    });
    return out;
  }

  function niceMax(v) {
    if (v <= 0) return 1;
    var p = Math.pow(10, Math.floor(Math.log10(v))), n = v / p;
    var m = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
    return m * p;
  }
  function short(n) {
    if (n >= 1e6) return (Math.round(n / 1e5) / 10) + "M";
    if (n >= 1e3) return (Math.round(n / 100) / 10) + "k";
    return String(Math.round(n));
  }

  function barChart(items, names, o) {
    var W = o.w, H = o.h, L = o.rotate ? 110 : 52, R = 12, T = 34, B = o.bottom, n = items.length;
    var max = 0;
    items.forEach(function (it) { max = Math.max(max, it.a, it.b); });
    max = niceMax(max);
    var root = svg("svg", { viewBox: "0 0 " + W + " " + H, class: "dchart", role: "img", "aria-label": o.label || "Chart" });
    root.setAttribute("width", o.fixed ? String(W) : "100%");
    if (o.fixed) { root.setAttribute("height", String(H)); root.style.width = W + "px"; root.style.height = H + "px"; root.style.maxWidth = "none"; }
    var ph = H - T - B;
    for (var i = 0; i <= 5; i++) {
      var y = T + ph - (ph * i) / 5;
      root.appendChild(svg("line", { x1: L, x2: W - R, y1: y, y2: y, stroke: RULE, "stroke-width": 1 }));
      root.appendChild(svg("text", { x: L - 6, y: y + 3, "text-anchor": "end", "font-size": 10, fill: SUB, "font-family": FONT }, short((max * i) / 5)));
    }
    var cw = (W - L - R) / Math.max(n, 1), bw = Math.min(o.bar || 18, cw * 0.38);
    items.forEach(function (it, idx) {
      var cx = L + cw * idx + cw / 2;
      [[it.a, PREVC, -bw], [it.b, BRAND, 0]].forEach(function (s) {
        var h = ph * (s[0] / max);
        if (s[0] > 0) root.appendChild(svg("rect", { x: cx + s[2], y: T + ph - h, width: bw - 1, height: Math.max(h, 1), fill: s[1], rx: 2, stroke: "none" }));
      });
      var lab = it.label.length > 28 ? it.label.slice(0, 27) + "…" : it.label;
      var tx = svg("text", { x: cx, y: T + ph + 12, "text-anchor": o.rotate ? "end" : "middle", "font-size": o.font || 10, fill: INK, "font-family": FONT }, lab);
      if (o.rotate) tx.setAttribute("transform", "rotate(-40 " + cx + " " + (T + ph + 12) + ")");
      root.appendChild(tx);
    });
    // legend
    var lx = W - R - 150;
    root.appendChild(svg("rect", { x: lx, y: 10, width: 12, height: 12, fill: PREVC, rx: 2, stroke: "none" }));
    root.appendChild(svg("text", { x: lx + 17, y: 20, "font-size": 11, fill: INK, "font-family": FONT }, names[0]));
    root.appendChild(svg("rect", { x: lx + 70, y: 10, width: 12, height: 12, fill: BRAND, rx: 2, stroke: "none" }));
    root.appendChild(svg("text", { x: lx + 87, y: 20, "font-size": 11, fill: INK, "font-family": FONT }, names[1]));
    return root;
  }

  function noteBox(text) { return el("p", { class: "dnote", text: text }); }

  function missingNotes(dists) {
    var rep = D.report, notes = [];
    var cl = monLabel(D.month), pl = monLabel(prevMonthKey(D.month));
    dists.forEach(function (k) {
      var s = rep.snaps[k];
      if (!s.cur) notes.push(DISTS[k] + ": no file uploaded for " + cl + " week " + D.week + ".");
      if (!s.prev) notes.push(DISTS[k] + ": no " + pl + " week " + D.week + " data, so growth is not shown.");
    });
    return notes;
  }

  function topItems(rows, limit) {
    var arr = rows.slice().sort(function (a, b) { return b.cur - a.cur; });
    if (limit) arr = arr.slice(0, limit);
    return arr.map(function (r) { return { label: r.name, a: r.prev, b: r.cur }; });
  }

  function names() { return [monLabel(prevMonthKey(D.month)), monLabel(D.month)]; }

  function footer() {
    return el("p", { class: "dfoot", text: "Units come from the distributor weekly files. Value = units x approved price in Products." });
  }

  /* kind: ibnsina | pos | total | value  -> array of page elements */
  function buildPages(kind, pdf) {
    var rep = D.report, nm = names(), pages = [];
    var sub = asOfText();
    if (kind === "value") {
      var rows = rep.list.total;
      var rI = sums(rep.list.ibnsina), rP = sums(rep.list.pos), rT = sums(rows);
      var vt = el("table", { class: "dt big" });
      vt.appendChild(el("thead", {}, [el("tr", {}, ["Distributor", nm[0], nm[1], "Growth", "Stock value"].map(function (c, i) { return el("th", { class: i ? "n" : "", text: c }); }))]));
      var vb = el("tbody");
      [["Ibn Sina", rI], ["POS", rP], ["Total", rT]].forEach(function (x, i) {
        var tr = el("tr", { class: i === 2 ? "tot" : "" });
        tr.appendChild(el("td", { class: "pn", text: x[0] }));
        tr.appendChild(el("td", { class: "n", text: fmt(x[1].pv) }));
        tr.appendChild(el("td", { class: "n", text: fmt(x[1].cv) }));
        tr.appendChild(growthCell(x[1].pv, x[1].cv));
        tr.appendChild(el("td", { class: "n", text: fmt(x[1].sv) }));
        vb.appendChild(tr);
      });
      vt.appendChild(vb);
      var byLine = {};
      rows.forEach(function (r) { var l = byLine[r.line_id] || (byLine[r.line_id] = { pv: 0, cv: 0, sv: 0 }); l.pv += r.pv; l.cv += r.cv; l.sv += r.sv; });
      var lt = el("table", { class: "dt big" });
      lt.appendChild(el("thead", {}, [el("tr", {}, ["Line", nm[0], nm[1], "Growth", "Stock value"].map(function (c, i) { return el("th", { class: i ? "n" : "", text: c }); }))]));
      var lb = el("tbody");
      Object.keys(byLine).sort(function (a, b) { return lineOrder(Number(a)) - lineOrder(Number(b)); }).forEach(function (id) {
        var l = byLine[id], tr = el("tr");
        tr.appendChild(el("td", { class: "pn", text: lineCode(Number(id)) }));
        tr.appendChild(el("td", { class: "n", text: fmt(l.pv) }));
        tr.appendChild(el("td", { class: "n", text: fmt(l.cv) }));
        tr.appendChild(growthCell(l.pv, l.cv));
        tr.appendChild(el("td", { class: "n", text: fmt(l.sv) }));
        lb.appendChild(tr);
      });
      lt.appendChild(lb);
      var chart = barChart([
        { label: "Ibn Sina", a: rI.pv, b: rI.cv }, { label: "POS", a: rP.pv, b: rP.cv }, { label: "Total", a: rT.pv, b: rT.cv }
      ], nm, { w: pdf ? 480 : 640, h: pdf ? 330 : 320, bottom: 40, bar: 46, font: 12, fixed: !!pdf, label: "Value by distributor" });
      var body = el("div", { class: "dbody two" }, [
        el("div", {}, [el("h3", { text: "Total distributors value" }), vt, el("h3", { text: "By line" }), lt]),
        el("div", {}, [chart])
      ]);
      var kids = [pageHeader("Total Distributors Value", sub), body];
      var nn = missingNotes(["ibnsina", "pos"]).concat(Object.keys(rep.noPrice).length ? ["No approved price in Products (counted as 0): " + Object.keys(rep.noPrice).join(", ") + "."] : []);
      nn.forEach(function (t) { kids.push(noteBox(t)); });
      kids.push(footer());
      pages.push(el("div", { class: "dpage" + (pdf ? " pdf" : "") }, kids));
      return pages;
    }

    var rowsK = rep.list[kind], tot = sums(rowsK);
    var title = kind === "ibnsina" ? "Ibn Sina" : kind === "pos" ? "POS" : "Total Distributors (Units)";
    var cols = ["Product", nm[0], nm[1], "Growth", kind === "total" ? "Total stock" : "Stock"];
    var flat = flatRows(rowsK, "units");
    var totalRow = { a: tot.prev, b: tot.cur, c: tot.stock };
    var notes = missingNotes(kind === "total" ? ["ibnsina", "pos"] : [kind]);
    if (!rowsK.length) {
      pages.push(el("div", { class: "dpage" + (pdf ? " pdf" : "") }, [pageHeader(title, sub), noteBox("No data for this selection.")].concat(notes.map(noteBox))));
      return pages;
    }
    if (!pdf) {
      var kids2 = [pageHeader(title, sub)];
      notes.forEach(function (t) { kids2.push(noteBox(t)); });
      kids2.push(el("div", { class: "dbody" }, [
        el("div", { class: "dscroll" }, [buildTable(flat, cols, totalRow)]),
        el("div", { class: "dchartwrap" }, [barChart(topItems(rowsK, 20), nm, { w: 900, h: 400, bottom: 120, rotate: true, bar: 16, label: title + " top products" })])
      ]));
      kids2.push(el("p", { class: "dfoot", text: "Chart shows the 20 best-selling products. Units come from the distributor weekly files." }));
      pages.push(el("div", { class: "dpage" }, kids2));
      return pages;
    }
    // PDF: one page, products A-Z inside each line, table in two columns (no chart)
    var rowsP = rowsK.slice().sort(function (x, y) {
      return lineOrder(x.line_id) - lineOrder(y.line_id) || x.name.localeCompare(y.name, "en", { sensitivity: "base" });
    });
    flat = flatRows(rowsP, "units");
    var half = Math.ceil(flat.length / 2);
    if (flat[half - 1] && flat[half - 1].group) half -= 1;
    var left = flat.slice(0, half), right = flat.slice(half);
    if (right.length && !right[0].group) right.unshift({ group: lineCode(right[0].row.line_id) + " (continued)" });
    var body2 = el("div", { class: "dbody cols" }, [
      el("div", {}, [buildTable(left, cols, null)]),
      el("div", {}, [buildTable(right, cols, totalRow)])
    ]);
    var k1 = [pageHeader(title, sub)];
    notes.forEach(function (t) { k1.push(noteBox(t)); });
    k1.push(body2); k1.push(footer());
    pages.push(el("div", { class: "dpage pdf" }, k1));
    return pages;
  }

  function coverPage() {
    var nm = names();
    return el("div", { class: "dpage pdf cover" }, [
      el("img", { class: "cv-logo", src: "cira-logo.png", alt: "Cira Pharma" }),
      el("h1", { text: "Distributors Comparison" }),
      el("p", { class: "cv-sub", text: "Ibn Sina and POS" }),
      el("p", { class: "cv-per", text: asOfText() }),
      el("p", { class: "cv-per", text: monLong(D.month) + " vs " + monLong(prevMonthKey(D.month)) })
    ]);
  }

  /* ---------- screen ---------- */
  function renderFilters() {
    var box = $("dist-filters");
    box.textContent = "";
    var ms = monthsAvailable();
    if (!ms.length) return;
    var selM = el("select", { id: "dist-month", "aria-label": "Month" });
    ms.forEach(function (m) { var o = el("option", { value: m, text: monLong(m) }); if (m === D.month) o.selected = true; selM.appendChild(o); });
    var selW = el("select", { id: "dist-week", "aria-label": "Week" });
    weeksFor(D.month).slice().sort(function (a, b) { return a - b; }).forEach(function (w) { var o = el("option", { value: String(w), text: "Week " + w }); if (w === D.week) o.selected = true; selW.appendChild(o); });
    selM.addEventListener("change", function () { D.month = selM.value; D.week = weeksFor(D.month)[0]; refresh(); });
    selW.addEventListener("change", function () { D.week = Number(selW.value); refresh(); });
    box.appendChild(el("label", { class: "flt" }, [el("span", { text: "Month" }), selM]));
    box.appendChild(el("label", { class: "flt" }, [el("span", { text: "Week (month to date)" }), selW]));
    box.appendChild(el("p", { class: "muted flt-note", text: "Compared with the same week of " + monLong(prevMonthKey(D.month)) + "." }));
  }

  function renderRoot() {
    var root = $("dist-root");
    root.textContent = "";
    $("dist-pdf").disabled = !D.month; $("dist-ppt").disabled = !D.month;
    if (!D.loaded) { root.appendChild(el("p", { class: "muted", text: "Loading..." })); return; }
    if (!D.month || !D.report) {
      root.appendChild(el("div", { class: "empty" }, [
        el("h2", { text: "No distributor data yet" }),
        el("p", { class: "muted", text: "Click Upload files and add the Ibn Sina and POS weekly files. The report appears here, month to date against the same week of last month." })
      ]));
      return;
    }
    var tabs = el("div", { class: "tabs", role: "tablist" });
    [["ibnsina", "Ibn Sina"], ["pos", "POS"], ["total", "Total units"], ["value", "Total value"]].forEach(function (t) {
      var b = el("button", { type: "button", role: "tab", "aria-selected": D.tab === t[0] ? "true" : "false", text: t[1] });
      b.addEventListener("click", function () { D.tab = t[0]; renderRoot(); });
      tabs.appendChild(b);
    });
    root.appendChild(tabs);
    buildPages(D.tab, false).forEach(function (p) { root.appendChild(p); });
  }

  async function refresh() {
    renderFilters();
    if (!D.month) { D.report = null; renderRoot(); return; }
    try { await compute(); } catch (e) { toast(friendly ? friendly(e) : e.message); }
    renderRoot();
  }

  async function loadRoute() {
    try { await loadAll(); await refresh(); }
    catch (e) { $("dist-root").textContent = ""; $("dist-root").appendChild(el("p", { class: "muted", text: "Could not load: " + (e.message || e) })); }
  }

  /* ---------- PDF ---------- */
  function loadScript(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement("script");
      s.src = src; s.onload = res; s.onerror = function () { rej(new Error("Could not load " + src)); };
      document.head.appendChild(s);
    });
  }
  async function downloadPdf() {
    if (!D.report || D.busy) return;
    D.busy = true;
    var btn = $("dist-pdf"), old = btn.textContent;
    btn.disabled = true; btn.textContent = "Building PDF...";
    var stage = el("div", { class: "pdf-stage" });
    try {
      if (!window.html2canvas) await loadScript("https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js");
      if (!window.jspdf) await loadScript("https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js");
      document.body.appendChild(stage);
      var pages = [coverPage()];
      ["ibnsina", "pos", "value"].forEach(function (k) { buildPages(k, true).forEach(function (p) { pages.push(p); }); });
      pages.forEach(function (p) { stage.appendChild(p); });
      await Promise.all(Array.prototype.map.call(stage.querySelectorAll("img"), function (im) {
        return im.complete ? 1 : new Promise(function (r) { im.onload = r; im.onerror = r; });
      }));
      var pdf = new window.jspdf.jsPDF({ orientation: "landscape", unit: "px", format: [1123, 794], compress: true });
      for (var i = 0; i < pages.length; i++) {
        var cv = await window.html2canvas(pages[i], { scale: 2, backgroundColor: "#ffffff", logging: false });
        if (i) pdf.addPage([1123, 794], "landscape");
        pdf.addImage(cv.toDataURL("image/jpeg", 0.92), "JPEG", 0, 0, 1123, 794);
      }
      pdf.save("Distributors_Comparison_" + monLabel(D.month) + "_Week" + D.week + ".pdf");
      toast("PDF downloaded");
    } catch (e) {
      toast("Could not build the PDF: " + (e.message || e));
    } finally {
      if (stage.parentNode) stage.parentNode.removeChild(stage);
      btn.disabled = false; btn.textContent = old; D.busy = false;
    }
  }

  /* ---------- PowerPoint (editable) ---------- */
  function logoData() {
    return fetch("cira-logo.png").then(function (r) { return r.blob(); }).then(function (b) {
      return new Promise(function (res) { var f = new FileReader(); f.onload = function () { res(f.result); }; f.readAsDataURL(b); });
    });
  }
  async function downloadPpt() {
    if (!D.report || D.busy) return;
    D.busy = true;
    var btn = $("dist-ppt"), old = btn.textContent;
    btn.disabled = true; btn.textContent = "Building PowerPoint...";
    try {
      if (!window.PptxGenJS) await loadScript("https://cdn.jsdelivr.net/npm/pptxgenjs@3.12.0/dist/pptxgen.bundle.js");
      var logo = await logoData();
      var P = new window.PptxGenJS();
      P.layout = "LAYOUT_WIDE";
      var rep = D.report, nm = names(), sub = asOfText();
      var FONTN = "Arial", GREEN = "0B8340", INKC = "17202B", SUBC = "5D6B7C";
      var LW = 1.45, LH = LW * 317 / 420;

      function head(slide, title, subtitle) {
        slide.background = { color: "FFFFFF" };
        slide.addText(title, { x: 0.5, y: 0.3, w: 9.5, h: 0.5, fontFace: FONTN, fontSize: 24, bold: true, color: GREEN, margin: 0 });
        slide.addText(subtitle, { x: 0.5, y: 0.82, w: 9.5, h: 0.3, fontFace: FONTN, fontSize: 12, color: SUBC, margin: 0 });
        slide.addImage({ data: logo, x: 13.33 - 0.5 - LW, y: 0.2, w: LW, h: LH });
        slide.addShape(P.ShapeType.rect, { x: 0.5, y: 1.3, w: 12.33, h: 0.035, fill: { color: GREEN }, line: { color: GREEN, width: 0 } });
      }
      function growthOpt(a, b) {
        var g = growth(a, b), o = { align: "right", bold: true, fontFace: FONTN, fontSize: 8, color: INKC };
        if (g !== null && g < 0) { o.fill = { color: "FDE8EA" }; o.color = "B3122A"; }
        else if (g !== null && g > 0) { o.fill = { color: "E6F4EC" }; o.color = "0A6E37"; }
        return { text: growthText(a, b), options: o };
      }
      function cell(t, o) { return { text: String(t), options: Object.assign({ fontFace: FONTN, fontSize: 8, color: INKC }, o || {}) }; }
      function headRow(cols) {
        return cols.map(function (c, i) { return cell(c, { bold: true, color: "FFFFFF", fill: { color: GREEN }, align: i ? "right" : "left" }); });
      }
      function unitRows(flat, cols, total) {
        var rows = [headRow(cols)];
        flat.forEach(function (f, i) {
          if (f.group) { rows.push([cell(f.group, { bold: true, color: "0B6B36", fill: { color: "E4F1EA" }, colspan: cols.length })]); return; }
          var z = i % 2 ? { fill: { color: "F7FAF8" } } : {};
          rows.push([cell(f.row.name, z), cell(fmt(f.a), Object.assign({ align: "right" }, z)), cell(fmt(f.b), Object.assign({ align: "right" }, z)), growthOpt(f.a, f.b), cell(fmt(f.c), Object.assign({ align: "right" }, z))]);
        });
        if (total) rows.push([cell("Total", { bold: true, fill: { color: "F0F3F6" } }), cell(fmt(total.a), { bold: true, align: "right", fill: { color: "F0F3F6" } }), cell(fmt(total.b), { bold: true, align: "right", fill: { color: "F0F3F6" } }), growthOpt(total.a, total.b), cell(fmt(total.c), { bold: true, align: "right", fill: { color: "F0F3F6" } })]);
        return rows;
      }

      // cover
      var cv = P.addSlide(); cv.background = { color: "FFFFFF" };
      cv.addImage({ data: logo, x: 13.33 / 2 - 1.6, y: 1.2, w: 3.2, h: 3.2 * 317 / 420 });
      cv.addText("Distributors Comparison", { x: 0, y: 3.9, w: 13.33, h: 0.8, align: "center", fontFace: FONTN, fontSize: 40, bold: true, color: GREEN });
      cv.addText("Ibn Sina and POS", { x: 0, y: 4.7, w: 13.33, h: 0.4, align: "center", fontFace: FONTN, fontSize: 18, color: INKC });
      cv.addText(sub, { x: 0, y: 5.3, w: 13.33, h: 0.35, align: "center", fontFace: FONTN, fontSize: 14, color: SUBC });
      cv.addText(monLong(D.month) + " vs " + monLong(prevMonthKey(D.month)), { x: 0, y: 5.65, w: 13.33, h: 0.35, align: "center", fontFace: FONTN, fontSize: 14, color: SUBC });

      ["ibnsina", "pos"].forEach(function (k) {
        var title = k === "ibnsina" ? "Ibn Sina" : "POS";
        var rowsK = rep.list[k], tot = sums(rowsK);
        var sl = P.addSlide(); head(sl, title, sub);
        var notes = missingNotes([k]);
        if (notes.length) sl.addText(notes.join("  "), { x: 0.5, y: 1.38, w: 12.33, h: 0.25, fontFace: FONTN, fontSize: 9, color: "7A5A00", fill: { color: "FFF6E0" } });
        if (!rowsK.length) { sl.addText("No data for this selection.", { x: 0.5, y: 2, w: 8, h: 0.4, fontFace: FONTN, fontSize: 14, color: SUBC }); return; }
        var sorted = rowsK.slice().sort(function (x, y) { return lineOrder(x.line_id) - lineOrder(y.line_id) || x.name.localeCompare(y.name, "en", { sensitivity: "base" }); });
        var flat = flatRows(sorted, "units");
        var half = Math.ceil(flat.length / 2);
        if (flat[half - 1] && flat[half - 1].group) half -= 1;
        var left = flat.slice(0, half), right = flat.slice(half);
        if (right.length && !right[0].group) right.unshift({ group: lineCode(right[0].row.line_id) + " (continued)" });
        var cols = ["Product", nm[0], nm[1], "Growth", "Stock"];
        var tw = [2.75, 0.8, 0.8, 0.85, 0.95], opt = { fontFace: FONTN, fontSize: 8, rowH: 0.165, colW: tw, margin: [1, 4, 1, 4], border: { type: "solid", pt: 0.25, color: "E8EDF1" } };
        sl.addTable(unitRows(left, cols, null), Object.assign({ x: 0.5, y: 1.65 }, opt));
        sl.addTable(unitRows(right, cols, { a: tot.prev, b: tot.cur, c: tot.stock }), Object.assign({ x: 6.83, y: 1.65 }, opt));
        sl.addText("Units come from the distributor weekly files.", { x: 0.5, y: 7.1, w: 8, h: 0.25, fontFace: FONTN, fontSize: 9, color: SUBC });
      });

      // total value
      var vs = P.addSlide(); head(vs, "Total Distributors Value", sub);
      var rows = rep.list.total, rI = sums(rep.list.ibnsina), rPp = sums(rep.list.pos), rT = sums(rows);
      var vcols = ["Distributor", nm[0], nm[1], "Growth", "Stock value"];
      function vrow(name, x, bold) {
        var o = bold ? { bold: true, fill: { color: "F0F3F6" } } : {};
        var g = growthOpt(x.pv, x.cv); g.options.fontSize = 11; if (bold) g.options.bold = true;
        return [cell(name, Object.assign({ fontSize: 11 }, o)), cell(fmt(x.pv), Object.assign({ fontSize: 11, align: "right" }, o)), cell(fmt(x.cv), Object.assign({ fontSize: 11, align: "right" }, o)), g, cell(fmt(x.sv), Object.assign({ fontSize: 11, align: "right" }, o))];
      }
      function vhead(cols) { return cols.map(function (c, i) { return cell(c, { fontSize: 11, bold: true, color: "FFFFFF", fill: { color: GREEN }, align: i ? "right" : "left" }); }); }
      var vopt = { fontFace: FONTN, fontSize: 11, rowH: 0.34, colW: [1.5, 1.2, 1.2, 0.9, 1.3], margin: [2, 6, 2, 6], border: { type: "solid", pt: 0.25, color: "E8EDF1" } };
      vs.addText("Total distributors value", { x: 0.5, y: 1.5, w: 6, h: 0.3, fontFace: FONTN, fontSize: 13, bold: true, color: INKC });
      vs.addTable([vhead(vcols), vrow("Ibn Sina", rI), vrow("POS", rPp), vrow("Total", rT, true)], Object.assign({ x: 0.5, y: 1.85 }, vopt));
      var byLine = {};
      rows.forEach(function (r) { var l = byLine[r.line_id] || (byLine[r.line_id] = { pv: 0, cv: 0, sv: 0 }); l.pv += r.pv; l.cv += r.cv; l.sv += r.sv; });
      var lrows = [vhead(["Line", nm[0], nm[1], "Growth", "Stock value"])];
      Object.keys(byLine).sort(function (a, b) { return lineOrder(Number(a)) - lineOrder(Number(b)); }).forEach(function (id) { lrows.push(vrow(lineCode(Number(id)), byLine[id])); });
      vs.addText("By line", { x: 0.5, y: 3.5, w: 6, h: 0.3, fontFace: FONTN, fontSize: 13, bold: true, color: INKC });
      vs.addTable(lrows, Object.assign({ x: 0.5, y: 3.85 }, vopt));
      var labels = ["Ibn Sina", "POS", "Total"];
      vs.addChart(P.charts.BAR, [
        { name: nm[0], labels: labels, values: [rI.pv, rPp.pv, rT.pv] },
        { name: nm[1], labels: labels, values: [rI.cv, rPp.cv, rT.cv] }
      ], { x: 7.3, y: 1.5, w: 5.5, h: 4.6, barDir: "col", chartColors: ["9FB3C8", GREEN], showLegend: true, legendPos: "t", legendFontSize: 11, catAxisLabelFontSize: 11, valAxisLabelFontSize: 10, valAxisLabelFormatCode: "#,##0", valGridLine: { color: "DFE5EA", size: 0.5 }, barGapWidthPct: 60 });
      var nn = missingNotes(["ibnsina", "pos"]);
      if (Object.keys(rep.noPrice).length) nn.push("No approved price in Products (counted as 0): " + Object.keys(rep.noPrice).join(", ") + ".");
      if (nn.length) vs.addText(nn.join("  "), { x: 0.5, y: 6.3, w: 12.33, h: 0.6, fontFace: FONTN, fontSize: 9, color: "7A5A00", fill: { color: "FFF6E0" }, valign: "top" });
      vs.addText("Units come from the distributor weekly files. Value = units x approved price in Products.", { x: 0.5, y: 7.1, w: 9, h: 0.25, fontFace: FONTN, fontSize: 9, color: SUBC });

      await P.writeFile({ fileName: "Distributors_Comparison_" + monLabel(D.month) + "_Week" + D.week + ".pptx" });
      toast("PowerPoint downloaded");
    } catch (e) {
      toast("Could not build the PowerPoint: " + (e.message || e));
    } finally {
      btn.disabled = !D.month; btn.textContent = old; D.busy = false;
    }
  }

  /* ---------- upload ---------- */
  function readWb(file) {
    return file.arrayBuffer().then(function (buf) { return window.XLSX.read(buf, { type: "array", cellDates: true }); });
  }
  function findSheet(wb, need) {
    var X = window.XLSX;
    for (var i = 0; i < wb.SheetNames.length; i++) {
      var ws = wb.Sheets[wb.SheetNames[i]];
      if (!ws || !ws["!ref"]) continue;
      var rg = X.utils.decode_range(ws["!ref"]);
      rg.e.r = Math.min(rg.e.r, 9);
      var head = X.utils.sheet_to_json(ws, { header: 1, defval: null, range: rg });
      for (var h = 0; h < head.length; h++) {
        var cells = (head[h] || []).map(function (c) { return String(c == null ? "" : c).trim(); });
        if (need.every(function (n) { return cells.indexOf(n) >= 0; })) {
          var all = X.utils.sheet_to_json(ws, { header: 1, defval: null, raw: true });
          var idx = {};
          need.forEach(function (n) { idx[n] = cells.indexOf(n); });
          return { rows: all.slice(h + 1), idx: idx };
        }
      }
    }
    return null;
  }
  function addTo(map, name, units, stock, key) {
    var k = norm(name);
    if (!k) return;
    var e = map[k] || (map[k] = { raw: String(name).replace(/\s+/g, " ").trim(), units: 0, stock: 0 });
    e.units += units; e.stock += stock;
  }
  async function parseIbn(file) {
    var wb = await readWb(file);
    var s = findSheet(wb, ["Date", "Item name", "Stock", "Sales Quantity"]);
    if (!s) throw new Error("This does not look like the Ibn Sina weekly file (needs Date, Item name, Stock, Sales Quantity).");
    var map = {}, last = null;
    s.rows.forEach(function (r) {
      if (!r || r[s.idx["Item name"]] == null) return;
      var d = toDate(r[s.idx["Date"]]);
      if (d && (!last || d > last)) last = d;
      addTo(map, r[s.idx["Item name"]], num(r[s.idx["Sales Quantity"]]), num(r[s.idx["Stock"]]));
    });
    if (!last) throw new Error("No dates found in the Ibn Sina file.");
    return { dist: "ibnsina", asOf: ymd(last), byName: map };
  }
  async function parsePos(salesFile, stockFile) {
    var map = {}, last = null;
    var wb = await readWb(salesFile);
    var s = findSheet(wb, ["Invoice Date", "Mat. Desc.", "Qty"]);
    if (!s) throw new Error("This does not look like the POS sales file (needs Invoice Date, Mat. Desc., Qty).");
    s.rows.forEach(function (r) {
      if (!r || r[s.idx["Mat. Desc."]] == null) return;
      var d = toDate(r[s.idx["Invoice Date"]]);
      if (d && (!last || d > last)) last = d;
      addTo(map, r[s.idx["Mat. Desc."]], num(r[s.idx["Qty"]]), 0);
    });
    var wb2 = await readWb(stockFile);
    var t = findSheet(wb2, ["Material Description", "Unrestricted"]);
    if (!t) throw new Error("This does not look like the POS stock file (needs Material Description, Unrestricted).");
    t.rows.forEach(function (r) {
      if (!r || r[t.idx["Material Description"]] == null) return;
      addTo(map, r[t.idx["Material Description"]], 0, num(r[t.idx["Unrestricted"]]));
    });
    if (!last) throw new Error("No invoice dates found in the POS sales file.");
    return { dist: "pos", asOf: ymd(last), byName: map };
  }

  function openUpload() {
    var backdrop = el("div", { class: "modal-backdrop" });
    var form = el("form", { class: "modal wide", role: "dialog", "aria-modal": "true", "aria-labelledby": "up-title", novalidate: "novalidate" });
    form.appendChild(el("h2", { id: "up-title", text: "Upload distributor files" }));
    form.appendChild(el("p", { class: "muted intro", text: "Add this week's files. Units are read from the files; value is units x approved price from Products. Uploading the same distributor and week again replaces it." }));
    var fIbn = el("input", { id: "up-ibn", type: "file", accept: ".xlsx,.xls" });
    var fPs = el("input", { id: "up-pos-s", type: "file", accept: ".xlsx,.xls" });
    var fPk = el("input", { id: "up-pos-k", type: "file", accept: ".xlsx,.xls" });
    [["Ibn Sina - Weekly Sales And Stock", fIbn, "up-ibn"], ["POS - Sales by Client", fPs, "up-pos-s"], ["POS - Stock", fPk, "up-pos-k"]].forEach(function (x) {
      form.appendChild(el("div", { class: "field" }, [el("label", { "for": x[2], text: x[0] + " (optional)" }), x[1]]));
    });
    var out = el("div", { class: "up-out", role: "status" });
    form.appendChild(out);
    var cancel = el("button", { type: "button", class: "btn", text: "Cancel" });
    var read = el("button", { type: "submit", class: "btn accent", text: "Read files" });
    var save = el("button", { type: "button", class: "btn accent", text: "Save to system" });
    save.hidden = true;
    form.appendChild(el("div", { class: "modal-actions" }, [cancel, read, save]));
    backdrop.appendChild(form);
    document.body.appendChild(backdrop);
    function close() { if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop); }
    cancel.addEventListener("click", close);
    backdrop.addEventListener("mousedown", function (e) { if (e.target === backdrop) close(); });

    var parsed = [], mapSel = [], weekSel = null;

    function showMsg(t, bad) { out.textContent = ""; out.appendChild(el("p", { class: bad ? "err" : "muted", text: t })); }

    form.addEventListener("submit", async function (e) {
      e.preventDefault();
      parsed = []; mapSel = []; save.hidden = true;
      var hasIbn = fIbn.files && fIbn.files[0], hasS = fPs.files && fPs.files[0], hasK = fPk.files && fPk.files[0];
      if (!hasIbn && !hasS && !hasK) { showMsg("Choose at least one file.", true); return; }
      if ((hasS && !hasK) || (!hasS && hasK)) { showMsg("POS needs both the sales file and the stock file.", true); return; }
      if (!window.XLSX) { showMsg("The Excel reader did not load. Refresh the page and try again.", true); return; }
      read.disabled = true; showMsg("Reading files...");
      try {
        if (hasIbn) parsed.push(await parseIbn(fIbn.files[0]));
        if (hasS && hasK) parsed.push(await parsePos(fPs.files[0], fPk.files[0]));
      } catch (err) { showMsg(err.message || String(err), true); read.disabled = false; return; }
      read.disabled = false;
      renderPreview();
    });

    function renderPreview() {
      out.textContent = "";
      var maxDay = 0, ref = null;
      parsed.forEach(function (p) { if (!ref || p.asOf.d > maxDay) { ref = p.asOf; maxDay = p.asOf.d; } });
      weekSel = el("select", { id: "up-week" });
      for (var w = 1; w <= 5; w++) { var o = el("option", { value: String(w), text: "Week " + w }); if (w === defaultWeek(maxDay)) o.selected = true; weekSel.appendChild(o); }
      out.appendChild(el("div", { class: "field" }, [el("label", { "for": "up-week", text: "Which week is this? (month to date through " + dayLabel(monthKey(ref.y, ref.m).slice(0, 8) + pad(ref.d)) + ")" }), weekSel]));
      var pById = {};
      D.products.forEach(function (p) { pById[p.id] = p; });
      parsed.forEach(function (p) {
        var matched = 0, un = [], units = 0, stock = 0;
        Object.keys(p.byName).forEach(function (k) {
          var e = p.byName[k];
          if (!e.units && !e.stock) return;
          if (D.nameMap[p.dist][k]) { matched++; units += e.units; stock += e.stock; }
          else un.push(e);
        });
        p.unmatched = un;
        var card = el("div", { class: "up-card" });
        card.appendChild(el("h3", { text: DISTS[p.dist] + " - through " + p.asOf.d + " " + MON[p.asOf.m - 1] + " " + p.asOf.y }));
        card.appendChild(el("p", { class: "muted", text: matched + " products matched, " + fmt(units) + " units sold, " + fmt(stock) + " in stock" + (un.length ? ", " + un.length + " not matched" : "") + "." }));
        if (un.length) {
          card.appendChild(el("p", { class: "hint", text: "Choose the product for each name below, or leave it as Ignore. Your choice is remembered for next time." }));
          var tb = el("div", { class: "up-un" });
          un.forEach(function (e) {
            var sel = el("select", { "aria-label": "Product for " + e.raw });
            sel.appendChild(el("option", { value: "", text: "Ignore" }));
            D.products.filter(function (x) { return x.is_active; }).forEach(function (x) { sel.appendChild(el("option", { value: String(x.id), text: x.name })); });
            mapSel.push({ dist: p.dist, key: norm(e.raw), raw: e.raw, sel: sel });
            tb.appendChild(el("div", { class: "up-row" }, [el("span", { class: "up-name", dir: "auto", text: e.raw + "  (" + fmt(e.units) + " units, " + fmt(e.stock) + " stock)" }), sel]));
          });
          card.appendChild(tb);
        }
        out.appendChild(card);
      });
      save.hidden = false;
    }

    save.addEventListener("click", async function () {
      save.disabled = true; read.disabled = true; showMsg("Saving...");
      try {
        // remember new mappings
        var newMaps = [];
        mapSel.forEach(function (m) {
          if (m.sel.value) { D.nameMap[m.dist][m.key] = Number(m.sel.value); newMaps.push({ dist: m.dist, raw_name: m.raw, product_id: Number(m.sel.value) }); }
        });
        if (newMaps.length) { var rm = await sb.from("dist_name_map").upsert(newMaps, { onConflict: "dist,raw_name" }); if (rm.error) throw rm.error; }
        var week = Number(weekSel.value), saved = null;
        for (var i = 0; i < parsed.length; i++) {
          var p = parsed[i], agg = {};
          Object.keys(p.byName).forEach(function (k) {
            var pid = D.nameMap[p.dist][k];
            if (!pid) return;
            var e = p.byName[k], a = agg[pid] || (agg[pid] = { units: 0, stock: 0 });
            a.units += e.units; a.stock += e.stock;
          });
          var month = monthKey(p.asOf.y, p.asOf.m), asOf = month.slice(0, 8) + pad(p.asOf.d);
          var s = await sb.from("dist_snapshots").upsert({ dist: p.dist, month: month, week_no: week, as_of: asOf, uploaded_at: new Date().toISOString() }, { onConflict: "dist,month,week_no" }).select("id").single();
          if (s.error) throw s.error;
          var del = await sb.from("dist_snapshot_items").delete().eq("snapshot_id", s.data.id);
          if (del.error) throw del.error;
          var rows = Object.keys(agg).filter(function (pid) { return agg[pid].units || agg[pid].stock; }).map(function (pid) {
            return { snapshot_id: s.data.id, product_id: Number(pid), units: agg[pid].units, stock: agg[pid].stock };
          });
          for (var b = 0; b < rows.length; b += 500) {
            var ins = await sb.from("dist_snapshot_items").insert(rows.slice(b, b + 500));
            if (ins.error) throw ins.error;
          }
          saved = { month: month, week: week };
        }
        close();
        D.month = saved.month; D.week = saved.week;
        await loadAll();
        D.month = saved.month; D.week = saved.week;
        await refresh();
        toast("Files saved");
      } catch (err) {
        showMsg("Could not save: " + (err.message || err), true);
        save.disabled = false; read.disabled = false;
      }
    });
  }

  /* ---------- wiring ---------- */
  C.ROUTES.dist = { title: "Distributors", load: loadRoute, render: function () { if (D.loaded) { renderFilters(); renderRoot(); } } };
  $("dist-upload").addEventListener("click", openUpload);
  $("dist-pdf").addEventListener("click", downloadPdf);
  $("dist-ppt").addEventListener("click", downloadPpt);
})();
