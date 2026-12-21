import { Router } from "express";
import { UserRole } from "../../../generated/prisma/enums.js";
import { auth } from "../../middleware/checkAuth.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { categoryController } from "./category.controller.js";
import { categoryValidation } from "./category.validation.js";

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
	validateRequest(categoryValidation.listCategoriesSchema),
	categoryController.listCategories,
);

router.post(
	"/",
	auth(UserRole.ADMIN),
	validateRequest(categoryValidation.createCategorySchema),
	categoryController.createCategory,
);

router.patch(
	"/:id",
	auth(UserRole.ADMIN),
	validateRequest(categoryValidation.updateCategorySchema),
	categoryController.updateCategory,
);

export const CategoryRoutes = router;
