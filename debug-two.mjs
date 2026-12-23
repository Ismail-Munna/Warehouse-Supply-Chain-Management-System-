const BASE_URL = "https://warehouse-supply-chain-management-system.onrender.com/api/v1";
const ADMIN_EMAIL = "testeradmin@gmail.com";
const ADMIN_PASSWORD = "Tester@admin12345";

async function main() {
  const login = await fetch(`${BASE_URL}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  const cookies = (login.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).join("; ");
  const loginJson = await login.json().catch(() => ({}));
  const token = loginJson?.data?.accessToken || loginJson?.accessToken || "";
  const headers = {
    "Content-Type": "application/json",
    ...(cookies ? { Cookie: cookies } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };

  for (const p of ["/shipments", "/units"]) {
    const r = await fetch(`${BASE_URL}${p}`, { headers });
    console.log(`GET ${p} -> ${r.status}:`, (await r.text()).slice(0, 400));
  }

  const u = await fetch(`${BASE_URL}/units`, {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "TestKilogram", symbol: "kg" }),
  });
  console.log(`POST /units (kg) -> ${u.status}:`, (await u.text()).slice(0, 400));
}
main();
