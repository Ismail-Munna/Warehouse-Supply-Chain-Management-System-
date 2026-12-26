import { Router } from "express";
import { UserRole } from "../../../generated/prisma/enums.js";
import { auth } from "../../middleware/checkAuth.js";
import { rateLimit } from "../../middleware/rateLimit.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { aiController } from "./ai.controller.js";
import { aiValidation } from "./ai.validation.js";

const router = Router();

const {
	ADMIN,
	PURCHASE_MANAGER,
	WAREHOUSE_MANAGER,
	WAREHOUSE_STAFF,
	SALES_OFFICER,
} = UserRole;

// LLM calls cost money and time: limit them per user.
const llmLimiter = rateLimit({
	windowSeconds: 60,
	max: 20,
	keyPrefix: "ai-llm",
	perUser: true,
});
const agentLimiter = rateLimit({
	windowSeconds: 300,
	max: 5,
	keyPrefix: "ai-agent",
	perUser: true,
});

router.get("/status", auth(), aiController.status);
router.get(
	"/usage",
	auth(ADMIN),
	validateRequest(aiValidation.usageSchema),
	aiController.usage,
);

// Restock Agent (A, PM)
router.post(
	"/restock-agent/run",
	auth(ADMIN, PURCHASE_MANAGER),
	agentLimiter,
	validateRequest(aiValidation.runRestockSchema),
	aiController.runRestockAgent,
);
router.get(
	"/restock-agent/suggestions",
	auth(ADMIN, PURCHASE_MANAGER),
	validateRequest(aiValidation.restockSuggestionsSchema),
	aiController.getRestockSuggestions,
);
router.get(
	"/restock-agent/runs",
	auth(ADMIN, PURCHASE_MANAGER),
	validateRequest(aiValidation.listRunsSchema),
	aiController.listRuns,
);
router.get(
	"/restock-agent/runs/:id",
	auth(ADMIN, PURCHASE_MANAGER),
	validateRequest(aiValidation.idSchema),
	aiController.getRun,
);

// Anomaly detection (A, WM)
router.post(
	"/anomalies/scan",
	auth(ADMIN, WAREHOUSE_MANAGER),
	agentLimiter,
	validateRequest(aiValidation.scanAnomaliesSchema),
	aiController.scanAnomalies,
);
router.get(
	"/anomalies",
	auth(ADMIN, WAREHOUSE_MANAGER),
	validateRequest(aiValidation.listAnomaliesSchema),
	aiController.listAnomalies,
);
router.get(
	"/anomalies/:id",
	auth(ADMIN, WAREHOUSE_MANAGER),
	validateRequest(aiValidation.idSchema),
	aiController.getAnomaly,
);
router.patch(
	"/anomalies/:id/review",
	auth(ADMIN, WAREHOUSE_MANAGER),
	validateRequest(aiValidation.reviewAnomalySchema),
	aiController.reviewAnomaly,
);

// Ops Copilot (internal roles except Driver)
const copilotRoles = [
	ADMIN,
	PURCHASE_MANAGER,
	WAREHOUSE_MANAGER,
	WAREHOUSE_STAFF,
	SALES_OFFICER,
];
router.post(
	"/copilot/chat",
	auth(...copilotRoles),
	llmLimiter,
	validateRequest(aiValidation.chatSchema),
	aiController.chat,
);
router.post(
	"/copilot/chat/stream",
	auth(...copilotRoles),
	llmLimiter,
	validateRequest(aiValidation.chatSchema),
	aiController.chatStream,
);
router.get(
	"/copilot/conversations",
	auth(...copilotRoles),
	validateRequest(aiValidation.listConversationsSchema),
	aiController.listConversations,
);
router.get(
	"/copilot/conversations/:id",
	auth(...copilotRoles),
	validateRequest(aiValidation.idSchema),
	aiController.getConversation,
);

export const AiRoutes = router;
