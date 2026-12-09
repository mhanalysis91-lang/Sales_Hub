// Supabase Edge Function: crm-pull
// Pulls ONE month x ONE line from the PulpoPharma "Sales Analysis" report and stores it in public.sales_monthly.
// Admin-only. Secrets (set in Supabase dashboard): CRM_USER, CRM_PASS, CRM_ATYPE (optional, default "admin"), CRM_BASE (optional).
// Body: { year: 2026, month: 1..12, line_id: 1..4, kind?: "v" | "u" }   v = values (default), u = units
import { createClient } from "npm:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// Sales Hub line id -> CRM team id, CRM "div" (country node) and CRM product ids
const LINES: Record<number, { team: number; div: number; products: number[] }> = {
  1: { team: 1, div: 1, products: [1, 10, 33, 34, 52, 53] },
  2: { team: 3, div: 2, products: [2, 3, 14, 25, 27, 48, 50] },
  3: { team: 4, div: 3, products: [13, 20, 26, 31, 36, 41, 44, 54, 73, 77] },
  4: { team: 10, div: 478, products: [4, 5, 12, 16, 17, 19, 21, 23, 24, 28, 29, 32, 35, 37, 38, 39, 40, 47, 49, 51, 55, 56, 57, 58, 59, 60, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 74, 75, 76, 78] },
};

const BASE = (Deno.env.get("CRM_BASE") ?? "https://pulpo-cira.cloud/2026/crm/").replace(/\/?$/, "/");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Crm {
  cookie = "";
  private absorb(res: Response) {
    const sc = res.headers.get("set-cookie");
    const m = sc?.match(/PHPSESSID=[^;]+/);
    if (m) this.cookie = m[0];
  }
  async get(path: string, referer?: string) {
    const res = await fetch(BASE + path, {
      headers: { Cookie: this.cookie, ...(referer ? { Referer: BASE + referer } : {}), "User-Agent": "Mozilla/5.0" },
      redirect: "follow",
    });
    this.absorb(res);
    if (res.status === 403 || res.status === 429) throw new Error(`CRM blocked the request (HTTP ${res.status}) - IP block or rate limit`);
    return await res.text();
  }
  async login() {
    await this.get("");
    const body = new URLSearchParams({
      uname: Deno.env.get("CRM_USER") ?? "",
      upass: Deno.env.get("CRM_PASS") ?? "",
      atype: Deno.env.get("CRM_ATYPE") ?? "admin",
      page: "0",
      button: "Login",
    });
    const res = await fetch(BASE + "index.php", {
      method: "POST",
      headers: { Cookie: this.cookie, "Content-Type": "application/x-www-form-urlencoded", Referer: BASE, "User-Agent": "Mozilla/5.0" },
      body,
      redirect: "follow",
    });
    this.absorb(res);
    await res.text();
    const check = await this.get("reports.php");
    if (check.includes('name="uname"')) throw new Error("CRM login failed (check CRM_USER / CRM_PASS / CRM_ATYPE)");
  }
  async logout() {
    try { await this.get("logout.php"); } catch { /* ignore */ }
  }
}

type Row = { territory: string; rep: string; product: string; s: number; t: number };

