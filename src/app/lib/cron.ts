import cron from "node-cron";
import config from "../config/index.js";
import { anomalyService } from "../module/ai/anomaly.service.js";
import { runScheduledRestock } from "../module/ai/restock.service.js";
import { runExpiryAlerts } from "../utils/alerts.js";

let started = false;

const scheduleIfEnabled = (
	expression: string,
	name: string,
	job: () => Promise<unknown>,
) => {
	if (!expression || expression === "off") return;
	if (!cron.validate(expression)) {
		console.warn(`Invalid cron expression for ${name}: "${expression}"`);
		return;
	}
	cron.schedule(expression, () => {
		job().catch((error) => console.error(`${name} job failed:`, error));
	});
};

export const startCronJobs = () => {
	if (started) return;
	started = true;

	// Expiry alerts every 6 hours; also run once shortly after startup.
	cron.schedule("0 */6 * * *", () => {
		runExpiryAlerts().catch((error) =>
			console.error("Expiry alert job failed:", error),
		);
	});

	setTimeout(() => {
		runExpiryAlerts().catch((error) =>
			console.error("Expiry alert job failed:", error),
		);
	}, 5000);

	// AI jobs: nightly anomaly scan and morning Restock Agent run.
	scheduleIfEnabled(config.ai_anomaly_cron, "Anomaly scan", () =>
		anomalyService.runScan(),
	);
	scheduleIfEnabled(config.ai_restock_cron, "Restock Agent", () =>
		runScheduledRestock(),
	);
};
