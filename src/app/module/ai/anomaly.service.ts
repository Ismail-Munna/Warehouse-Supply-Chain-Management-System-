import httpStatus from "http-status";
import type { Prisma } from "../../../generated/prisma/client.js";
import {
	AnomalySeverity,
	AnomalyStatus,
	AnomalyType,
	MovementType,
	NotificationType,
	SalesOrderStatus,
	TransferStatus,
} from "../../../generated/prisma/enums.js";
import {
	decide,
	feedbackFactor,
	median,
	rateZ,
	robustZ,
	subjectOf,
	Z_THRESHOLD,
} from "../../ai/anomalyRules.js";
import config from "../../config/index.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import type { RequestUser } from "../../middleware/checkAuth.js";
import {
	getAlertRecipientIds,
	notifyUsers,
} from "../../utils/notifications.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import { plural } from "../../utils/plural.js";
import { getWarehouseScopeIds } from "../../utils/warehouseScope.js";

/**
 * Anomaly and shrinkage detection.
 *
 * Each detector compares the current window (default 7 days) with the same
 * subject's own history (the 12 previous windows) using a robust z-score
 * (median and MAD, which ignore one-off outliers in the history), plus a
 * binomial z-test for rates (see ai/anomalyRules). Reviews feed back in: a
 * reviewed event stays closed, and repeated false alarms raise the bar for the
 * same subject. Thresholds are deliberately conservative so that
 * alerts are rare and worth a manager's time. Wording says "unexplained
 * variance" and never accuses a person.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** How far back reviews still teach the detector. */
const FEEDBACK_DAYS = 180;
const BASELINE_WINDOWS = 12;
const DHAKA_OFFSET_HOURS = 6; // Asia/Dhaka is UTC+6 with no daylight saving
const WORK_START_HOUR = 8;
const WORK_END_HOUR = 20;

