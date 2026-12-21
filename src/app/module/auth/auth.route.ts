import { Router } from "express";
import { auth } from "../../middleware/checkAuth.js";
import { validateRequest } from "../../middleware/validateRequest.js";
import { authController } from "./auth.controller.js";
import { authValidation } from "./auth.validation.js";

const router = Router();

router.get("/ping", (_req, res) => {
	res.json({ success: true, module: "auth" });
});

router.post(
	"/login",
	validateRequest(authValidation.loginSchema),
	authController.login,
);

router.post(
	"/set-password",
	validateRequest(authValidation.setPasswordSchema),
	authController.setPassword,
);

router.post("/refresh-token", authController.refreshToken);

router.post("/logout", authController.logout);

router.post(
	"/forgot-password",
	validateRequest(authValidation.forgotPasswordSchema),
	authController.forgotPassword,
);

router.post(
	"/reset-password",
	validateRequest(authValidation.resetPasswordSchema),
	authController.resetPassword,
);

router.patch(
	"/change-password",
	auth(),
	validateRequest(authValidation.changePasswordSchema),
	authController.changePassword,
);

router.get("/me", auth(), authController.me);

export const AuthRoutes = router;
