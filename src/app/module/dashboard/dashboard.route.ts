import { Router } from "express";
import { auth } from "../../middleware/checkAuth.js";
import { dashboardController } from "./dashboard.controller.js";

const router = Router();

router.get("/", auth(), dashboardController.getDashboard);
router.get("/tasks", auth(), dashboardController.listTasks);

export const DashboardRoutes = router;
