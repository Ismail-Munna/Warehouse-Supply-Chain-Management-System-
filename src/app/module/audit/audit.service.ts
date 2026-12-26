import { prisma } from "../../lib/prisma.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import type { ListAuditQuery } from "./audit.validation.js";

const listAudit = async (query: ListAuditQuery) => {
	const { page, limit, skip } = getPagination(query);
	const where = {
		...(query.entity ? { entity: query.entity } : {}),
		...(query.entityId ? { entityId: query.entityId } : {}),
		...(query.userId ? { userId: query.userId } : {}),
	};
	const [data, total] = await Promise.all([
		prisma.auditLog.findMany({
			where,
			orderBy: { createdAt: "desc" },
			skip,
			take: limit,
		}),
		prisma.auditLog.count({ where }),
	]);
	return { data, meta: buildMeta(page, limit, total) };
};

export const auditService = { listAudit };