const round = (value: number, digits = 2) => Number(value.toFixed(digits));
const money = (value: number) =>
	`BDT ${value.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;

const dhakaHour = (date: Date) =>
	(date.getUTCHours() + DHAKA_OFFSET_HOURS) % 24;

type Detected = {
	type: AnomalyType;
	subjectKey: string;
	title: string;
	reasons: string[];
	score: number;
	valueAtStake: number;
	warehouseId?: string | null;
	productId?: string | null;
	userId?: string | null;
	supplierId?: string | null;
	metrics: Record<string, unknown>;
	maxSeverity?: AnomalySeverity;
};

const severityFor = (detected: Detected): AnomalySeverity => {
	const high = config.ai_anomaly_high_value;
	let severity: AnomalySeverity = AnomalySeverity.LOW;
	if (detected.valueAtStake >= high || detected.score >= 10) {
		severity = AnomalySeverity.HIGH;
	} else if (detected.valueAtStake >= high / 4 || detected.score >= 6) {
		severity = AnomalySeverity.MEDIUM;
	}
	if (
		detected.maxSeverity === AnomalySeverity.MEDIUM &&
		severity === AnomalySeverity.HIGH
	) {
		return AnomalySeverity.MEDIUM;
	}
	return severity;
};

type ScanContext = {
	windowStart: Date;
	windowEnd: Date;
	baselineStart: Date;
	windowDays: number;
	/** 0 for the current window, 1..12 for baseline windows, -1 outside. */
	bucketOf: (date: Date) => number;
	unitCost: Map<string, number>;
	productNames: Map<string, string>;
	warehouseNames: Map<string, string>;
	userNames: Map<string, string>;
};

const buildContext = async (
	windowDays: number,
	now = new Date(),
): Promise<ScanContext> => {
	const todayStart = Date.UTC(
		now.getUTCFullYear(),
		now.getUTCMonth(),
		now.getUTCDate(),
	);
	const windowEnd = now;
	const windowStart = new Date(todayStart - (windowDays - 1) * DAY_MS);
	const windowMs = windowDays * DAY_MS;
	const baselineStart = new Date(
		windowStart.getTime() - BASELINE_WINDOWS * windowMs,
	);

	const [products, warehouses, users] = await Promise.all([
		prisma.product.findMany({
			select: {
				id: true,
				name: true,
				sku: true,
				costPrice: true,
				salePrice: true,
			},
		}),
		prisma.warehouse.findMany({ select: { id: true, name: true } }),
		prisma.user.findMany({ select: { id: true, name: true } }),
	]);

	return {
		windowStart,
		windowEnd,
		baselineStart,
		windowDays,
		bucketOf: (date: Date) => {
			const time = date.getTime();
			if (time >= windowStart.getTime() && time <= windowEnd.getTime())
				return 0;
			if (time < baselineStart.getTime() || time > windowEnd.getTime())
				return -1;
			return Math.floor((windowStart.getTime() - time - 1) / windowMs) + 1;
		},
		unitCost: new Map(
			products.map((product) => [
				product.id,
				Number(product.costPrice ?? product.salePrice ?? 0),
			]),
		),
		productNames: new Map(
			products.map((product) => [
				product.id,
				`${product.name} (${product.sku})`,
			]),
		),
		warehouseNames: new Map(
			warehouses.map((warehouse) => [warehouse.id, warehouse.name]),
		),
		userNames: new Map(users.map((user) => [user.id, user.name])),
	};
};

const emptyHistory = () => Array.from({ length: BASELINE_WINDOWS }, () => 0);

/** Stock decreases by adjustment, per user and per product/warehouse. */
const detectAdjustmentSpikes = async (
	ctx: ScanContext,
): Promise<Detected[]> => {
	const movements = await prisma.stockMovement.findMany({
		where: {
			type: MovementType.ADJUSTMENT,
			referenceType: "ADJUSTMENT_DECREASE",
			createdAt: { gte: ctx.baselineStart, lte: ctx.windowEnd },
		},
		select: {
			productId: true,
			warehouseId: true,
			createdById: true,
			quantity: true,
			createdAt: true,
		},
	});

	type Series = {
		current: number;
		currentUnits: number;
		currentCount: number;
		history: number[];
		warehouses: Set<string>;
	};
	const byUser = new Map<string, Series>();
	const byProduct = new Map<string, Series>();

	const add = (
		map: Map<string, Series>,
		key: string,
		bucket: number,
		value: number,
		units: number,
		warehouseId: string,
	) => {
		const series = map.get(key) ?? {
			current: 0,
			currentUnits: 0,
			currentCount: 0,
			history: emptyHistory(),
			warehouses: new Set<string>(),
		};
		if (bucket === 0) {
			series.current += value;
			series.currentUnits += units;
			series.currentCount++;
			series.warehouses.add(warehouseId);
		} else {
			series.history[bucket - 1] += value;
		}
		map.set(key, series);
	};

	for (const movement of movements) {
		const bucket = ctx.bucketOf(movement.createdAt);
		if (bucket < 0 || bucket > BASELINE_WINDOWS) continue;
		const value =
			movement.quantity * (ctx.unitCost.get(movement.productId) ?? 0);
		add(
			byUser,
			movement.createdById,
			bucket,
			value,
			movement.quantity,
			movement.warehouseId,
		);
		add(
			byProduct,
			`${movement.warehouseId}:${movement.productId}`,
			bucket,
			value,
			movement.quantity,
			movement.warehouseId,
		);
	}

	const minValue = Math.max(2000, config.ai_anomaly_high_value / 10);
	const results: Detected[] = [];
	const peerMedian = median(
		Array.from(byUser.values()).map((series) => series.current),
	);

	for (const [userId, series] of byUser) {
		if (series.current < minValue) continue;
		const z = robustZ(series.current, series.history, minValue / 2);
		const usual =
			series.history.reduce((sum, value) => sum + value, 0) / BASELINE_WINDOWS;
		if (z < Z_THRESHOLD || series.current < 3 * Math.max(usual, 1)) continue;

		const name = ctx.userNames.get(userId) ?? "a user";
		const reasons = [
			usual > 0
				? `Stock decreases recorded under ${name}'s account were ${round(series.current / usual, 1)}× their usual ${ctx.windowDays}-day level (${money(series.current)} vs about ${money(usual)}).`
				: `${money(series.current)} of stock decreases recorded under ${name}'s account, with none in the previous ${BASELINE_WINDOWS} periods.`,
			`${plural(series.currentCount, "adjustment")} totalling ${plural(series.currentUnits, "unit")} in ${plural(series.warehouses.size, "warehouse")}.`,
		];
		if (byUser.size > 2 && peerMedian > 0 && series.current >= 3 * peerMedian) {
			reasons.push(
				`This is ${round(series.current / peerMedian, 1)}× the median of other users in the same period.`,
			);
		}
		reasons.push(
			"Unexplained variance: please check the adjustment reasons and recount if needed.",
		);

		results.push({
			type: AnomalyType.ADJUSTMENT_SPIKE_USER,
			subjectKey: userId,
			title: `Unusual stock decreases recorded by ${name}`,
			reasons,
			score: round(z),
			valueAtStake: round(series.current),
			userId,
			warehouseId:
				series.warehouses.size === 1 ? Array.from(series.warehouses)[0] : null,
			metrics: {
				current: series.current,
				history: series.history,
				units: series.currentUnits,
			},
		});
	}

	for (const [key, series] of byProduct) {
		if (series.current < minValue) continue;
		const z = robustZ(series.current, series.history, minValue / 2);
		const usual =
			series.history.reduce((sum, value) => sum + value, 0) / BASELINE_WINDOWS;
		if (z < Z_THRESHOLD || series.current < 3 * Math.max(usual, 1)) continue;

		const [warehouseId, productId] = key.split(":");
		const product = ctx.productNames.get(productId) ?? "a product";
		const warehouse = ctx.warehouseNames.get(warehouseId) ?? "a warehouse";
		results.push({
			type: AnomalyType.ADJUSTMENT_SPIKE_PRODUCT,
			subjectKey: key,
			title: `Possible shrinkage of ${product} in ${warehouse}`,
			reasons: [
				`${plural(series.currentUnits, "unit")} (${money(series.current)}) written down by adjustment in the last ${ctx.windowDays} days.`,
				usual > 0
					? `That is ${round(series.current / usual, 1)}× the usual level for this product here.`
					: `No write-downs for this product here in the previous ${BASELINE_WINDOWS} periods.`,
				"Unexplained variance: consider a cycle count of this product.",
			],
			score: round(z),
			valueAtStake: round(series.current),
			productId,
			warehouseId,
			metrics: {
				current: series.current,
				history: series.history,
				units: series.currentUnits,
			},
		});
	}

	return results;
};

