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
