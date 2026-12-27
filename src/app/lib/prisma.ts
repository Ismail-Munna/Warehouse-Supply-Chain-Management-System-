import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../../generated/prisma/client.js";

const pool = new pg.Pool({
	connectionString: process.env.DATABASE_URL,
});

const adapter = new PrismaPg(pool);
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

/**
 * Remote/hosted Postgres can be slow enough that stock transactions (GRN,
 * putaway, dispatch, ...) exceed Prisma's 5s default interactive transaction
 * timeout. Allow up to 30s so valid operations are not rolled back mid-commit.
 */
export const stockTransactionOptions = {
	maxWait: 10_000,
	timeout: 30_000,
};

export const prisma =
	globalForPrisma.prisma ??
	new PrismaClient({
		adapter,
		transactionOptions: stockTransactionOptions,
	});

if (process.env.NODE_ENV !== "production") {
	globalForPrisma.prisma = prisma;
}