/** Stock movements recorded outside working hours (08:00–20:00 Dhaka). */
const detectAfterHours = async (ctx: ScanContext): Promise<Detected[]> => {
	const movements = await prisma.stockMovement.findMany({
		where: { createdAt: { gte: ctx.baselineStart, lte: ctx.windowEnd } },
		select: {
			type: true,
			productId: true,
			warehouseId: true,
			createdById: true,
			quantity: true,
			createdAt: true,
		},
	});

	type Series = {
		current: number;
		total: number;
		value: number;
		history: number[];
		warehouses: Set<string>;
	};
	const byUser = new Map<string, Series>();

	for (const movement of movements) {
		const bucket = ctx.bucketOf(movement.createdAt);
		if (bucket < 0) continue;
		const series = byUser.get(movement.createdById) ?? {
			current: 0,
			total: 0,
			value: 0,
			history: emptyHistory(),
			warehouses: new Set<string>(),
		};
		const hour = dhakaHour(movement.createdAt);
		const afterHours = hour < WORK_START_HOUR || hour >= WORK_END_HOUR;
		if (bucket === 0) {
			series.total++;
			if (afterHours) {
				series.current++;
				series.warehouses.add(movement.warehouseId);
				// Only outbound/write-down movements put stock value at risk.
				if (
					movement.type === MovementType.ADJUSTMENT ||
					movement.type === MovementType.TRANSFER_OUT ||
					movement.type === MovementType.DISPATCH
				) {
					series.value +=
						movement.quantity * (ctx.unitCost.get(movement.productId) ?? 0);
				}
			}
		} else if (afterHours) {
			series.history[bucket - 1]++;
		}
		byUser.set(movement.createdById, series);
	}

	const results: Detected[] = [];
	for (const [userId, series] of byUser) {
		if (series.current < 3) continue;
		const z = robustZ(series.current, series.history);
		const share = series.current / Math.max(series.total, 1);
		if (z < Z_THRESHOLD || share < 0.3) continue;

		const name = ctx.userNames.get(userId) ?? "a user";
		results.push({
			type: AnomalyType.AFTER_HOURS_ACTIVITY,
			subjectKey: userId,
			title: `After-hours stock activity under ${name}'s account`,
			reasons: [
				`${series.current} of ${series.total} stock movements (${Math.round(share * 100)}%) were recorded outside 08:00–20:00 Dhaka time.`,
				`Usually about ${plural(round(median(series.history), 1), "after-hours movement")} per ${ctx.windowDays}-day period.`,
				series.value > 0
					? `Outbound or written-down stock in those movements: ${money(series.value)}.`
					: "None of them removed stock.",
				"May be legitimate overtime; please confirm the work was planned.",
			],
			score: round(z),
			valueAtStake: round(series.value),
			userId,
			warehouseId:
				series.warehouses.size === 1 ? Array.from(series.warehouses)[0] : null,
			metrics: {
				current: series.current,
				total: series.total,
				history: series.history,
			},
		});
	}
	return results;
};

