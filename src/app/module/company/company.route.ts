import { Router } from "express";
import { UserRole } from "../../../generated/prisma/enums.js";
import { auth } from "../../middleware/checkAuth.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { companyController } from "./company.controller.js";
import { companyValidation } from "./company.validation.js";

const router = Router();

router.get("/", auth(UserRole.ADMIN), companyController.getCompany);

router.patch(
	"/",
	auth(UserRole.ADMIN),
	validateRequest(companyValidation.updateCompanySchema),
	companyController.updateCompany,
);

export const CompanyRoutes = router;
