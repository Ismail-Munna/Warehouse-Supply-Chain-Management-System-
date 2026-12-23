const BASE_URL = "https://warehouse-supply-chain-management-system.onrender.com/api/v1";

const ADMIN_EMAIL = "testeradmin@gmail.com";
const ADMIN_PASSWORD = "Tester@admin12345";

const endpoints = [
  "/auth/me", "/users", "/company", "/warehouses", "/categories", "/units",
  "/products", "/inventory", "/inventory/movements", "/suppliers",
  "/purchase-orders", "/grns", "/transfers", "/customers", "/sales-orders",
  "/shipments", "/invoices", "/notifications", "/dashboard",
  "/reports/stock", "/reports/movements", "/reports/dead-stock",
  "/reports/expiry", "/reports/purchases", "/reports/suppliers",
  "/reports/sales", "/forecasts"
];

async function runTests() {
  let cookieHeader = "";
  let token = "";
  console.log("🔐 Testing Login with testeradmin@gmail.com...");
  try {
    const loginRes = await fetch(`${BASE_URL}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
    });
    const loginData = await loginRes.json().catch(() => ({}));
    const setCookie = loginRes.headers.getSetCookie?.() || [];
    if (setCookie.length) {
      cookieHeader = setCookie.map((c) => c.split(";")[0]).join("; ");
    }
    token = loginData?.data?.accessToken || loginData?.accessToken || "";
    console.log(`POST /auth/login -> Status: ${loginRes.status}`);
    if (loginRes.status !== 200) {
      console.log("Login response:", JSON.stringify(loginData));
    }
  } catch (err) {
    console.log("Login failed:", err.message);
  }

  console.log("\n📋 Checking all GET endpoints...\n");
  for (const path of endpoints) {
    try {
      const res = await fetch(`${BASE_URL}${path}`, {
        method: "GET",
        headers: {
          "Content-Type": "application/json",
          ...(cookieHeader ? { Cookie: cookieHeader } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      const badge = res.status < 400 ? "✅" : res.status === 401 ? "🔒" : "❌";
      console.log(`${badge} GET ${path.padEnd(25)} -> ${res.status}`);
    } catch (err) {
      console.log(`💥 GET ${path.padEnd(25)} -> ERROR: ${err.message}`);
    }
  }
}

runTests();
