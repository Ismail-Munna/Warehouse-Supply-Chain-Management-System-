import { createClient } from "redis";
import config from "../config/index.js";

const useTls =
	Boolean(config.redis_host?.includes("upstash.io")) ||
	Number(config.redis_port) === 6380;

export const redisClient = createClient({
	username: config.redis_user || "default",
	password: config.redis_password || undefined,
	socket: {
		host: config.redis_host,
		port: Number(config.redis_port),
		...(useTls ? { tls: true as const } : {}),
		reconnectStrategy: (retries) => Math.min(retries * 500, 5000),
	},
});

redisClient.on("error", (error) => {
	console.error("Redis client error:", error);
});
