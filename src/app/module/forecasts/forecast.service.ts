import httpStatus from "http-status";
import { Prisma } from "../../../generated/prisma/client.js";
import { PurchaseOrderStatus } from "../../../generated/prisma/enums.js";
import {
	rankSupplierOptions,
	type SupplierOption,
} from "../../ai/supplierScores.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import { dhakaDate, dhakaDayStart } from "../../utils/dhaka.js";
import { forecastDemand } from "../../utils/forecast.js";
import { availableQuantity } from "../../utils/inventory.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import type { ListForecastsQuery } from "./forecast.validation.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
/** Two years and a bit: enough to compare a season with the one before. */
const HISTORY_WEEKS = 110;
/** An order should last until the next monthly buying round. */
const COVER_DAYS = 30;
const DEFAULT_LEAD_DAYS = 7;
const CHART_WEEKS = 12;

const keyOf = (row: { warehouseId: string; productId: string }) =>
	`${row.warehouseId}:${row.productId}`;

/** Units sold per product, warehouse and week, added up by the database. */
const weeklySales = async (
	today: string,
	filter: { warehouseId?: string; productId?: string },
) => {
	const start = new Date(
		dhakaDayStart(today).getTime() - HISTORY_WEEKS * WEEK_MS,
	);
	const rows = await prisma.$queryRaw<
		Array<{
			productId: string;
			warehouseId: string;
			weeks: Record<string, number>;
		}>
	>`
		SELECT "productId", "warehouseId", json_object_agg(ago, units) AS weeks
		FROM (
			SELECT i."productId", o."warehouseId",
				((${today}::date - (o."createdAt" AT TIME ZONE 'Asia/Dhaka')::date) - 1) / 7 AS ago,
				SUM(i.quantity)::int AS units
			FROM "SalesOrderItem" i
			JOIN "SalesOrder" o ON o.id = i."salesOrderId"
			WHERE o.status IN ('DISPATCHED', 'DELIVERED')
				AND o."createdAt" >= ${start}
				AND o."createdAt" < ${dhakaDayStart(today)}
				${filter.warehouseId ? Prisma.sql`AND o."warehouseId" = ${filter.warehouseId}` : Prisma.empty}
				${filter.productId ? Prisma.sql`AND i."productId" = ${filter.productId}` : Prisma.empty}
			GROUP BY 1, 2, 3
		) AS weekly
		GROUP BY 1, 2`;
	return new Map(rows.map((row) => [keyOf(row), row.weeks]));
};

/** Oldest week first, starting when the product was added or first sold. */
export const toSeries = (
	weeks: Record<string, number>,
	ageDays: number,
): number[] => {
	const oldestSale = Math.max(-1, ...Object.keys(weeks).map(Number));
	const length = Math.min(
		HISTORY_WEEKS,
		Math.max(oldestSale + 1, Math.floor(ageDays / 7)),
	);
	return Array.from(
		{ length },
		(_, index) => weeks[String(length - 1 - index)] ?? 0,
	);
};

const leadTime = (options?: SupplierOption[]) => {
	const best = options?.[0];
	if (!best) return DEFAULT_LEAD_DAYS;
	return Math.max(
		1,
		Math.ceil(best.measuredLeadTimeDays ?? best.promisedLeadTimeDays),
	);
};

