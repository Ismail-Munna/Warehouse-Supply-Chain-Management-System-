import type { NextFunction, Request, Response } from "express";
import httpStatus from "http-status";
import type * as z from "zod";
import { AppError } from "../errors/AppError.js";
import { catchAsync } from "../utils/catchAsync.js";

type ValidatedData = {
	body?: unknown;
	params?: Record<string, unknown>;
	query?: Record<string, unknown>;
};

export const validateRequest = (zodSchema: z.ZodObject) => {
	return catchAsync((req: Request, _res: Response, next: NextFunction) => {
		const schemaKeys = Object.keys(zodSchema.shape);

		const payload: Record<string, unknown> = {};
		if (schemaKeys.includes("body")) {
			payload.body = req.body ?? {};
		}
		if (schemaKeys.includes("params")) {
			payload.params = req.params ?? {};
		}
		if (schemaKeys.includes("query")) {
			payload.query = req.query ?? {};
		}

		const result = zodSchema.safeParse(payload);

		if (!result.success) {
			const firstIssue = result.error.issues[0];

			throw new AppError(
				httpStatus.BAD_REQUEST,
				firstIssue?.message ?? "Validation failed",
				result.error.issues,
			);
		}

		const data = result.data as ValidatedData;

		if (data.body !== undefined) {
			req.body = data.body;
		}
		if (data.params !== undefined) {
			Object.assign(req.params, data.params);
		}
		if (data.query !== undefined) {
			Object.defineProperty(req, "query", {
				value: data.query,
				configurable: true,
				writable: true,
			});
		}

		next();
	});
};
