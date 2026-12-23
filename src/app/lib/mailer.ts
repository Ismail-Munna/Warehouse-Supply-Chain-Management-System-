import httpStatus from "http-status";
import nodemailer from "nodemailer";
import config from "../config/index.js";
import { AppError } from "../errors/AppError.js";

export type MailOptions = {
	to: string;
	subject: string;
	text: string;
	html?: string;
	attachments?: Array<{
		filename: string;
		content: Buffer;
		contentType?: string;
	}>;
};

export type EmailDeliveryStatus =
	"accepted_by_smtp" | "console_logged" | "failed";

export type SendEmailResult = {
	sent: boolean;
	deliveryStatus: EmailDeliveryStatus;
	mode: "smtp" | "console";
	messageId?: string;
	accepted?: string[];
	rejected?: string[];
	response?: string;
	errorCode?: string;
	errorMessage?: string;
};

export class EmailDeliveryError extends AppError {
	code: string;

	constructor(statusCode: number, code: string, message: string) {
		super(statusCode, message);
		this.name = "EmailDeliveryError";
		this.code = code;
	}
}

let cachedTransporter: nodemailer.Transporter | null = null;
let cachedSignature = "";

const getConfigSignature = () =>
	[
		config.smtp_host,
		config.smtp_port,
		config.smtp_secure,
		config.smtp_user,
		config.smtp_password.length,
	].join("|");

const validateSmtpConfig = () => {
	if (config.env === "production" && config.email_mode === "console") {
		throw new EmailDeliveryError(
			httpStatus.SERVICE_UNAVAILABLE,
			"EMAIL_NOT_CONFIGURED",
			"Console email mode is not allowed in production.",
		);
	}

	const missing: string[] = [];
	if (!config.smtp_host) missing.push("SMTP_HOST");
	if (!config.smtp_user) missing.push("SMTP_USER");
	if (!config.smtp_password) missing.push("SMTP_PASSWORD");
	if (!config.email_from) missing.push("EMAIL_FROM");

	if (missing.length > 0) {
		throw new EmailDeliveryError(
			httpStatus.SERVICE_UNAVAILABLE,
			"EMAIL_NOT_CONFIGURED",
			`Email delivery is not configured. Missing environment variable(s): ${missing.join(", ")}.`,
		);
	}
};

const getTransporter = () => {
	validateSmtpConfig();

	const signature = getConfigSignature();
	if (cachedTransporter && cachedSignature === signature) {
		return cachedTransporter;
	}

	cachedTransporter = nodemailer.createTransport({
		host: config.smtp_host,
		port: config.smtp_port,
		secure: config.smtp_secure,
		auth: {
			user: config.smtp_user,
			pass: config.smtp_password,
		},
		connectionTimeout: config.smtp_connection_timeout_ms,
		greetingTimeout: config.smtp_greeting_timeout_ms,
		socketTimeout: config.smtp_socket_timeout_ms,
	});
	cachedSignature = signature;

	return cachedTransporter;
};

const classifyEmailError = (error: unknown): EmailDeliveryError => {
	if (error instanceof EmailDeliveryError) {
		return error;
	}

	const err = (typeof error === "object" && error !== null ? error : {}) as {
		code?: string;
		responseCode?: number;
		message?: string;
	};
	const code = err.code ?? "";
	const responseCode = err.responseCode;

	if (code === "EAUTH" || responseCode === 535 || responseCode === 534) {
		return new EmailDeliveryError(
			httpStatus.BAD_GATEWAY,
			"SMTP_AUTH_FAILED",
			"SMTP authentication failed. Verify SMTP_USER and your Gmail App Password.",
		);
	}

	if (
		code === "ETIMEDOUT" ||
		code === "ESOCKET" ||
		code === "ECONNECTION" ||
		code === "ECONNREFUSED" ||
		code === "ENOTFOUND" ||
		code === "EAI_AGAIN"
	) {
		return new EmailDeliveryError(
			httpStatus.SERVICE_UNAVAILABLE,
			"SMTP_CONNECTION_FAILED",
			"Unable to connect to the SMTP server. Verify SMTP_HOST, SMTP_PORT, SMTP_SECURE, and network connectivity.",
		);
	}

	if (
		code === "EENVELOPE" ||
		code === "EMESSAGE" ||
		responseCode === 550 ||
		responseCode === 553
	) {
		return new EmailDeliveryError(
			httpStatus.BAD_GATEWAY,
			"SMTP_DELIVERY_FAILED",
			"Email delivery was rejected by the SMTP server. Verify the sender and recipient addresses.",
		);
	}

	return new EmailDeliveryError(
		httpStatus.BAD_GATEWAY,
		"EMAIL_DELIVERY_FAILED",
		"Failed to send email due to an unexpected mail server error.",
	);
};