/** Damaged and short deliveries per supplier, against its own history. */
const detectSupplierQuality = async (ctx: ScanContext): Promise<Detected[]> => {
	const items = await prisma.gRNItem.findMany({
		where: {
			grn: { createdAt: { gte: ctx.baselineStart, lte: ctx.windowEnd } },
		},
		select: {
			acceptedQuantity: true,
			damagedQuantity: true,
			shortQuantity: true,
			purchaseOrderItem: { select: { unitPrice: true } },
			grn: {
				select: {
					createdAt: true,
					warehouseId: true,
					purchaseOrder: {
						select: {
							supplierId: true,
							supplier: { select: { companyName: true } },
						},
					},
				},
			},
		},
	});

	type Totals = {
		units: number;
		bad: number;
		damaged: number;
		short: number;
		value: number;
	};
	const blank = (): Totals => ({
		units: 0,
		bad: 0,
		damaged: 0,
		short: 0,
		value: 0,
	});
	const current = new Map<string, Totals>();
	const baseline = new Map<string, Totals>();
	const names = new Map<string, string>();
	const warehouses = new Map<string, Set<string>>();
	const all = blank();

	for (const item of items) {
		const bucket = ctx.bucketOf(item.grn.createdAt);
		if (bucket < 0) continue;
		const supplierId = item.grn.purchaseOrder.supplierId;
		names.set(supplierId, item.grn.purchaseOrder.supplier.companyName);
		const target = bucket === 0 ? current : baseline;
		const totals = target.get(supplierId) ?? blank();
		const bad = item.damagedQuantity + item.shortQuantity;
		totals.units += item.acceptedQuantity + bad;
		totals.bad += bad;
		totals.damaged += item.damagedQuantity;
		totals.short += item.shortQuantity;
		totals.value += bad * Number(item.purchaseOrderItem.unitPrice);
		target.set(supplierId, totals);
		if (bucket > 0) {
			all.units += item.acceptedQuantity + bad;
			all.bad += bad;
		} else {
			const set = warehouses.get(supplierId) ?? new Set<string>();
			set.add(item.grn.warehouseId);
			warehouses.set(supplierId, set);
		}
	}

	const companyRate = all.units > 0 ? all.bad / all.units : 0.02;
	const results: Detected[] = [];

	for (const [supplierId, totals] of current) {
		if (totals.units < 10) continue;
		const rate = totals.bad / totals.units;
		const history = baseline.get(supplierId);
		const expected =
			history && history.units >= 20
				? history.bad / history.units
				: companyRate;
		if (rate < 0.1 || rate < 2 * expected) continue;
		const z = rateZ(rate, expected, totals.units);
		if (z < Z_THRESHOLD) continue;

		const name = names.get(supplierId) ?? "a supplier";
		const set = warehouses.get(supplierId);
		results.push({
			type: AnomalyType.SUPPLIER_QUALITY,
			subjectKey: supplierId,
			title: `${name}: unusually many damaged or short deliveries`,
			reasons: [
				`${Math.round(rate * 100)}% of delivered units were damaged or short in the last ${ctx.windowDays} days (${totals.damaged} damaged, ${totals.short} short of ${totals.units}).`,
				history && history.units >= 20
					? `This supplier's usual rate is ${Math.round(expected * 100)}%.`
					: `The usual rate across all suppliers is ${Math.round(expected * 100)}%.`,
				`Value of damaged or missing goods: ${money(totals.value)}.`,
				"Consider raising it with the supplier and checking the GRN photos.",
			],
			score: round(z),
			valueAtStake: round(totals.value),
			supplierId,
			warehouseId: set && set.size === 1 ? Array.from(set)[0] : null,
			metrics: {
				...totals,
				rate: round(rate, 3),
				expectedRate: round(expected, 3),
			},
		});
	}
	return results;
};

