import { Router } from "express";
import { UserRole } from "../../../generated/prisma/enums.js";
import { auth } from "../../middleware/checkAuth.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { locationController } from "./location.controller.js";
import { locationValidation } from "./location.validation.js";

const router = Router();

router.patch(
	"/:id",
	auth(UserRole.ADMIN),
	validateRequest(locationValidation.updateLocationSchema),
	locationController.updateLocation,
);

router.delete(
	"/:id",
	auth(UserRole.ADMIN),
	validateRequest(locationValidation.locationIdSchema),
	locationController.deleteLocation,
);

export const LocationRoutes = router;