const maskEmailAddress = (email: string) => {
	const trimmed = email.trim();
	const atIndex = trimmed.indexOf("@");
	if (atIndex <= 1) return "***";
	return `${trimmed.slice(0, 2)}***${trimmed.slice(atIndex)}`;
};

const logMailerError = (context: string, to: string, error: unknown) => {
	const err = (typeof error === "object" && error !== null ? error : {}) as {
		code?: string;
		responseCode?: number;
		command?: string;
		message?: string;
	};
	console.error(`[mailer] ${context}`, {
		to: maskEmailAddress(to),
		code: err.code,
		responseCode: err.responseCode,
		command: err.command,
		message: err.message ?? String(error),
	});
};

export const verifyEmailTransport = async (): Promise<{
	ok: boolean;
	mode: "smtp" | "console";
	errorCode?: string;
	errorMessage?: string;
}> => {
	if (config.email_mode === "console" && config.env !== "production") {
		console.warn(
			"[mailer] Console testing mode is active (EMAIL_MODE=console). Real emails will not be delivered.",
		);
		return { ok: true, mode: "console" };
	}

	try {
		const transporter = getTransporter();
		await transporter.verify();
		console.log(
			`[mailer] SMTP transport verified (${config.smtp_host}:${config.smtp_port}, secure=${config.smtp_secure}).`,
		);
		return { ok: true, mode: "smtp" };
	} catch (error) {
		const classified = classifyEmailError(error);
		logMailerError(
			"SMTP verification failed",
			config.smtp_user || "n/a",
			error,
		);
		return {
			ok: false,
			mode: "smtp",
			errorCode: classified.code,
			errorMessage: classified.message,
		};
	}
};

const formatSenderHeader = (from: string) => {
	const trimmed = from.trim();
	if (!trimmed || trimmed.includes("<")) return trimmed;
	return `StockFlow <${trimmed}>`;
};

export const sendEmail = async (
	options: MailOptions,
): Promise<SendEmailResult> => {
	if (config.email_mode === "console" && config.env !== "production") {
		console.log(
			`[mailer:console] To: ${maskEmailAddress(options.to)} | Subject: ${options.subject}`,
		);
		return {
			sent: true,
			deliveryStatus: "console_logged",
			mode: "console",
		};
	}

	const mailTransporter = getTransporter();
	const senderHeader = formatSenderHeader(config.email_from);

	try {
		const info = await mailTransporter.sendMail({
			from: senderHeader,
			replyTo: config.email_from,
			to: options.to,
			subject: options.subject,
			text: options.text,
			html: options.html,
			attachments: options.attachments,
		});

		const accepted = Array.isArray(info.accepted)
			? info.accepted.map((item: unknown) => String(item))
			: [];
		const rejected = Array.isArray(info.rejected)
			? info.rejected.map((item: unknown) => String(item))
			: [];
		const response =
			typeof info.response === "string" ? info.response : undefined;

		if (rejected.length > 0 || accepted.length === 0) {
			console.error("[mailer] SMTP rejected recipient", {
				to: maskEmailAddress(options.to),
				subject: options.subject,
				messageId: info.messageId,
				acceptedCount: accepted.length,
				rejectedCount: rejected.length,
				response,
			});
			throw new EmailDeliveryError(
				httpStatus.BAD_GATEWAY,
				"SMTP_DELIVERY_FAILED",
				"Email delivery was rejected by the SMTP server. Verify the recipient address.",
			);
		}

		console.log(
			"[mailer] Email accepted by SMTP server (note: SMTP acceptance does not guarantee recipient inbox placement)",
			{
				to: maskEmailAddress(options.to),
				subject: options.subject,
				messageId: info.messageId,
				acceptedCount: accepted.length,
				rejectedCount: rejected.length,
				response,
			},
		);

		return {
			sent: true,
			deliveryStatus: "accepted_by_smtp",
			mode: "smtp",
			messageId: info.messageId,
			accepted,
			rejected,
			response,
		};
	} catch (error) {
		logMailerError("Failed to send email", options.to, error);
		throw classifyEmailError(error);
	}
};

export const trySendEmail = async (
	options: MailOptions,
): Promise<SendEmailResult> => {
	try {
		return await sendEmail(options);
	} catch (error) {
		const classified = classifyEmailError(error);
		if (classified.code === "EMAIL_NOT_CONFIGURED") {
			logMailerError("Email not configured", options.to, classified);
		}
		return {
			sent: false,
			deliveryStatus: "failed",
			mode:
				config.email_mode === "console" && config.env !== "production"
					? "console"
					: "smtp",
			errorCode: classified.code,
			errorMessage: classified.message,
		};
	}
};
