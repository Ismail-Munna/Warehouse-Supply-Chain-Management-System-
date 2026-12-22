import "dotenv/config";
// Adjust the import below if your singleton lives at src/app/utils/prisma.ts or src/generated/prisma/client.js
const mod = await import("./src/app/lib/prisma.ts").catch(() => import("./src/app/utils/prisma.ts"));
const prisma = mod.prisma ?? mod.default;
const users = await prisma.user.findMany({
where: { email: { in: ["testeradmin@gmail.com", "smoke-mgr@example.com"] } },
select: { id: true, email: true, role: true, status: true, passwordHash: true }
});
console.log(users.map(u => ({ id: u.id, email: u.email, role: u.role, status: u.status, hasHash: Boolean(u.passwordHash) })));
await prisma.$disconnect();
