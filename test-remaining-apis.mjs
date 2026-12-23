const BASE_URL = "https://warehouse-supply-chain-management-system.onrender.com/api/v1";
const ADMIN_EMAIL = "testeradmin@gmail.com";
const ADMIN_PASSWORD = "Tester@admin12345";

const SMOKE_UNIT_ID_TO_DELETE = "c3a13fad-4af1-49b2-85b0-a04bb8cc1ecd";
const RUN_CRUD_UNITS_CATEGORIES = true;
const RUN_WORKFLOW_PROBES = false; // true করলে PO/Transfer/SO/Adjustment রিকোয়েস্ট পাঠাবে

async function req(method, path, body, headers = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, json, text };
}

function pickId(res) {
  const d = res.json?.data;
  if (Array.isArray(d)) return d[0]?.id;
  if (Array.isArray(d?.items)) return d.items[0]?.id;
  return d?.id || res.json?.id;
}

async function main() {
  const report = { time: new Date().toISOString(), checks: [] };
  const log = (tag, method, path, status, note = "") => {
    console.log(`${tag} ${method.padEnd(6)} ${path.padEnd(54)} -> ${status} ${note}`);
    report.checks.push({ method, path, status, note });
  };

  // 1. Login
  const login = await req("POST", "/auth/login", { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
  const cookies = (login.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).join("; ");
  const token = login.json?.data?.accessToken || login.json?.accessToken || "";
  log(login.status === 200 ? "✅" : "❌", "POST", "/auth/login", login.status);
  if (login.status !== 200) return;

  const auth = {
    ...(cookies ? { Cookie: cookies } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };

  // 2. Delete previous SmokeKilogram unit if requested
  if (SMOKE_UNIT_ID_TO_DELETE) {
    const delOld = await req("DELETE", `/units/${SMOKE_UNIT_ID_TO_DELETE}`, undefined, auth);
    log(delOld.status < 500 ? "🧹" : "❌", "DELETE", `/units/${SMOKE_UNIT_ID_TO_DELETE}`, delOld.status);
  }

  // 3. Shipments raw check (520 diagnosis)
  const ship = await req("GET", "/shipments", undefined, auth);
  log(ship.status < 400 ? "✅" : "❌", "GET", "/shipments", ship.status, ship.status === 520 ? "(Origin/CF 520)" : "");

  // 4. Query params & sub-routes on existing IDs
  const prods = await req("GET", "/products?page=1&limit=5", undefined, auth);
  const prod = Array.isArray(prods.json?.data) ? prods.json.data[0] : prods.json?.data?.items?.[0];
  log(prods.status === 200 ? "✅" : "❌", "GET", "/products?page=1&limit=5", prods.status);
  if (prod?.barcode) {
    const bc = await req("GET", `/products/barcode/${encodeURIComponent(prod.barcode)}`, undefined, auth);
    log(bc.status < 500 ? "ℹ️" : "❌", "GET", `/products/barcode/${prod.barcode}`, bc.status);
  }

  const inv = await req("GET", "/inventory?page=1&limit=5", undefined, auth);
  log(inv.status === 200 ? "✅" : "❌", "GET", "/inventory?page=1&limit=5", inv.status);

  const mov = await req("GET", "/inventory/movements?page=1&limit=5", undefined, auth);
  log(mov.status === 200 ? "✅" : "❌", "GET", "/inventory/movements?page=1&limit=5", mov.status);

  const notifs = await req("GET", "/notifications?page=1&limit=5", undefined, auth);
  log(notifs.status === 200 ? "✅" : "❌", "GET", "/notifications?page=1&limit=5", notifs.status);

  // 5. Remaining empty-list detail routes if data exists
  for (const listPath of ["/transfers", "/sales-orders", "/invoices"]) {
    const r = await req("GET", listPath, undefined, auth);
    const id = pickId(r);
    if (id) {
      const d = await req("GET", `${listPath}/${id}`, undefined, auth);
      log(d.status < 400 ? "✅" : "⚠️", "GET", `${listPath}/${id}`, d.status);
    } else {
      log("⏭️", "GET", `${listPath}/:id`, 0, "no records yet");
    }
  }

  // 6. CRUD cycle on /units (POST -> GET -> PATCH -> DELETE)
  if (RUN_CRUD_UNITS_CATEGORIES) {
    const t = Date.now();
    const uPost = await req("POST", "/units", { name: `TmpUnit_${t}`, abbreviation: `u${String(t).slice(-3)}`, description: "temp" }, auth);
    const uId = pickId(uPost);
    log(uPost.status < 300 ? "✅" : "⚠️", "POST", "/units", uPost.status, uId ? `id=${uId}` : "");
    if (uId) {
      const uGet = await req("GET", `/units/${uId}`, undefined, auth);
      log(uGet.status < 400 ? "✅" : "⚠️", "GET", `/units/${uId}`, uGet.status);
      const uPatch = await req("PATCH", `/units/${uId}`, { description: "temp-updated" }, auth);
      log(uPatch.status < 300 ? "✅" : "⚠️", "PATCH", `/units/${uId}`, uPatch.status);
      const uDel = await req("DELETE", `/units/${uId}`, undefined, auth);
      log(uDel.status < 500 ? "🧹" : "❌", "DELETE", `/units/${uId}`, uDel.status);
    }

    const cPost = await req("POST", "/categories", { name: `TmpCat_${t}` }, auth);
    const cId = pickId(cPost);
    log(cPost.status < 300 ? "✅" : "⚠️", "POST", "/categories", cPost.status, cId ? `id=${cId}` : "");
    if (cId) {
      const cPatch = await req("PATCH", `/categories/${cId}`, { name: `TmpCatUpd_${t}` }, auth);
      log(cPatch.status < 300 ? "✅" : "⚠️", "PATCH", `/categories/${cId}`, cPatch.status);
      const cDel = await req("DELETE", `/categories/${cId}`, undefined, auth);
      log(cDel.status < 500 ? "🧹" : "❌", "DELETE", `/categories/${cId}`, cDel.status);
    }
  }

  // 7. Optional workflow validation probes (expect 400/422, NOT 500)
  if (RUN_WORKFLOW_PROBES) {
    for (const p of ["/purchase-orders", "/transfers", "/sales-orders", "/inventory/adjustments"]) {
      const r = await req("POST", p, {}, auth);
      log(r.status < 500 ? "ℹ️" : "❌", "POST", `${p} (empty-body probe)`, r.status);
    }
  }

  // 8. Negative & Auth checks
  const noAuth = await req("GET", "/auth/me");
  log(noAuth.status === 401 ? "✅" : "⚠️", "GET", "/auth/me (no auth)", noAuth.status);

  const badUuid = await req("GET", "/users/not-a-uuid", undefined, auth);
  log([400, 404].includes(badUuid.status) ? "✅" : "⚠️", "GET", "/users/not-a-uuid", badUuid.status);

  const fs = await import("node:fs");
  fs.writeFileSync("api-remaining-report.json", JSON.stringify(report, null, 2));
  console.log("\n💾 Saved api-remaining-report.json");
}

main();
