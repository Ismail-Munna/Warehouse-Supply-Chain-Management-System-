import { Router } from "express";
import { UserRole } from "../../../generated/prisma/enums.js";
import { upload } from "../../lib/multer.js";
import { auth } from "../../middleware/checkAuth.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { usersController } from "./users.controller.js";
import { usersValidation } from "./users.validation.js";

const router = Router();

router.post(
	"/",
	auth(UserRole.ADMIN),
	validateRequest(usersValidation.createUserSchema),
	usersController.createUser,
);

router.get(
	"/",
	auth(UserRole.ADMIN),
	validateRequest(usersValidation.listUsersSchema),
	usersController.listUsers,
);

router.get(
	"/drivers",
	auth(UserRole.ADMIN, UserRole.WAREHOUSE_MANAGER),
	validateRequest(usersValidation.listDriversSchema),
	usersController.listEligibleDrivers,
);

router.patch(
	"/me/profile",
	auth(),
	validateRequest(usersValidation.updateMyProfileSchema),
	usersController.updateMyProfile,
);

router.patch(
	"/me/profile-image",
	auth(),
	upload.single("profileImage"),
	usersController.uploadProfileImage,
);

router.get(
	"/:id",
	auth(UserRole.ADMIN),
	validateRequest(usersValidation.userIdSchema),
	usersController.getUser,
);

router.patch(
	"/:id",
	auth(UserRole.ADMIN),
	validateRequest(usersValidation.updateUserSchema),
	usersController.updateUser,
);

router.patch(
	"/:id/status",
	auth(UserRole.ADMIN),
	validateRequest(usersValidation.updateUserStatusSchema),
	usersController.updateUserStatus,
);

router.post(
	"/:id/resend-invite",
	auth(UserRole.ADMIN),
	validateRequest(usersValidation.userIdSchema),
	usersController.resendInvite,
);

export const UsersRoutes = router;
