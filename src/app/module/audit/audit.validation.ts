import * as z from "zod";
import { uuidParam } from "../../utils/validation.js";

const listAuditSchema = z.object({
	query: z.object({
		page: z.coerce.number().int().positive().optional(),
		limit: z.coerce.number().int().positive().max(100).optional(),
		entity: z.string().trim().min(1).max(100).optional(),
		entityId: z.string().trim().min(1).max(100).optional(),
		userId: uuidParam("user").optional(),
	}),
});

export const auditValidation = { listAuditSchema };
export type ListAuditQuery = z.infer<typeof listAuditSchema>["query"];