/** Every product and warehouse with its forecast, before paging. */
const computeForecasts = async (filter: {
	warehouseId?: string;
	productId?: string;
}) => {
	const today = dhakaDate();
	const todayStart = dhakaDayStart(today).getTime();
	const byProduct = filter.productId ? { productId: filter.productId } : {};
	const byBoth = {
		...byProduct,
		...(filter.warehouseId ? { warehouseId: filter.warehouseId } : {}),
	};

	const [products, warehouses, inventories, incomingItems, levels, sales] =
		await Promise.all([
			prisma.product.findMany({
				where: {
					isActive: true,
					...(filter.productId ? { id: filter.productId } : {}),
				},
				select: { id: true, sku: true, name: true, createdAt: true },
			}),
			prisma.warehouse.findMany({
				where: filter.warehouseId ? { id: filter.warehouseId } : {},
				select: { id: true, name: true, code: true },
			}),
			prisma.inventory.findMany({
				where: byBoth,
				select: {
					productId: true,
					warehouseId: true,
					quantityOnHand: true,
					quantityReserved: true,
					batch: { select: { expiryDate: true } },
				},
			}),
			prisma.purchaseOrderItem.findMany({
				where: {
					...byProduct,
					purchaseOrder: {
						...(filter.warehouseId ? { warehouseId: filter.warehouseId } : {}),
						status: {
							in: [
								PurchaseOrderStatus.APPROVED,
								PurchaseOrderStatus.SENT,
								PurchaseOrderStatus.PARTIALLY_RECEIVED,
							],
						},
					},
				},
				select: {
					productId: true,
					quantity: true,
					acceptedQuantity: true,
					purchaseOrder: { select: { warehouseId: true } },
				},
			}),
			prisma.reorderLevel.findMany({
				where: byBoth,
				select: {
					productId: true,
					warehouseId: true,
					reorderLevel: true,
					safetyStock: true,
				},
			}),
			weeklySales(today, filter),
		]);

	const productMap = new Map(products.map((product) => [product.id, product]));
	const warehouseMap = new Map(
		warehouses.map((warehouse) => [warehouse.id, warehouse]),
	);

	const available = new Map<string, number>();
	for (const row of inventories) {
		const key = keyOf(row);
		available.set(
			key,
			(available.get(key) ?? 0) +
				availableQuantity(row, row.batch?.expiryDate ?? null),
		);
	}
	const incoming = new Map<string, number>();
	for (const item of incomingItems) {
		const key = `${item.purchaseOrder.warehouseId}:${item.productId}`;
		incoming.set(
			key,
			(incoming.get(key) ?? 0) +
				Math.max(0, item.quantity - item.acceptedQuantity),
		);
	}
	const levelMap = new Map(levels.map((level) => [keyOf(level), level]));

	const keys = new Set([
		...available.keys(),
		...incoming.keys(),
		...levelMap.keys(),
		...sales.keys(),
		// One warehouse was picked: list everything it could stock.
		...(filter.warehouseId
			? products.map((product) => `${filter.warehouseId}:${product.id}`)
			: []),
	]);

	const suppliers = await rankSupplierOptions(products.map(({ id }) => id));

	return Array.from(keys).flatMap((key) => {
		const [warehouseId, productId] = key.split(":");
		const product = productMap.get(productId);
		const warehouse = warehouseMap.get(warehouseId);
		if (!product || !warehouse) return [];

		const weekly = toSeries(
			sales.get(key) ?? {},
			(todayStart - product.createdAt.getTime()) / DAY_MS,
		);
		const result = forecastDemand({ weekly, end: todayStart });
		const leadTimeDays = leadTime(suppliers.get(productId));
		const stock = available.get(key) ?? 0;
		const onTheWay = incoming.get(key) ?? 0;
		const safetyStock = levelMap.get(key)?.safetyStock ?? 0;
		const monthly = result ? Number(result.demand(COVER_DAYS).toFixed(2)) : 0;
		const perDay = monthly / COVER_DAYS;

		return [
			{
				productId,
				productSku: product.sku,
				productName: product.name,
				warehouseId,
				warehouseName: warehouse.name,
				warehouseCode: warehouse.code,
				/** Expected units over the next 30 days. */
				forecast: monthly,
				safetyStock,
				reorderLevel: levelMap.get(key)?.reorderLevel ?? 0,
				available: stock,
				incoming: onTheWay,
				leadTimeDays,
				/** Days the available stock lasts at the forecast pace. */
				daysOfStock: perDay > 0 ? Math.floor(stock / perDay) : null,
				suggestedOrder: result
					? Math.max(
							0,
							Math.ceil(
								result.demand(leadTimeDays + COVER_DAYS) +
									safetyStock -
									stock -
									onTheWay,
							),
						)
					: null,
				method: result?.method ?? null,
				confidence: result?.confidence ?? null,
				typicalError: result?.error ?? null,
				change: result?.change ?? null,
				ramadanEffect: result && result.ramadan !== 1 ? result.ramadan : null,
				recentWeeks: weekly.slice(-CHART_WEEKS),
				notEnoughData: !result,
				message: result
					? null
					: "Not enough data: less than 4 weeks of history",
				windowStart: dhakaDate(new Date(todayStart - weekly.length * WEEK_MS)),
				windowEnd: dhakaDate(new Date(todayStart - 1)),
			},
		];
	});
};

export type ForecastRow = Awaited<ReturnType<typeof computeForecasts>>[number];

const listForecasts = async (query: ListForecastsQuery) => {
	if (query.warehouseId) {
		const warehouse = await prisma.warehouse.findUnique({
			where: { id: query.warehouseId },
			select: { id: true },
		});
		if (!warehouse) {
			throw new AppError(httpStatus.NOT_FOUND, "Warehouse not found");
		}
	}

	let rows = await computeForecasts(query);

	if (query.searchTerm) {
		const term = query.searchTerm.toLowerCase();
		rows = rows.filter((row) =>
			[row.productName, row.productSku, row.warehouseName].some((text) =>
				text.toLowerCase().includes(term),
			),
		);
	}

	const sortBy = query.sortBy ?? "suggestedOrder";
	const direction = (query.sortOrder ?? "desc") === "asc" ? 1 : -1;
	rows.sort((left, right) => {
		if (sortBy === "productName") {
			return direction * left.productName.localeCompare(right.productName);
		}
		const leftValue = left[sortBy];
		const rightValue = right[sortBy];
		if (leftValue === null) return rightValue === null ? 0 : 1;
		if (rightValue === null) return -1;
		return direction * (leftValue - rightValue);
	});

	const { page, limit, skip } = getPagination(query);
	return {
		data: rows.slice(skip, skip + limit),
		meta: buildMeta(page, limit, rows.length),
	};
};

export const forecastService = { listForecasts, computeForecasts };
