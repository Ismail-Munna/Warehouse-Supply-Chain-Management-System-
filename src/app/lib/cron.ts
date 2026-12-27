import cron from "node-cron";
import config from "../config/index.js";
import { anomalyService } from "../module/ai/anomaly.service.js";
import {
	closeStaleRuns,
	runScheduledRestock,
} from "../module/ai/restock.service.js";
import { runExpiryAlerts } from "../utils/alerts.js";
import { runOnce } from "../utils/runOnce.js";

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
		runOnce(name, job).catch((error) =>
			console.error(`${name} job failed:`, error),
		);
	});
};

export const startCronJobs = () => {
	if (started) return;
	started = true;

	// Expiry alerts every 6 hours; also run once shortly after startup.
	cron.schedule("0 */6 * * *", () => {
		runOnce("Expiry alerts", runExpiryAlerts).catch((error) =>
			console.error("Expiry alert job failed:", error),
		);
	});

	setTimeout(() => {
		runExpiryAlerts().catch((error) =>
			console.error("Expiry alert job failed:", error),
		);
	}, 5000);

	// Agent runs cut short by a restart should not look busy forever.
	cron.schedule("*/5 * * * *", () => {
		closeStaleRuns().catch((error) =>
			console.error("Closing stale agent runs failed:", error),
		);
	});

	// AI jobs: nightly anomaly scan and morning Restock Agent run.
	scheduleIfEnabled(config.ai_anomaly_cron, "Anomaly scan", () =>
		anomalyService.runScan(),
	);
	scheduleIfEnabled(config.ai_restock_cron, "Restock Agent", () =>
		runScheduledRestock(),
	);
};
