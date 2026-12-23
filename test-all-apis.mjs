const BASE_URL = "https://warehouse-supply-chain-management-system.onrender.com/api/v1";
const ADMIN_EMAIL = "testeradmin@gmail.com";
const ADMIN_PASSWORD = "Tester@admin12345";
const RUN_SAFE_WRITE_SMOKE = false;

const getEndpoints = [
  "/auth/me",
  "/users",
  "/company",
  "/warehouses",
  "/categories",
  "/units",
  "/products",
  "/inventory",
  "/inventory/movements",
  "/suppliers",
  "/purchase-orders",
  "/grns",
  "/transfers",
  "/customers",
  "/sales-orders",
  "/shipments",
  "/invoices",
  "/notifications",
  "/dashboard",
  "/reports/stock",
  "/reports/movements",
  "/reports/dead-stock",
  "/reports/expiry",
  "/reports/purchases",
  "/reports/suppliers",
  "/reports/sales",
  "/forecasts",
];

const authNegativeChecks = [
  { method: "POST", path: "/auth/refresh-token", body: {} },
  { method: "POST", path: "/auth/forgot-password", body: { email: "nonexistent@example.com" } },
];

async function req(method, path, body, headers = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, json, text };
}

async function runAll() {
  const report = { baseUrl: BASE_URL, timestamp: new Date().toISOString(), results: [] };
  let cookieHeader = "";
  let token = "";

  const login = await req("POST", "/auth/login", { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
  const setCookie = login.headers.getSetCookie?.() || [];
  if (setCookie.length) cookieHeader = setCookie.map((c) => c.split(";")[0]).join("; ");
  token = login.json?.data?.accessToken || login.json?.accessToken || "";
  console.log(`🔐 POST /auth/login -> ${login.status}`);
  report.results.push({ method: "POST", path: "/auth/login", status: login.status });

  const authHeaders = {
    ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };

  const discoveredIds = {};
  for (const path of getEndpoints) {
    const r = await req("GET", path, undefined, authHeaders);
    const items = r.json?.data?.items || r.json?.data || [];
    if (Array.isArray(items) && items[0]?.id) {
      discoveredIds[path] = items[0].id;
    }
    const badge = r.status < 400 ? "✅" : r.status === 401 || r.status === 403 ? "🔒" : "❌";
    console.log(`${badge} GET ${path.padEnd(28)} -> ${r.status}`);
    report.results.push({ method: "GET", path, status: r.status });
  }

  const detailChecks = [
    discoveredIds["/users"] ? `/users/${discoveredIds["/users"]}` : null,
    discoveredIds["/warehouses"] ? `/warehouses/${discoveredIds["/warehouses"]}/locations` : null,
    discoveredIds["/products"] ? `/products/${discoveredIds["/products"]}` : null,
    discoveredIds["/suppliers"] ? `/suppliers/${discoveredIds["/suppliers"]}` : null,
    discoveredIds["/purchase-orders"] ? `/purchase-orders/${discoveredIds["/purchase-orders"]}` : null,
    discoveredIds["/grns"] ? `/grns/${discoveredIds["/grns"]}` : null,
    discoveredIds["/transfers"] ? `/transfers/${discoveredIds["/transfers"]}` : null,
    discoveredIds["/customers"] ? `/customers/${discoveredIds["/customers"]}` : null,
    discoveredIds["/sales-orders"] ? `/sales-orders/${discoveredIds["/sales-orders"]}` : null,
    discoveredIds["/sales-orders"] ? `/sales-orders/${discoveredIds["/sales-orders"]}/picking-list` : null,
    discoveredIds["/shipments"] ? `/shipments/${discoveredIds["/shipments"]}` : null,
    discoveredIds["/invoices"] ? `/invoices/${discoveredIds["/invoices"]}` : null,
    discoveredIds["/invoices"] ? `/invoices/${discoveredIds["/invoices"]}/payments` : null,
  ].filter(Boolean);

  console.log("\n🔎 Detail & Sub-routes:\n");
  for (const path of detailChecks) {
    const r = await req("GET", path, undefined, authHeaders);
    const badge = r.status < 400 ? "✅" : r.status === 404 ? "⚠️" : "❌";
    console.log(`${badge} GET ${path.padEnd(48)} -> ${r.status}`);
    report.results.push({ method: "GET", path, status: r.status });
  }

  const exportChecks = [
    "/reports/stock/export?format=xlsx",
    "/reports/stock/export?format=pdf",
  ];
  console.log("\n📤 Exports:\n");
  for (const path of exportChecks) {
    const r = await req("GET", path, undefined, authHeaders);
    const badge = r.status < 400 ? "✅" : "❌";
    console.log(`${badge} GET ${path.padEnd(48)} -> ${r.status}`);
    report.results.push({ method: "GET", path, status: r.status });
  }

  console.log("\n🛡️ Auth sanity checks:\n");
  for (const chk of authNegativeChecks) {
    const r = await req(chk.method, chk.path, chk.body, authHeaders);
    console.log(`ℹ️  ${chk.method} ${chk.path.padEnd(32)} -> ${r.status}`);
    report.results.push({ ...chk, status: r.status });
  }

  if (RUN_SAFE_WRITE_SMOKE) {
    console.log("\n✍️  Safe Write Smoke (/units):\n");
    const created = await req("POST", "/units", { name: `SmokeUnit_${Date.now()}`, symbol: "su" }, authHeaders);
    console.log(`POST /units -> ${created.status}`);
    const unitId = created.json?.data?.id || created.json?.id;
    if (unitId) {
      const patched = await req("PATCH", `/units/${unitId}`, { name: "SmokeUnitUpdated" }, authHeaders);
      console.log(`PATCH /units/${unitId} -> ${patched.status}`);
    }
  }

  const fs = await import("node:fs");
  fs.writeFileSync("api-test-report.json", JSON.stringify(report, null, 2));
  console.log("\n💾 Saved report to api-test-report.json");
}

runAll();
