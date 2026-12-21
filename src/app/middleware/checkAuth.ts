import type { NextFunction, Request, Response } from "express";
import httpStatus from "http-status";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { type UserRole, UserStatus } from "../../generated/prisma/enums.js";
import config from "../config/index.js";
import { AppError } from "../errors/AppError.js";
import { prisma } from "../lib/prisma.js";
import { catchAsync } from "../utils/catchAsync.js";

export interface RequestUser {
	userId: string;
	email: string;
	name: string;
	role: UserRole;
}

declare global {
	namespace Express {
		interface Request {
			user?: RequestUser;
		}
	}
}

const getToken = (req: Request) => {
	const cookieToken = (req.cookies as Record<string, string> | undefined)
		?.accessToken;
	const authorization = req.headers.authorization;

	if (cookieToken) return cookieToken;
	if (authorization?.startsWith("Bearer ")) {
		return authorization.slice("Bearer ".length);
	}

	return authorization;
};

export const requireUser = (req: Request): RequestUser => {
	if (!req.user) {
		throw new AppError(
			httpStatus.UNAUTHORIZED,
			"You are not logged in. Please log in to access this resource.",
		);
	}

	return req.user;
};

export const auth = (...requiredRoles: UserRole[]) => {
	return catchAsync(
		async (req: Request, _res: Response, next: NextFunction) => {
			const token = getToken(req);

			if (!token) {
				throw new AppError(
					httpStatus.UNAUTHORIZED,
					"You are not logged in. Please log in to access this resource.",
				);
			}

			let decoded: JwtPayload;

			try {
				const verified = jwt.verify(token, config.jwt_access_secret);

				if (typeof verified === "string") {
					throw new AppError(
						httpStatus.UNAUTHORIZED,
						"Invalid authentication token",
					);
				}

				decoded = verified;
			} catch (error) {
				if (error instanceof AppError) throw error;

				throw new AppError(
					httpStatus.UNAUTHORIZED,
					"Invalid or expired authentication token",
				);
			}

			const userId = decoded.userId;

			if (typeof userId !== "string" || !userId) {
				throw new AppError(
					httpStatus.UNAUTHORIZED,
					"Invalid authentication token payload",
				);
			}

			const user = await prisma.user.findUnique({
				where: { id: userId },
			});

			if (!user) {
				throw new AppError(
					httpStatus.UNAUTHORIZED,
					"User not found. Please log in again.",
				);
			}

			if (user.status !== UserStatus.ACTIVE) {
				throw new AppError(
					httpStatus.FORBIDDEN,
					`Your account is ${user.status.toLowerCase()}. Please contact support.`,
				);
			}

			if (requiredRoles.length && !requiredRoles.includes(user.role)) {
				throw new AppError(
					httpStatus.FORBIDDEN,
					"Forbidden. You don't have permission to access this resource.",
				);
			}

			req.user = {
				userId: user.id,
				email: user.email,
				name: user.name,
				role: user.role,
			};

			next();
		},
	);
};
