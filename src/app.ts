import cookieParser from "cookie-parser";
import cors from "cors";
import express, {
	type Application,
	type Request,
	type Response,
	Router,
} from "express";
import httpStatus from "http-status";
import config from "./app/config/index.js";
import { globalErrorHandler } from "./app/middleware/globalErrorHandler.js";
import { notFound } from "./app/middleware/notFound.js";
import { AuthRoutes } from "./app/module/auth/auth.route.js";
import { CategoryRoutes } from "./app/module/category/category.route.js";
import { CompanyRoutes } from "./app/module/company/company.route.js";
import { LocationRoutes } from "./app/module/location/location.route.js";
import { UnitRoutes } from "./app/module/unit/unit.route.js";
import { UsersRoutes } from "./app/module/users/users.route.js";
import { WarehouseRoutes } from "./app/module/warehouse/warehouse.route.js";

const app: Application = express();

app.use(
	cors({
		origin: config.frontend_url || true,
		credentials: true,
	}),
);

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(cookieParser());

const v1Router = Router();
v1Router.get("/", (_req: Request, res: Response) => {
	res.status(httpStatus.OK).json({
		success: true,
		version: "v1",
		service: "wear_house_backend",
	});
});
v1Router.use("/auth", AuthRoutes);
v1Router.use("/users", UsersRoutes);
v1Router.use("/company", CompanyRoutes);
v1Router.use("/warehouses", WarehouseRoutes);
v1Router.use("/locations", LocationRoutes);
v1Router.use("/categories", CategoryRoutes);
v1Router.use("/units", UnitRoutes);

app.use("/api/v1", v1Router);

app.get("/", (_req: Request, res: Response) => {
	res.status(httpStatus.OK).json({
		success: true,
		message: "Welcome to wear_house_backend",
	});
});

app.use(notFound);
app.use(globalErrorHandler);

export default app;
