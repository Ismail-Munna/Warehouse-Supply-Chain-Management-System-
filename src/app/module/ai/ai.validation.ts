import * as z from "zod";
import {
	AgentRunStatus,
	AnomalySeverity,
	AnomalyStatus,
	AnomalyType,
} from "../../../generated/prisma/enums.js";
import { uuidParam } from "../../utils/validation.js";

const pageQuery = {
	page: z.coerce.number().int().positive().optional(),
	limit: z.coerce.number().int().positive().max(100).optional(),
};

const idParams = z.object({ id: uuidParam("record") });

const runRestockSchema = z.object({
	body: z
		.object({ warehouseId: uuidParam("warehouse").optional() })
		.optional()
		.default({}),
});

const restockSuggestionsSchema = z.object({
	query: z.object({ warehouseId: uuidParam("warehouse").optional() }),
});

const listRunsSchema = z.object({
	query: z.object({ ...pageQuery, status: z.enum(AgentRunStatus).optional() }),
});

const scanAnomaliesSchema = z.object({
	body: z
		.object({ windowDays: z.number().int().min(1).max(90).optional() })
		.optional()
		.default({}),
});

const listAnomaliesSchema = z.object({
	query: z.object({
		...pageQuery,
		status: z.enum(AnomalyStatus).optional(),
		severity: z.enum(AnomalySeverity).optional(),
		type: z.enum(AnomalyType).optional(),
		warehouseId: uuidParam("warehouse").optional(),
	}),
});

const reviewAnomalySchema = z.object({
	params: idParams,
	body: z.object({
		status: z.enum(["CONFIRMED", "FALSE_ALARM"]),
		note: z.string().trim().max(2000).optional(),
	}),
});

const chatSchema = z.object({
	body: z.object({
		message: z.string().trim().min(1, "Message is required").max(2000),
		conversationId: uuidParam("conversation").optional(),
	}),
});

const usageSchema = z.object({
	query: z.object({
		days: z.coerce.number().int().min(1).max(365).optional(),
	}),
});

const listConversationsSchema = z.object({ query: z.object(pageQuery) });

const idSchema = z.object({ params: idParams });

export const aiValidation = {
	runRestockSchema,
	restockSuggestionsSchema,
	listRunsSchema,
	scanAnomaliesSchema,
	listAnomaliesSchema,
	reviewAnomalySchema,
	chatSchema,
	usageSchema,
	listConversationsSchema,
	idSchema,
};