/** Units lost between dispatch and receipt on inter-warehouse transfers. */
const detectTransferLoss = async (ctx: ScanContext): Promise<Detected[]> => {
	const transfers = await prisma.transfer.findMany({
		where: {
			status: TransferStatus.RECEIVED,
			receivedAt: { gte: ctx.baselineStart, lte: ctx.windowEnd },
		},
		select: {
			id: true,
			transferNumber: true,
			sourceWarehouseId: true,
			destinationWarehouseId: true,
			receivedAt: true,
			items: {
				select: {
					productId: true,
					quantity: true,
					receivedQuantity: true,
					damagedQuantity: true,
				},
			},
		},
	});

	const routeHistory = new Map<string, { sent: number; lost: number }>();
	const all = { sent: 0, lost: 0 };
	const currentTransfers: typeof transfers = [];

	for (const transfer of transfers) {
		if (!transfer.receivedAt) continue;
		const bucket = ctx.bucketOf(transfer.receivedAt);
		if (bucket < 0) continue;
		if (bucket === 0) {
			currentTransfers.push(transfer);
			continue;
		}
		const route = `${transfer.sourceWarehouseId}>${transfer.destinationWarehouseId}`;
		const history = routeHistory.get(route) ?? { sent: 0, lost: 0 };
		for (const item of transfer.items) {
			const lost = Math.max(
				0,
				item.quantity - (item.receivedQuantity ?? item.quantity),
			);
			history.sent += item.quantity;
			history.lost += lost;
			all.sent += item.quantity;
			all.lost += lost;
		}
		routeHistory.set(route, history);
	}

	const results: Detected[] = [];
	const companyRate = all.sent > 0 ? all.lost / all.sent : 0.01;

	for (const transfer of currentTransfers) {
		let sent = 0;
		let missing = 0;
		let damaged = 0;
		let value = 0;
		for (const item of transfer.items) {
			const received = item.receivedQuantity ?? item.quantity;
			const itemMissing = Math.max(
				0,
				item.quantity - received - item.damagedQuantity,
			);
			sent += item.quantity;
			missing += itemMissing;
			damaged += item.damagedQuantity;
			value +=
				(itemMissing + item.damagedQuantity) *
				(ctx.unitCost.get(item.productId) ?? 0);
		}
		const lost = missing + damaged;
		if (lost === 0 || sent === 0) continue;

		const rate = lost / sent;
		const route = `${transfer.sourceWarehouseId}>${transfer.destinationWarehouseId}`;
		const history = routeHistory.get(route);
		const expected =
			history && history.sent >= 50 ? history.lost / history.sent : companyRate;
		const z = rateZ(rate, expected, sent);
		if (rate < 0.03 || z < Z_THRESHOLD || value < 1000) continue;

		const source =
			ctx.warehouseNames.get(transfer.sourceWarehouseId) ?? "source";
		const destination =
			ctx.warehouseNames.get(transfer.destinationWarehouseId) ?? "destination";
		results.push({
			type: AnomalyType.TRANSFER_LOSS,
			subjectKey: transfer.id,
			title: `Transfer ${transfer.transferNumber} arrived with ${plural(lost, "unit")} missing or damaged`,
			reasons: [
				`${source} → ${destination}: ${plural(missing, "unit")} missing and ${damaged} damaged out of ${sent} sent (${Math.round(rate * 100)}%).`,
				`Usual loss on this route is ${round(expected * 100, 1)}%.`,
				`Value lost: ${money(value)}.`,
				"Unexplained variance: check the transfer difference reasons and the vehicle handover.",
			],
			score: round(z),
			valueAtStake: round(value),
			warehouseId: transfer.destinationWarehouseId,
			metrics: {
				sent,
				missing,
				damaged,
				rate: round(rate, 3),
				expectedRate: round(expected, 4),
			},
		});
	}
	return results;
};

