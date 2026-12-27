import { redisClient } from "../lib/redis.js";

/**
 * Lets only one server run a scheduled job. The first to take the lock for
 * this time slot wins. The slot matters because clocks differ slightly.
 */
export const runOnce = async (
	name: string,
	job: () => Promise<unknown>,
	slotSeconds = 60,
) => {
	const slot = Math.floor(Date.now() / 1000 / slotSeconds);
	if (redisClient.isReady) {
		const taken = await redisClient.set(`job:${name}:${slot}`, "1", {
			NX: true,
			EX: slotSeconds * 5,
		});
		if (!taken) return;
	}
	await job();
};
