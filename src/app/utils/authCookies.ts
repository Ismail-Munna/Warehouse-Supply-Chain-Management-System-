import type { CookieOptions, Response } from "express";
import config from "../config/index.js";
import { parseDurationToSeconds } from "./duration.js";

const ACCESS_TOKEN_TTL_SECONDS = parseDurationToSeconds(
	config.jwt_access_expires_in,
	15 * 60,
);
const REFRESH_TOKEN_TTL_SECONDS = parseDurationToSeconds(
	config.jwt_refresh_expires_in,
	7 * 24 * 60 * 60,
);

const baseCookieOptions = (): CookieOptions => ({
	httpOnly: true,
	secure: config.env === "production",
	sameSite: config.env === "production" ? "none" : "lax",
	path: "/",
});

export const setAuthCookies = (
	res: Response,
	accessToken: string,
	refreshToken: string,
) => {
	const base = baseCookieOptions();

	res.cookie("accessToken", accessToken, {
		...base,
		maxAge: ACCESS_TOKEN_TTL_SECONDS * 1000,
	});
	res.cookie("refreshToken", refreshToken, {
		...base,
		maxAge: REFRESH_TOKEN_TTL_SECONDS * 1000,
	});
};

export const clearAuthCookies = (res: Response) => {
	const base = baseCookieOptions();
	res.clearCookie("accessToken", base);
	res.clearCookie("refreshToken", base);
};
