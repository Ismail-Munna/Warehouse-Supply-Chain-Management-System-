import type { NextFunction, Request, Response } from "express";
import httpStatus from "http-status";
import config from "../config/index.js";
import { AppError } from "../errors/AppError.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const allowedOrigin = new URL(config.frontend_url).origin;

export const isForeignRequest = (
	request: { method: string; origin?: string; fetchSite?: string },
	allowed: string,
) => {
	if (SAFE_METHODS.has(request.method)) return false;
	if (request.origin) return request.origin !== allowed;
	// Browsers may leave Origin out but still say where a request came from.
	// Servers and tools (Stripe webhooks, curl) send neither header.
	return request.fetchSite === "cross-site";
};

/**
 * Sign-in cookies are sent across sites in production, because the app and the
 * API can be on different domains. This stops other websites from using them
 * to submit changes for a signed-in user (CSRF).
 */
export const originCheck = (
	req: Request,
	_res: Response,
	next: NextFunction,
) => {
	const foreign = isForeignRequest(
		{
			method: req.method,
			origin: req.get("origin"),
			fetchSite: req.get("sec-fetch-site"),
		},
		allowedOrigin,
	);
	next(
		foreign
			? new AppError(
					httpStatus.FORBIDDEN,
					"This request came from another website and was blocked.",
				)
			: undefined,
	);
};