/** Sudden jumps in a product's sales, which can be data errors or real demand. */
const detectSalesSpikes = async (ctx: ScanContext): Promise<Detected[]> => {
	const items = await prisma.salesOrderItem.findMany({
		where: {
			salesOrder: {
				createdAt: { gte: ctx.baselineStart, lte: ctx.windowEnd },
				status: {
					in: [
						SalesOrderStatus.CONFIRMED,
						SalesOrderStatus.PICKING,
						SalesOrderStatus.PACKED,
						SalesOrderStatus.DISPATCHED,
						SalesOrderStatus.DELIVERED,
					],
				},
			},
		},
		select: {
			productId: true,
			quantity: true,
			unitPrice: true,
			salesOrder: {
				select: { warehouseId: true, createdAt: true, customerId: true },
			},
		},
	});

	type Series = {
		current: number;
		value: number;
		history: number[];
		customers: Map<string, number>;
	};
	const series = new Map<string, Series>();
	for (const item of items) {
		const bucket = ctx.bucketOf(item.salesOrder.createdAt);
		if (bucket < 0) continue;
		const key = `${item.salesOrder.warehouseId}:${item.productId}`;
		const entry = series.get(key) ?? {
			current: 0,
			value: 0,
			history: emptyHistory(),
			customers: new Map(),
		};
		if (bucket === 0) {
			entry.current += item.quantity;
			entry.value += item.quantity * Number(item.unitPrice);
			entry.customers.set(
				item.salesOrder.customerId,
				(entry.customers.get(item.salesOrder.customerId) ?? 0) + item.quantity,
			);
		} else {
			entry.history[bucket - 1] += item.quantity;
		}
		series.set(key, entry);
	}

	const results: Detected[] = [];
	for (const [key, entry] of series) {
		const activePeriods = entry.history.filter((value) => value > 0).length;
		if (activePeriods < 4 || entry.current < 10) continue;
		const usual = median(entry.history);
		const z = robustZ(entry.current, entry.history);
		if (z < 4 || entry.current < 3 * Math.max(usual, 1)) continue;

		const [warehouseId, productId] = key.split(":");
		const topCustomerShare =
			Math.max(...Array.from(entry.customers.values())) / entry.current;
		results.push({
			type: AnomalyType.SALES_SPIKE,
			subjectKey: key,
			title: `Sales spike: ${ctx.productNames.get(productId) ?? "a product"} in ${ctx.warehouseNames.get(warehouseId) ?? "a warehouse"}`,
			reasons: [
				`${plural(entry.current, "unit")} ordered in the last ${ctx.windowDays} days vs a usual ${round(usual, 1)} (${round(entry.current / Math.max(usual, 1), 1)}×).`,
				topCustomerShare >= 0.6
					? `${Math.round(topCustomerShare * 100)}% of it came from a single customer.`
					: `Spread across ${plural(entry.customers.size, "customer")}.`,
				"Check for a data-entry error before reordering; if demand is real, review the forecast.",
			],
			score: round(z),
			valueAtStake: 0,
			productId,
			warehouseId,
			maxSeverity: AnomalySeverity.MEDIUM,
			metrics: {
				current: entry.current,
				history: entry.history,
				salesValue: round(entry.value),
			},
		});
	}
	return results;
};