// The CRM returns sloppy HTML (unclosed td/th/tr), so a DOM parser builds a different tree than a browser.
// We split the raw text on each main report row and read the first numbers table of each row instead.
function parseReport(html: string) {
  const strip = (x: string) => x.replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
  const segs = html.split(/<tr\s+align\s*=\s*["']?center["']?[^>]*>/i).slice(1);
  const rows: Row[] = [];
  let mode = "", terr = "", rep = "";
  const cprod: Record<string, [number, number]> = {};
  const tprod: Record<string, [number, number]> = {};
  for (const seg of segs) {
    const m = seg.match(/^\s*<td[^>]*>([^<]*)/i);
    if (!m) continue;
    const type = m[1].trim();
    if (type === "#") continue;
    const ti = seg.search(/<table/i);
    const head = ti < 0 ? seg : seg.slice(0, ti);
    const nobrs = [...head.matchAll(/<nobr>([\s\S]*?)<\/nobr>/gi)].map((x) => strip(x[1]));
    const name = nobrs[0] ?? "";
    const tb = seg.match(/<table[^>]*>([\s\S]*?)<\/table>/i);
    if (!tb) continue;
    const nums = [...tb[1].matchAll(/<th[^>]*>\s*(-?[\d,]+(?:\.\d+)?)\s*(?=<)/gi)].map((x) => parseFloat(x[1].replace(/,/g, "")));
    const s = nums[0] ?? 0, t = nums[1] ?? 0;
    if (type === "T") { mode = "T"; terr = name; rep = nobrs[1] ?? ""; }
    else if (type === "C") { mode = "C"; }
    else if (type !== "") { mode = "O"; }
    else if (mode === "T") {
      rows.push({ territory: terr, rep, product: name, s, t });
      const a = (tprod[name] ??= [0, 0]); a[0] += s; a[1] += t;
    } else if (mode === "C") { cprod[name] = [s, t]; }
  }
  // Sales on bricks that belong to no territory: line total minus sum of territories (ignore rounding noise)
  for (const p in cprod) {
    const a = tprod[p] ?? [0, 0];
    const s = cprod[p][0] - a[0], t = cprod[p][1] - a[1];
    if (Math.abs(s) > 10 || Math.abs(t) > 10) rows.push({ territory: "(Unassigned)", rep: "", product: p, s, t });
  }
  const lineS = Object.values(cprod).reduce((x, v) => x + v[0], 0);
  const lineT = Object.values(cprod).reduce((x, v) => x + v[1], 0);
  return { sawHeader: html.includes("Territory Name"), rows, lineS, lineT };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const url = Deno.env.get("SUPABASE_URL")!;
  const authed = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: isAdmin, error: aerr } = await authed.rpc("is_admin");
  if (aerr || isAdmin !== true) return json({ error: "Admins only" }, 403);

  let p: { year?: number; month?: number; line_id?: number; kind?: string };
  try { p = await req.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const year = Number(p.year), month = Number(p.month), lineId = Number(p.line_id), kind = p.kind === "u" ? "u" : "v";
  const L = LINES[lineId];
  if (!L || !(year >= 2020 && year <= 2100) || !(month >= 1 && month <= 12)) return json({ error: "Bad year / month / line_id" }, 400);
  if (!Deno.env.get("CRM_USER") || !Deno.env.get("CRM_PASS")) return json({ error: "CRM_USER / CRM_PASS secrets are not set" }, 500);

  const crm = new Crm();
  try {
    await crm.login();
    const q = new URLSearchParams({ team: String(L.team), qyear: String(year), div: String(L.div), grouplevel: "4" });
    q.set(kind === "u" ? "factor_u" : "factor_v", "1");
    q.set(`month_${month - 1}`, String(month - 1)); // the CRM numbers months from 0 (January = 0)
    L.products.forEach((id) => q.set(`product_${id}`, String(id)));
    const search = "report_sales_analysis_emp_search.php";
    await crm.get(search);
    await sleep(1500);
    const html = await crm.get("report_sales_analysis_emp.php?" + q.toString(), search);
    if (html.includes('name="uname"')) throw new Error("CRM session expired");
    const rep = parseReport(html);
    if (!rep.sawHeader) throw new Error("Report table not found in CRM response");

    const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const keep = rep.rows.filter((r) => r.s !== 0 || r.t !== 0);
    if (kind === "v") {
      const { error: de } = await admin.from("sales_monthly").delete().eq("year", year).eq("month", month).eq("line_id", lineId);
      if (de) throw new Error("delete: " + de.message);
    }
    const rowsOut = keep.map((r) =>
      kind === "v"
        ? { year, month, line_id: lineId, territory: r.territory, rep_name: r.rep, product_name: r.product, sales_value: r.s, target_value: r.t }
        : { year, month, line_id: lineId, territory: r.territory, rep_name: r.rep, product_name: r.product, sales_units: r.s, target_units: r.t }
    );
    for (let i = 0; i < rowsOut.length; i += 500) {
      const { error } = await admin.from("sales_monthly").upsert(rowsOut.slice(i, i + 500), { onConflict: "year,month,line_id,territory,product_name" });
      if (error) throw new Error("upsert: " + error.message);
    }
    return json({ ok: true, year, month, line_id: lineId, kind, rows: rowsOut.length, line_sales: rep.lineS, line_target: rep.lineT,
      stored_sales: Math.round(keep.reduce((a, r) => a + r.s, 0)) });
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message ?? e) }, 502);
  } finally {
    await crm.logout();
  }
});
