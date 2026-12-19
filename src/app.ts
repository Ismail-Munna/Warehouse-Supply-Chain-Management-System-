import cookieParser from "cookie-parser";
import cors from "cors";
import express, {
    type Application,
    type NextFunction,
    type Request,
    type Response,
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

app.use("/api/v1/auth", AuthRoutes);

app.get("/health", (_req: Request, res: Response) => {
    res.status(httpStatus.OK).json({
        ok: true,
        service: "wear_house_backend",
    });
});

app.get("/", (_req: Request, res: Response) => {
    res.status(httpStatus.OK).json({
        success: true,
        message: "Welcome to wear_house_backend",
    });
});

app.use(notFound);
app.use(globalErrorHandler);

export default app;
