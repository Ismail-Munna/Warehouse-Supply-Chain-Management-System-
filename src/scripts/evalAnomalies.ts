import "dotenv/config";
import { prisma } from "../app/lib/prisma.js";
import { anomalyService } from "../app/module/ai/anomaly.service.js";

/**
 * Measures the anomaly detector against the anomalies planted by
 * `npm run seed:demo`: runs a scan and reports precision and recall.
 */

type Expected = { label: string; matches: (anomaly: Detected) => boolean };
type Detected = Awaited<ReturnType<typeof prisma.anomaly.findMany>>[number];

const main = async () => {
	const [karim, oil, biscuits, padma, ctg, dhk] = await Promise.all([
		prisma.user.findUnique({ where: { email: "karim@stockflow.local" } }),
		prisma.product.findUnique({ where: { sku: "OIL-SOY-5L" } }),
		prisma.product.findUnique({ where: { sku: "BIS-CRM-CTN" } }),
		prisma.supplier.findFirst({ where: { companyName: "Padma Traders" } }),
		prisma.warehouse.findUnique({ where: { code: "CTG" } }),
		prisma.warehouse.findUnique({ where: { code: "DHK" } }),
	]);
	if (!karim || !oil || !biscuits || !padma || !ctg || !dhk) {
		throw new Error("Demo data not found. Run `npm run seed:demo` first.");
	}

	const expected: Expected[] = [
		{
			label: "Large write-downs by one user",
			matches: (a) =>
				a.type === "ADJUSTMENT_SPIKE_USER" && a.userId === karim.id,
		},
		{
			label: "Soybean oil shrinkage in Dhaka",
			matches: (a) =>
				a.type === "ADJUSTMENT_SPIKE_PRODUCT" &&
				a.productId === oil.id &&
				a.warehouseId === dhk.id,
		},
		{
			label: "After-hours activity",
			matches: (a) =>
				a.type === "AFTER_HOURS_ACTIVITY" && a.userId === karim.id,
		},
		{
			label: "Supplier damage/short spike",
			matches: (a) =>
				a.type === "SUPPLIER_QUALITY" && a.supplierId === padma.id,
		},
		{
			label: "Transfer loss Dhaka → Chattogram",
			matches: (a) => a.type === "TRANSFER_LOSS" && a.warehouseId === ctg.id,
		},
		{
			label: "Biscuit sales spike in Chattogram",
			matches: (a) =>
				a.type === "SALES_SPIKE" &&
				a.productId === biscuits.id &&
				a.warehouseId === ctg.id,
		},
	];

	const scan = await anomalyService.runScan({ windowDays: 7 });
	const detected = await prisma.anomaly.findMany({
		where: {
			windowStart: scan.windowStart,
			dedupeKey: {
				endsWith: `:7d:${scan.windowStart.toISOString().slice(0, 10)}`,
			},
		},
	});

	const found = expected.map((entry) => ({
		...entry,
		hit: detected.find(entry.matches),
	}));
	const truePositives = detected.filter((anomaly) =>
		expected.some((entry) => entry.matches(anomaly)),
	);
	const falsePositives = detected.filter(
		(anomaly) => !expected.some((entry) => entry.matches(anomaly)),
	);

	console.log(
		`Window ${scan.windowStart.toISOString().slice(0, 10)} → ${scan.windowEnd.toISOString().slice(0, 16)}\n`,
	);
	for (const entry of found) {
		console.log(
			`${entry.hit ? "✔" : "✘"} ${entry.label}${entry.hit ? `  [${entry.hit.severity}, score ${entry.hit.score}]` : ""}`,
		);
	}
	for (const anomaly of falsePositives) {
		console.log(
			`? Unplanted: ${anomaly.type} – ${anomaly.title} [${anomaly.severity}, score ${anomaly.score}]`,
		);
	}

	const recall = found.filter((entry) => entry.hit).length / expected.length;
	const precision = detected.length
		? truePositives.length / detected.length
		: 1;
	console.log(
		`\nRecall ${(recall * 100).toFixed(0)}%  Precision ${(precision * 100).toFixed(0)}%  (${detected.length} detected, ${expected.length} planted)`,
	);
};

main()
	.catch((error) => {
		console.error(error);
		process.exitCode = 1;
	})
	.finally(async () => {
		await prisma.$disconnect();
	});
