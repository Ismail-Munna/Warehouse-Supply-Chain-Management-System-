import { Router } from "express";
import { UserRole } from "../../../generated/prisma/enums.js";
import { auth } from "../../middleware/checkAuth.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { locationController } from "../location/location.controller.js";
import { locationValidation } from "../location/location.validation.js";
import { warehouseController } from "./warehouse.controller.js";
import { warehouseValidation } from "./warehouse.validation.js";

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
	validateRequest(warehouseValidation.listWarehousesSchema),
	warehouseController.listWarehouses,
);

router.get(
	"/options",
	auth(
		UserRole.ADMIN,
		UserRole.PURCHASE_MANAGER,
		UserRole.WAREHOUSE_MANAGER,
		UserRole.WAREHOUSE_STAFF,
		UserRole.SALES_OFFICER,
		UserRole.CUSTOMER,
	),
	warehouseController.listWarehouseOptions,
);

router.post(
	"/",
	auth(UserRole.ADMIN),
	validateRequest(warehouseValidation.createWarehouseSchema),
	warehouseController.createWarehouse,
);

router.patch(
	"/:id",
	auth(UserRole.ADMIN),
	validateRequest(warehouseValidation.updateWarehouseSchema),
	warehouseController.updateWarehouse,
);

router.get(
	"/:id/floor",
	auth(UserRole.ADMIN, UserRole.WAREHOUSE_MANAGER, UserRole.WAREHOUSE_STAFF),
	validateRequest(warehouseValidation.warehouseFloorSchema),
	warehouseController.getFloor,
);

router.get(
	"/:warehouseId/locations",
	auth(UserRole.ADMIN, UserRole.WAREHOUSE_MANAGER, UserRole.WAREHOUSE_STAFF),
	validateRequest(locationValidation.listLocationsSchema),
	locationController.listLocations,
);

router.post(
	"/:warehouseId/locations",
	auth(UserRole.ADMIN),
	validateRequest(locationValidation.createLocationSchema),
	locationController.createLocation,
);

export const WarehouseRoutes = router;
