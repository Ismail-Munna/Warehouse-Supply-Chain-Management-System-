import fs from "node:fs";

const BASE_URL = "https://warehouse-supply-chain-management-system.onrender.com/api/v1";
const ADMIN_EMAIL = "testeradmin@gmail.com";
const ADMIN_PASSWORD = "Tester@admin12345";

// প্রয়োজনমতো অন্য রোলের ক্রেডেনশিয়াল বসান
const ROLE_USERS = {
  // purchaseManager: { email: "", password: "" },
  // warehouseManager: { email: "", password: "" },
  // warehouseStaff: { email: "", password: "" },
  // salesOfficer: { email: "", password: "" },
  // driver: { email: "", password: "" },
  // supplier: { email: "", password: "" },
  // customer: { email: "", password: "" },
};

const RUN_UPLOAD_PROBES = true;
const RUN_AUTH_MUTATIONS = false; // true করলে password change ও logout টেস্ট করবে
const RUN_WORKFLOW_DRY_PROBES = true;

async function req(method, path, body, headers = {}, isFormData = false) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: isFormData
      ? headers
      : { "Content-Type": "application/json", ...headers },
    ...(body !== undefined
      ? { body: isFormData ? body : JSON.stringify(body) }
      : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, json, text };
}

async function login(email, password) {
  const r = await req("POST", "/auth/login", { email, password });
  const cookies = (r.headers.getSetCookie?.() || []).map((c) => c.split(";")[0]).join("; ");
  const token = r.json?.data?.accessToken || r.json?.accessToken || "";
  return {
    status: r.status,
    headers: {
      ...(cookies ? { Cookie: cookies } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  };
}

function makeTinyPngBlob() {
  // 1x1 transparent PNG
  const b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
  const bytes = Buffer.from(b64, "base64");
  return new Blob([bytes], { type: "image/png" });
}

async function main() {
  const report = { time: new Date().toISOString(), checks: [] };
  const log = (tag, method, path, status, note = "") => {
    console.log(`${tag} ${method.padEnd(6)} ${path.padEnd(52)} -> ${status} ${note}`);
    report.checks.push({ method, path, status, note });
  };

  // 1. Admin login
  const admin = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
  log(admin.status === 200 ? "✅" : "❌", "POST", "/auth/login (admin)", admin.status);
  if (admin.status !== 200) return;

  // 2. RBAC & Scope checks
  console.log("\n🛡️ RBAC Checks:\n");
  for (const [role, cred] of Object.entries(ROLE_USERS)) {
    if (!cred?.email || !cred?.password) continue;
    const s = await login(cred.email, cred.password);
    log(s.status === 200 ? "✅" : "❌", "POST", `/auth/login (${role})`, s.status);
    if (s.status === 200) {
      const usersRes = await req("GET", "/users", undefined, s.headers);
      log(usersRes.status === 403 ? "✅" : "⚠️", "GET", `/users as ${role} (expect 403)`, usersRes.status);

      const companyRes = await req("GET", "/company", undefined, s.headers);
      log(companyRes.status < 500 ? "ℹ️" : "❌", "GET", `/company as ${role}`, companyRes.status);
    }
  }

  // 3. Multipart upload probes
  if (RUN_UPLOAD_PROBES) {
    console.log("\n📎 Multipart Upload Probes:\n");
    const fd1 = new FormData();
    fd1.append("file", makeTinyPngBlob(), "avatar.png");
    const up1 = await req("PATCH", "/users/me/profile-image", fd1, admin.headers, true);
    log(up1.status < 500 ? "ℹ️" : "❌", "PATCH", "/users/me/profile-image", up1.status, up1.text.slice(0, 120));

    const ships = await req("GET", "/shipments", undefined, admin.headers);
    const shipId = ships.json?.data?.[0]?.id || ships.json?.data?.items?.[0]?.id;
    if (shipId) {
      const fd2 = new FormData();
      fd2.append("file", makeTinyPngBlob(), "proof.png");
      const up2 = await req("POST", `/shipments/${shipId}/proof`, fd2, admin.headers, true);
      log(up2.status < 500 ? "ℹ️" : "❌", "POST", `/shipments/${shipId}/proof`, up2.status, up2.text.slice(0, 120));
    } else {
      log("⏭️", "POST", "/shipments/:id/proof", 0, "no shipment id");
    }
  }

  // 4. Workflow dry validation probes (expect 400/404/422, NOT 500)
  if (RUN_WORKFLOW_DRY_PROBES) {
    console.log("\n⚙️ Workflow Route Probes:\n");
    const probes = [
      ["POST", "/purchase-orders", {}],
      ["POST", "/grns", {}],
      ["POST", "/transfers", {}],
      ["POST", "/sales-orders", {}],
      ["POST", "/inventory/adjustments", {}],
      ["POST", "/invoices", {}],
    ];
    for (const [m, p, b] of probes) {
      const r = await req(m, p, b, admin.headers);
      log(r.status < 500 ? "ℹ️" : "❌", m, `${p} (schema probe)`, r.status);
    }
  }

  // 5. Optional auth mutations (change-password -> revert -> logout)
  if (RUN_AUTH_MUTATIONS) {
    console.log("\n🔐 Auth Mutation Checks:\n");
    const tempPass = `${ADMIN_PASSWORD}#tmp`;
    const chg = await req("PATCH", "/auth/change-password", {
      currentPassword: ADMIN_PASSWORD,
      newPassword: tempPass,
    }, admin.headers);
    log(chg.status < 500 ? "ℹ️" : "❌", "PATCH", "/auth/change-password", chg.status);

    if (chg.status < 300) {
      const revert = await req("PATCH", "/auth/change-password", {
        currentPassword: tempPass,
        newPassword: ADMIN_PASSWORD,
      }, admin.headers);
      log(revert.status < 500 ? "ℹ️" : "❌", "PATCH", "/auth/change-password (revert)", revert.status);
    }

    const lo = await req("POST", "/auth/logout", {}, admin.headers);
    log(lo.status < 500 ? "ℹ️" : "❌", "POST", "/auth/logout", lo.status);
  }

  fs.writeFileSync("api-extra-report.json", JSON.stringify(report, null, 2));
  console.log("\n💾 Saved api-extra-report.json");
}

main();
