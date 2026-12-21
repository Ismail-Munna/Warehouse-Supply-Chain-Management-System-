import { Router } from "express";
import { UserRole } from "../../../generated/prisma/enums.js";
import { auth } from "../../middleware/checkAuth.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { unitController } from "./unit.controller.js";
import { unitValidation } from "./unit.validation.js";

const router = Router();

router.get(
	"/",
	auth(
		UserRole.ADMIN,
		UserRole.PURCHASE_MANAGER,
		UserRole.WAREHOUSE_MANAGER,
		UserRole.WAREHOUSE_STAFF,
		UserRole.SALES_OFFICER,
	),
	validateRequest(unitValidation.listUnitsSchema),
	unitController.listUnits,
);

router.post(
	"/",
	auth(UserRole.ADMIN),
	validateRequest(unitValidation.createUnitSchema),
	unitController.createUnit,
);

router.patch(
	"/:id",
	auth(UserRole.ADMIN),
	validateRequest(unitValidation.updateUnitSchema),
	unitController.updateUnit,
);

export const UnitRoutes = router;
