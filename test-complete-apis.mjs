const BASE_URL = "https://warehouse-supply-chain-management-system.onrender.com/api/v1";
const ADMIN_EMAIL = "testeradmin@gmail.com";
const ADMIN_PASSWORD = "Tester@admin12345";

// লাইভ ডেটাবেসে নতুন রেকর্ড/স্টক বদলাতে চাইলে true করুন
const RUN_SAFE_CRUD = true;
const RUN_WRITE_FLOWS = false;

const getEndpoints = [
  "/auth/me", "/users", "/company", "/warehouses", "/categories", "/units",
  "/products", "/inventory", "/inventory/movements", "/suppliers",
  "/purchase-orders", "/grns", "/transfers", "/customers", "/sales-orders",
  "/shipments", "/invoices", "/notifications", "/dashboard",
  "/reports/stock", "/reports/movements", "/reports/dead-stock",
  "/reports/expiry", "/reports/purchases", "/reports/suppliers",
  "/reports/sales", "/forecasts"
];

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
  const report = { time: new Date().toISOString(), results: [] };
  const log = (tag, method, path, status, note = "") => {
    console.log(`${tag} ${method.padEnd(6)} ${path.padEnd(52)} -> ${status} ${note}`);
    report.results.push({ method, path, status, note });
  };

  // 1. Unauthenticated guard
  const unauth = await req("GET", "/users");
  log(unauth.status === 401 ? "✅" : "⚠️", "GET", "/users (unauthenticated)", unauth.status);

  // 2. Login
  const login = await req("POST", "/auth/login", { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
  const cookies = (login.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).join("; ");
  const token = login.json?.data?.accessToken || login.json?.accessToken || "";
  log(login.status === 200 ? "✅" : "❌", "POST", "/auth/login", login.status);
  if (login.status !== 200) return;

  const authHeaders = {
    ...(cookies ? { Cookie: cookies } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };

  // 3. All GET lists & reports + ID discovery
  const ids = {};
  for (const path of getEndpoints) {
    const r = await req("GET", path, undefined, authHeaders);
    const id = pickId(r);
    if (id) ids[path] = id;
    log(r.status === 200 ? "✅" : "❌", "GET", path, r.status, id ? `id=${id}` : "empty");
  }

  // 4. All Detail & Sub-routes
  const detailRoutes = [
    ids["/users"] ? `/users/${ids["/users"]}` : null,
    ids["/warehouses"] ? `/warehouses/${ids["/warehouses"]}/locations` : null,
    ids["/products"] ? `/products/${ids["/products"]}` : null,
    ids["/suppliers"] ? `/suppliers/${ids["/suppliers"]}` : null,
    ids["/purchase-orders"] ? `/purchase-orders/${ids["/purchase-orders"]}` : null,
    ids["/grns"] ? `/grns/${ids["/grns"]}` : null,
    ids["/transfers"] ? `/transfers/${ids["/transfers"]}` : null,
    ids["/customers"] ? `/customers/${ids["/customers"]}` : null,
    ids["/sales-orders"] ? `/sales-orders/${ids["/sales-orders"]}` : null,
    ids["/sales-orders"] ? `/sales-orders/${ids["/sales-orders"]}/picking-list` : null,
    ids["/shipments"] ? `/shipments/${ids["/shipments"]}` : null,
    ids["/invoices"] ? `/invoices/${ids["/invoices"]}` : null,
    ids["/invoices"] ? `/invoices/${ids["/invoices"]}/payments` : null,
  ].filter(Boolean);

  console.log("\n🔎 Detail & Sub-routes:\n");
  for (const path of detailRoutes) {
    const r = await req("GET", path, undefined, authHeaders);
    log(r.status < 400 ? "✅" : "⚠️", "GET", path, r.status);
  }

  // 5. Exports & Invalid ID checks
  console.log("\n📤 Exports & Validation:\n");
  for (const p of ["/reports/stock/export?format=xlsx", "/reports/stock/export?format=pdf"]) {
    const r = await req("GET", p, undefined, authHeaders);
    log(r.status === 200 ? "✅" : "❌", "GET", p, r.status);
  }
  const bad = await req("GET", "/products/00000000-0000-0000-0000-000000000000", undefined, authHeaders);
  log([400, 404].includes(bad.status) ? "✅" : "⚠️", "GET", "/products/<invalid-uuid>", bad.status);

  // 6. Auth sanity checks (refresh + forgot)
  console.log("\n🛡️ Auth sanity:\n");
  for (const [p, b] of [
    ["/auth/refresh-token", {}],
    ["/auth/forgot-password", { email: ADMIN_EMAIL }],
  ]) {
    const r = await req("POST", p, b, authHeaders);
    log(r.status < 500 ? "✅" : "❌", "POST", p, r.status);
  }

  // 7. Safe CRUD smoke (/units & /categories)
  if (RUN_SAFE_CRUD) {
    console.log("\n✍️  Safe CRUD Smoke:\n");
    const stamp = Date.now();
    const uCreate = await req("POST", "/units", { name: `SmokeUnit_${stamp}`, symbol: `u${String(stamp).slice(-3)}` }, authHeaders);
    const uId = pickId(uCreate);
    log(uCreate.status < 300 ? "✅" : "⚠️", "POST", "/units", uCreate.status, uId ? `id=${uId}` : "");
    if (uId) {
      const uPatch = await req("PATCH", `/units/${uId}`, { name: `SmokeUnitUpd_${stamp}` }, authHeaders);
      log(uPatch.status < 300 ? "✅" : "⚠️", "PATCH", `/units/${uId}`, uPatch.status);
      const uDel = await req("DELETE", `/units/${uId}`, undefined, authHeaders);
      log(uDel.status < 500 ? "ℹ️" : "❌", "DELETE", `/units/${uId}`, uDel.status);
    }

    const cCreate = await req("POST", "/categories", { name: `SmokeCat_${stamp}` }, authHeaders);
    const cId = pickId(cCreate);
    log(cCreate.status < 300 ? "✅" : "⚠️", "POST", "/categories", cCreate.status, cId ? `id=${cId}` : "");
    if (cId) {
      const cPatch = await req("PATCH", `/categories/${cId}`, { name: `SmokeCatUpd_${stamp}` }, authHeaders);
      log(cPatch.status < 300 ? "✅" : "⚠️", "PATCH", `/categories/${cId}`, cPatch.status);
    }
  }

  // 8. Optional Write/Workflow probes (disabled by default)
  if (RUN_WRITE_FLOWS) {
    console.log("\n⚙️  Workflow Probes (dry/schema checks):\n");
    const probes = [
      ["POST", "/inventory/adjustments", {}],
      ["POST", "/purchase-orders", {}],
      ["POST", "/grns", {}],
      ["POST", "/transfers", {}],
      ["POST", "/sales-orders", {}],
    ];
    for (const [m, p, b] of probes) {
      const r = await req(m, p, b, authHeaders);
      log(r.status < 500 ? "ℹ️" : "❌", m, `${p} (expect 400/422)`, r.status);
    }
  }

  const fs = await import("node:fs");
  fs.writeFileSync("api-complete-report.json", JSON.stringify(report, null, 2));
  console.log("\n💾 Saved api-complete-report.json");
}

main();
