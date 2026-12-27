import { Router } from "express";
import { UserRole } from "../../../generated/prisma/enums.js";
import { auth } from "../../middleware/checkAuth.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { auditController } from "./audit.controller.js";
import { auditValidation } from "./audit.validation.js";

const router = Router();

router.get(
	"/",
	auth(UserRole.ADMIN),
	validateRequest(auditValidation.listAuditSchema),
	auditController.listAudit,
);

export const AuditRoutes = router;
