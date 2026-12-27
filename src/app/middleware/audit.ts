import type { NextFunction, Request, Response } from "express";
import { prisma } from "../lib/prisma.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// Frequent, low-value traffic that would bury the real changes.
const IGNORED = [
	/^\/auth\/refresh-token$/,
	/^\/notifications\//,
	/\/location$/,
	/^\/ai\/copilot\//,
	/^\/payments\/stripe\/webhook$/,
];

/** "/sales-orders/<id>/confirm" + PATCH → sales-orders, <id>, confirm. */
export const describeChange = (method: string, path: string) => {
	const parts = path.split("/").filter(Boolean);
	const entityId = parts.find((part) => UUID.test(part)) ?? null;
	const last = parts[parts.length - 1] ?? "";
	const verb =
		{ POST: "create", PATCH: "update", PUT: "update", DELETE: "delete" }[
			method
		] ?? method.toLowerCase();
	return {
		entity: (parts[0] ?? "").slice(0, 100),
		entityId,
		action: (parts.length > 1 && !UUID.test(last) ? last : verb).slice(0, 100),
	};
};

/** Records who changed what, after the response has been sent. */
export const audit = (req: Request, res: Response, next: NextFunction) => {
	const path = req.path;
	if (SAFE_METHODS.has(req.method) || IGNORED.some((rule) => rule.test(path))) {
		next();
		return;
	}
	res.on("finish", () => {
		if (res.statusCode >= 400) return;
		const actor = res.locals.actor;
		prisma.auditLog
			.create({
				data: {
					userId: req.user?.userId ?? actor?.id ?? null,
					userName: req.user?.name ?? actor?.name ?? null,
					role: req.user?.role ?? actor?.role ?? null,
					method: req.method,
					path: path.slice(0, 500),
					status: res.statusCode,
					...describeChange(req.method, path),
				},
			})
			.catch((error) => console.error("Audit log failed:", error));
	});
	next();
};
