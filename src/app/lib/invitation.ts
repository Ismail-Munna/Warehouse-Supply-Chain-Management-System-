import crypto from "node:crypto";
import config from "../config/index.js";
import { sendEmail } from "./mailer.js";
import { redisClient } from "./redis.js";

export const INVITE_TTL_SECONDS = 24 * 60 * 60;

const inviteKey = (token: string) => `invite:${token}`;
const userInviteKey = (userId: string) => `user:invite:${userId}`;

export const buildInviteLink = (token: string) => {
	const base = config.frontend_url.replace(/\/+$/, "");
	return `${base}/set-password?token=${token}`;
};

export const revokeInvitation = async (userId: string) => {
	const previous = await redisClient.get(userInviteKey(userId));
	if (previous) {
		await redisClient.del(inviteKey(previous));
	}
	await redisClient.del(userInviteKey(userId));
};

export const createInvitation = async (user: {
	id: string;
	name: string;
	email: string;
}) => {
	await revokeInvitation(user.id);

	const token = crypto.randomBytes(32).toString("hex");
	await redisClient.set(inviteKey(token), user.id, {
		EX: INVITE_TTL_SECONDS,
	});
	await redisClient.set(userInviteKey(user.id), token, {
		EX: INVITE_TTL_SECONDS,
	});

	const link = buildInviteLink(token);
	const text = `Hello ${user.name},\n\nYou have been invited to StockFlow. Set your password using this link (valid for 24 hours):\n${link}\n\nIf you were not expecting this invitation, you can ignore this email.`;
	const html = `<p>Hello ${user.name},</p><p>You have been invited to StockFlow. Set your password using this link (valid for 24 hours):</p><p><a href="${link}">${link}</a></p><p>If you were not expecting this invitation, you can ignore this email.</p>`;

	await sendEmail({
		to: user.email,
		subject: "You have been invited to StockFlow",
		text,
		html,
	});

	return { token, link };
};