const runScan = async (options: { windowDays?: number } = {}) => {
	const windowDays = options.windowDays ?? 7;
	const ctx = await buildContext(windowDays);

	const detectors = await Promise.all([
		detectAdjustmentSpikes(ctx),
		detectAfterHours(ctx),
		detectSupplierQuality(ctx),
		detectTransferLoss(ctx),
		detectSalesSpikes(ctx),
	]);
	const detected = detectors.flat();

	const windowKey = ctx.windowStart.toISOString().slice(0, 10);
	// The window moves every day, so findings are matched by subject instead of
	// by date. Otherwise a reviewed anomaly would come back the next morning.
	const known = await prisma.anomaly.findMany({
		where: {
			OR: [
				{ windowEnd: { gte: ctx.windowStart } },
				{ type: AnomalyType.TRANSFER_LOSS },
				{ reviewedAt: { gte: new Date(Date.now() - FEEDBACK_DAYS * DAY_MS) } },
			],
		},
		orderBy: { detectedAt: "asc" },
		select: {
			id: true,
			dedupeKey: true,
			status: true,
			severity: true,
			score: true,
			valueAtStake: true,
			windowEnd: true,
		},
	});
	const latest = new Map<string, (typeof known)[number]>();
	const reviews = new Map<string, { falseAlarms: number; confirmed: number }>();
	for (const row of known) {
		const subject = subjectOf(row.dedupeKey);
		latest.set(subject, row);
		const tally = reviews.get(subject) ?? { falseAlarms: 0, confirmed: 0 };
		if (row.status === AnomalyStatus.FALSE_ALARM) tally.falseAlarms++;
		if (row.status === AnomalyStatus.CONFIRMED) tally.confirmed++;
		reviews.set(subject, tally);
	}

	let created = 0;
	let updated = 0;
	let muted = 0;
	const newHigh: Array<{
		id: string;
		title: string;
		warehouseId: string | null;
	}> = [];

	for (const item of detected) {
		const subject = `${item.type}:${item.subjectKey}`;
		const severity = severityFor(item);
		const tally = reviews.get(subject) ?? { falseAlarms: 0, confirmed: 0 };
		const factor = feedbackFactor(
			tally,
			item.valueAtStake >= config.ai_anomaly_high_value,
		);
		if (item.score < Z_THRESHOLD * factor) {
			muted++;
			continue;
		}

		const previous = latest.get(subject);
		const decision = decide(
			previous && {
				...previous,
				valueAtStake: Number(previous.valueAtStake),
			},
			item,
			ctx.windowStart,
			item.type === AnomalyType.TRANSFER_LOSS,
		);
		if (decision === "skip") {
			muted++;
			continue;
		}

		const data = {
			severity,
			title: item.title.slice(0, 255),
			reasons: item.reasons,
			score: item.score,
			valueAtStake: item.valueAtStake,
			metrics: { ...item.metrics, windowDays } as Prisma.InputJsonValue,
			windowEnd: ctx.windowEnd,
		};

		if (decision === "update" && previous) {
			// Refresh only while it is still open, in case someone just reviewed it.
			const result = await prisma.anomaly.updateMany({
				where: { id: previous.id, status: AnomalyStatus.OPEN },
				data,
			});
			updated += result.count;
			if (
				result.count &&
				severity === AnomalySeverity.HIGH &&
				previous.severity !== AnomalySeverity.HIGH
			) {
				newHigh.push({
					id: previous.id,
					title: data.title,
					warehouseId: item.warehouseId ?? null,
				});
			}
			continue;
		}

		const key = `${subject}:${windowDays}d:${windowKey}`;
		const anomaly = await prisma.anomaly
			.create({
				data: {
					...data,
					type: item.type,
					dedupeKey: previous?.dedupeKey.startsWith(key)
						? `${key}#${tally.falseAlarms + tally.confirmed}`
						: key,
					warehouseId: item.warehouseId ?? null,
					productId: item.productId ?? null,
					userId: item.userId ?? null,
					supplierId: item.supplierId ?? null,
					windowStart: ctx.windowStart,
				},
			})
			.catch((error: { code?: string }) => {
				// Another scan running at the same moment got there first.
				if (error.code === "P2002") return null;
				throw error;
			});
		if (!anomaly) continue;
		created++;
		if (severity === AnomalySeverity.HIGH) {
			newHigh.push({
				id: anomaly.id,
				title: anomaly.title,
				warehouseId: anomaly.warehouseId,
			});
		}
	}

	for (const anomaly of newHigh) {
		const recipients = await getAlertRecipientIds(
			anomaly.warehouseId ?? undefined,
		);
		await notifyUsers({
			userIds: recipients,
			type: NotificationType.STOCK,
			title: "High-severity stock anomaly",
			message: anomaly.title,
			data: { anomalyId: anomaly.id },
		}).catch((error) => console.error("Anomaly notification failed:", error));
	}

	return {
		windowStart: ctx.windowStart,
		windowEnd: ctx.windowEnd,
		windowDays,
		detected: detected.length,
		created,
		updated,
		muted,
		highSeverityCreated: newHigh.length,
	};
};

