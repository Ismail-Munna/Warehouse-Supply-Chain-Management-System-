import "dotenv/config";
import * as z from "zod";

const optionalBooleanFromEnv = (fallback: boolean) =>
	z.preprocess((value) => {
		if (value === undefined || value === null || value === "") {
			return fallback;
		}
		if (typeof value === "boolean") return value;
		if (typeof value === "string") {
			const normalized = value.trim().toLowerCase();
			if (normalized === "true" || normalized === "1") return true;
			if (normalized === "false" || normalized === "0") return false;
		}
		return value;
	}, z.boolean());

const envSchema = z.object({
	NODE_ENV: z
		.enum(["development", "test", "production"])
		.default("development"),
	PORT: z.coerce.number().int().min(1).max(65535).default(5000),
	// Proxies between the internet and this server (hosting load balancer = 1).
	TRUST_PROXY: z.coerce.number().int().min(0).max(10).optional(),
	FRONTEND_URL: z.string().trim().url().default("http://localhost:3000"),
	DATABASE_URL: z.string().default(""),
	BCRYPT_SALT_ROUNDS: z.coerce.number().int().min(4).max(16).default(10),
	JWT_ACCESS_SECRET: z.string().min(1).default("dev-access-secret-change-me"),
	JWT_REFRESH_SECRET: z.string().min(1).default("dev-refresh-secret-change-me"),
	JWT_ACCESS_EXPIRES_IN: z.string().trim().min(1).default("15m"),
	JWT_REFRESH_EXPIRES_IN: z.string().trim().min(1).default("7d"),
	REDIS_USER: z.string().trim().default("default"),
	REDIS_PASSWORD: z.string().default(""),
	REDIS_HOST: z.string().trim().default("localhost"),
	REDIS_PORT: z.string().trim().default("6379"),
	EMAIL_MODE: z.enum(["smtp", "console", "brevo"]).default("smtp"),
	BREVO_API_KEY: z.string().trim().default(""),
	BREVO_TIMEOUT_MS: z.coerce.number().int().positive().default(15000),
	SMTP_HOST: z.string().trim().default(""),
	SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
	SMTP_SECURE: optionalBooleanFromEnv(false),
	SMTP_USER: z.string().trim().default(""),
	SMTP_PASSWORD: z.string().trim().default(""),
	EMAIL_FROM: z.string().trim().default(""),
	EMAIL_SENDER: z.string().trim().default(""),
	SMTP_CONNECTION_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),
	SMTP_GREETING_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),
	SMTP_SOCKET_TIMEOUT_MS: z.coerce.number().int().positive().default(15000),
	CLOUDINARY_CLOUD_NAME: z.string().default(""),
	CLOUDINARY_API_KEY: z.string().default(""),
	CLOUDINARY_API_SECRET: z.string().default(""),
	STRIPE_SECRET_KEY: z.string().trim().default(""),
	STRIPE_PUBLISHABLE_KEY: z.string().trim().default(""),
	STRIPE_WEBHOOK_SECRET: z.string().trim().default(""),
	STRIPE_CURRENCY: z.string().trim().default("usd"),
});

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
	const issues = parsedEnv.error.issues
		.map((issue) => `${issue.path.join(".")}: ${issue.message}`)
		.join("; ");
	throw new Error(`Invalid environment configuration: ${issues}`);
}

const env = parsedEnv.data;

if (env.NODE_ENV === "production" && env.EMAIL_MODE === "console") {
	throw new Error(
		"Invalid environment configuration: EMAIL_MODE=console is not allowed in production",
	);
}

const isGmailSmtp = env.SMTP_HOST.toLowerCase().includes("gmail.com");
const normalizedSmtpPassword = isGmailSmtp
	? env.SMTP_PASSWORD.replace(/\s+/g, "")
	: env.SMTP_PASSWORD;

const resolvedEmailFrom =
	env.EMAIL_FROM ||
	env.EMAIL_SENDER ||
	env.SMTP_USER ||
	"no-reply@stockflow.local";

const config = {
	env: env.NODE_ENV,
	port: env.PORT,
	trust_proxy: env.TRUST_PROXY ?? (env.NODE_ENV === "production" ? 1 : 0),
	frontend_url: env.FRONTEND_URL,
	database_url: env.DATABASE_URL,
	bcrypt_salt_rounds: env.BCRYPT_SALT_ROUNDS,
	jwt_access_secret: env.JWT_ACCESS_SECRET,
	jwt_refresh_secret: env.JWT_REFRESH_SECRET,
	jwt_access_expires_in: env.JWT_ACCESS_EXPIRES_IN,
	jwt_refresh_expires_in: env.JWT_REFRESH_EXPIRES_IN,
	redis_user: env.REDIS_USER,
	redis_password: env.REDIS_PASSWORD,
	redis_host: env.REDIS_HOST,
	redis_port: env.REDIS_PORT,
	email_mode: env.EMAIL_MODE,
	brevo_api_key: env.BREVO_API_KEY,
	brevo_timeout_ms: env.BREVO_TIMEOUT_MS,
	smtp_host: env.SMTP_HOST,
	smtp_port: env.SMTP_PORT,
	smtp_secure: env.SMTP_SECURE,
	smtp_user: env.SMTP_USER,
	smtp_password: normalizedSmtpPassword,
	email_from: resolvedEmailFrom,
	smtp_connection_timeout_ms: env.SMTP_CONNECTION_TIMEOUT_MS,
	smtp_greeting_timeout_ms: env.SMTP_GREETING_TIMEOUT_MS,
	smtp_socket_timeout_ms: env.SMTP_SOCKET_TIMEOUT_MS,
	cloudinary_cloud_name: env.CLOUDINARY_CLOUD_NAME,
	cloudinary_api_key: env.CLOUDINARY_API_KEY,
	cloudinary_api_secret: env.CLOUDINARY_API_SECRET,
	stripe_secret_key: env.STRIPE_SECRET_KEY,
	stripe_publishable_key: env.STRIPE_PUBLISHABLE_KEY,
	stripe_webhook_secret: env.STRIPE_WEBHOOK_SECRET,
	stripe_currency: env.STRIPE_CURRENCY.toLowerCase(),
	// Any OpenAI-compatible chat completions API (OpenAI, OpenRouter, Groq,
	// NVIDIA NIM, Ollama at http://localhost:11434/v1, ...).
	llm_api_key: process.env.LLM_API_KEY || "",
	llm_base_url: process.env.LLM_BASE_URL || "",
	llm_model: process.env.LLM_MODEL || "",
	llm_timeout_ms: Number(process.env.LLM_TIMEOUT_MS) || 60000,
	// Price per million tokens in USD, to estimate spending. 0 hides the estimate.
	llm_input_price: Number(process.env.LLM_INPUT_PRICE_PER_MILLION) || 0,
	llm_output_price: Number(process.env.LLM_OUTPUT_PRICE_PER_MILLION) || 0,
	// Scheduled AI jobs (cron syntax, server time). Set to "off" to disable.
	ai_restock_cron: process.env.AI_RESTOCK_CRON || "0 1 * * *",
	ai_anomaly_cron: process.env.AI_ANOMALY_CRON || "30 20 * * *",
	// Stock-loss value (BDT) at or above which an anomaly is HIGH severity.
	ai_anomaly_high_value: Number(process.env.AI_ANOMALY_HIGH_VALUE) || 20000,
};

export default config;
