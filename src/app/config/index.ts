import "dotenv/config";

const config = {
	env: process.env.NODE_ENV || "development",
	port: Number(process.env.PORT) || 5000,
	frontend_url: process.env.FRONTEND_URL || "http://localhost:3000",
	database_url: process.env.DATABASE_URL || "",
	bcrypt_salt_rounds: Number(process.env.BCRYPT_SALT_ROUNDS) || 10,
	jwt_access_secret:
		process.env.JWT_ACCESS_SECRET || "dev-access-secret-change-me",
	jwt_refresh_secret:
		process.env.JWT_REFRESH_SECRET || "dev-refresh-secret-change-me",
	jwt_access_expires_in: process.env.JWT_ACCESS_EXPIRES_IN || "15m",
	jwt_refresh_expires_in: process.env.JWT_REFRESH_EXPIRES_IN || "7d",
	redis_user: process.env.REDIS_USER || "default",
	redis_password: process.env.REDIS_PASSWORD || "",
	redis_host: process.env.REDIS_HOST || "localhost",
	redis_port: process.env.REDIS_PORT || "6379",
	smtp_host: process.env.SMTP_HOST || "",
	smtp_port: Number(process.env.SMTP_PORT) || 587,
	smtp_secure: process.env.SMTP_SECURE === "true",
	smtp_user: process.env.SMTP_USER || "",
	smtp_password: process.env.SMTP_PASSWORD || "",
	email_from: process.env.EMAIL_FROM || "no-reply@stockflow.local",
	cloudinary_cloud_name: process.env.CLOUDINARY_CLOUD_NAME || "",
	cloudinary_api_key: process.env.CLOUDINARY_API_KEY || "",
	cloudinary_api_secret: process.env.CLOUDINARY_API_SECRET || "",
	stripe_secret_key: process.env.STRIPE_SECRET_KEY || "",
	stripe_publishable_key: process.env.STRIPE_PUBLISHABLE_KEY || "",
	stripe_webhook_secret: process.env.STRIPE_WEBHOOK_SECRET || "",
	stripe_currency: (process.env.STRIPE_CURRENCY || "usd").toLowerCase(),
	// Any OpenAI-compatible chat completions API (OpenAI, OpenRouter, Groq,
	// NVIDIA NIM, Ollama at http://localhost:11434/v1, ...).
	llm_api_key: process.env.LLM_API_KEY || "",
	llm_base_url: process.env.LLM_BASE_URL || "",
	llm_model: process.env.LLM_MODEL || "",
	llm_timeout_ms: Number(process.env.LLM_TIMEOUT_MS) || 60000,
	// Scheduled AI jobs (cron syntax, server time). Set to "off" to disable.
	ai_restock_cron: process.env.AI_RESTOCK_CRON || "0 1 * * *",
	ai_anomaly_cron: process.env.AI_ANOMALY_CRON || "30 20 * * *",
	// Stock-loss value (BDT) at or above which an anomaly is HIGH severity.
	ai_anomaly_high_value: Number(process.env.AI_ANOMALY_HIGH_VALUE) || 20000,
};

export default config;
