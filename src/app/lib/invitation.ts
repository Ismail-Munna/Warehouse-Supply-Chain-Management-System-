import crypto from "node:crypto";
import config from "../config/index.js";
import { sendEmail, trySendEmail } from "./mailer.js";
import { redisClient } from "./redis.js";

export const INVITE_TTL_SECONDS = 24 * 60 * 60;

const inviteKey = (token: string) => `invite:${token}`;
const userInviteKey = (userId: string) => `user:invite:${userId}`;

const escapeHtml = (value: string) =>
	value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");

export const buildInviteLink = (token: string) => {
	const base = config.frontend_url.replace(/\/+$/, "");
	return `${base}/set-password?token=${token}`;
};

const buildInvitationEmailContent = (name: string, link: string) => {
	const safeName = escapeHtml(name);
	const safeLink = escapeHtml(link);

	const text = [
		`Hello ${name},`,
		"",
		"An account has been created for you on StockFlow Warehouse & Supply Chain Management.",
		"",
		"Please set your password within 24 hours to activate your account:",
		link,
		"",
		"This invitation link is single-use and expires in 24 hours.",
		"If you were not expecting this invitation, you can safely ignore this message.",
		"",
		"— StockFlow Team",
	].join("\n");

	const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>StockFlow Account Invitation</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f6f8;font-family:Arial,Helvetica,sans-serif;color:#1f2937;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background-color:#ffffff;border:1px solid #e5e7eb;border-radius:8px;padding:28px;">
          <tr>
            <td>
              <h2 style="margin:0 0 16px;font-size:20px;color:#111827;">StockFlow Account Invitation</h2>
              <p style="margin:0 0 14px;font-size:15px;line-height:1.5;">Hello ${safeName},</p>
              <p style="margin:0 0 20px;font-size:15px;line-height:1.5;">
                An administrator has created your account on <strong>StockFlow</strong>. Use the button below to set your password and activate your account.
              </p>
              <p style="margin:0 0 22px;">
                <a href="${safeLink}" style="display:inline-block;background-color:#111827;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:12px 20px;border-radius:6px;">
                  Set Your Password
                </a>
              </p>
              <p style="margin:0 0 8px;font-size:13px;line-height:1.5;color:#4b5563;">
                If the button does not work, copy and paste this URL into your browser:
              </p>
              <p style="margin:0 0 18px;font-size:12px;line-height:1.5;word-break:break-all;color:#374151;">
                ${safeLink}
              </p>
              <hr style="border:none;border-top:1px solid #e5e7eb;margin:20px 0;" />
              <p style="margin:0;font-size:12px;line-height:1.5;color:#6b7280;">
                This invitation link is single-use and valid for 24 hours. If you were not expecting this invitation, you can ignore this email.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

	return { text, html };
};

export const revokeInvitation = async (userId: string) => {
	const previous = await redisClient.get(userInviteKey(userId));
	if (previous) {
		await redisClient.del(inviteKey(previous));
	}
	await redisClient.del(userInviteKey(userId));
};

export const createInvitation = async (
	user: {
		id: string;
		name: string;
		email: string;
	},
	options?: {
		throwOnEmailError?: boolean;
	},
) => {
	await revokeInvitation(user.id);

	const token = crypto.randomBytes(32).toString("hex");
	await redisClient.set(inviteKey(token), user.id, {
		EX: INVITE_TTL_SECONDS,
	});
	await redisClient.set(userInviteKey(user.id), token, {
		EX: INVITE_TTL_SECONDS,
	});

	const link = buildInviteLink(token);
	const { text, html } = buildInvitationEmailContent(user.name, link);

	const mailPayload = {
		to: user.email,
		subject: "Set up your StockFlow account password",
		text,
		html,
	};

	const delivery = options?.throwOnEmailError
		? await sendEmail(mailPayload)
		: await trySendEmail(mailPayload);

	return {
		token,
		link,
		emailSent: delivery.sent,
		emailDeliveryStatus: delivery.deliveryStatus,
		emailMode: delivery.mode,
		...(delivery.messageId ? { emailMessageId: delivery.messageId } : {}),
		...(delivery.response ? { emailResponse: delivery.response } : {}),
		...(delivery.errorCode ? { emailErrorCode: delivery.errorCode } : {}),
		...(delivery.errorMessage ? { emailError: delivery.errorMessage } : {}),
	};
};