/** Warehouse managers only see anomalies in their warehouses (or global ones). */
export const anomalyScope = async (
	user: RequestUser,
): Promise<Prisma.AnomalyWhereInput> => {
	const scope = await getWarehouseScopeIds(user);
	if (scope === null) return {};
	return {
		OR: [
			{ warehouseId: { in: scope } },
			{ warehouseId: null, supplierId: { not: null } },
		],
	};
};

type ListQuery = {
	page?: number;
	limit?: number;
	status?: AnomalyStatus;
	severity?: AnomalySeverity;
	type?: AnomalyType;
	warehouseId?: string;
};

const listAnomalies = async (user: RequestUser, query: ListQuery) => {
	const { page, limit, skip } = getPagination(query);
	const where: Prisma.AnomalyWhereInput = {
		AND: [
			await anomalyScope(user),
			{
				...(query.status ? { status: query.status } : {}),
				...(query.severity ? { severity: query.severity } : {}),
				...(query.type ? { type: query.type } : {}),
				...(query.warehouseId ? { warehouseId: query.warehouseId } : {}),
			},
		],
	};
	const [data, total] = await Promise.all([
		prisma.anomaly.findMany({
			where,
			orderBy: [{ status: "asc" }, { detectedAt: "desc" }],
			skip,
			take: limit,
		}),
		prisma.anomaly.count({ where }),
	]);
	return { data, meta: buildMeta(page, limit, total) };
};

const getAnomaly = async (user: RequestUser, id: string) => {
	const anomaly = await prisma.anomaly.findFirst({
		where: { AND: [{ id }, await anomalyScope(user)] },
	});
	if (!anomaly) throw new AppError(httpStatus.NOT_FOUND, "Anomaly not found");
	return anomaly;
};

const reviewAnomaly = async (
	user: RequestUser,
	id: string,
	payload: { status: "CONFIRMED" | "FALSE_ALARM"; note?: string },
) => {
	const anomaly = await getAnomaly(user, id);
	if (anomaly.status !== AnomalyStatus.OPEN) {
		throw new AppError(
			httpStatus.CONFLICT,
			"This anomaly has already been reviewed",
		);
	}
	if (anomaly.userId === user.userId) {
		throw new AppError(
			httpStatus.CONFLICT,
			"This anomaly is about your own activity. Someone else has to review it.",
		);
	}
	const reviewed = await prisma.anomaly.updateMany({
		where: { id: anomaly.id, status: AnomalyStatus.OPEN },
		data: {
			status: payload.status,
			reviewNote: payload.note ?? null,
			reviewedById: user.userId,
			reviewedAt: new Date(),
		},
	});
	if (reviewed.count === 0) {
		throw new AppError(
			httpStatus.CONFLICT,
			"This anomaly has already been reviewed",
		);
	}
	return getAnomaly(user, id);
};

export const anomalyService = {
	runScan,
	listAnomalies,
	getAnomaly,
	reviewAnomaly,
};
