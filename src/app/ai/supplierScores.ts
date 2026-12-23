import { PurchaseOrderStatus } from "../../generated/prisma/enums.js";
import { prisma } from "../lib/prisma.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const round = (value: number, digits = 2) => Number(value.toFixed(digits));

export type SupplierPerformance = {
	supplierId: string;
	companyName: string;
	averageRating: number | null;
	purchaseOrdersReceived: number;
	/** accepted ÷ ordered on received purchase orders */
	fillRate: number | null;
	/** damaged ÷ (accepted + damaged + short) */
	damageRate: number | null;
	shortRate: number | null;
	/** average days from PO sent to first goods receipt */
	measuredLeadTimeDays: number | null;
	/** share of POs whose first receipt came on or before the promised date */
	onTimeRate: number | null;
};

/**
 * Measures supplier performance from the last `lookbackDays` of purchase
 * orders and goods receipts. Everything here is computed, not guessed.
 */
export const getSupplierPerformance = async (
	supplierIds?: string[],
	lookbackDays = 365,
): Promise<Map<string, SupplierPerformance>> => {
	const since = new Date(Date.now() - lookbackDays * DAY_MS);

	const suppliers = await prisma.supplier.findMany({
		where: supplierIds ? { id: { in: supplierIds } } : {},
		select: { id: true, companyName: true, averageRating: true },
	});

	const orders = await prisma.purchaseOrder.findMany({
		where: {
			supplierId: { in: suppliers.map((supplier) => supplier.id) },
			sentAt: { gte: since },
			status: {
				in: [
					PurchaseOrderStatus.PARTIALLY_RECEIVED,
					PurchaseOrderStatus.RECEIVED,
					PurchaseOrderStatus.CLOSED,
				],
			},
		},
		select: {
			supplierId: true,
			sentAt: true,
			expectedDate: true,
			confirmedDeliveryDate: true,
			items: { select: { quantity: true } },
			grns: {
				select: {
					createdAt: true,
					items: {
						select: {
							acceptedQuantity: true,
							damagedQuantity: true,
							shortQuantity: true,
						},
					},
				},
				orderBy: { createdAt: "asc" },
			},
		},
	});

	type Totals = {
		orders: number;
		ordered: number;
		accepted: number;
		damaged: number;
		short: number;
		leadDays: number[];
		onTime: number;
		withPromise: number;
	};
	const totals = new Map<string, Totals>();

	for (const order of orders) {
		if (order.grns.length === 0) continue;
		const entry = totals.get(order.supplierId) ?? {
			orders: 0,
			ordered: 0,
			accepted: 0,
			damaged: 0,
			short: 0,
			leadDays: [],
			onTime: 0,
			withPromise: 0,
		};

		entry.orders++;
		entry.ordered += order.items.reduce((sum, item) => sum + item.quantity, 0);
		for (const grn of order.grns) {
			for (const item of grn.items) {
				entry.accepted += item.acceptedQuantity;
				entry.damaged += item.damagedQuantity;
				entry.short += item.shortQuantity;
			}
		}

		const firstReceipt = order.grns[0].createdAt;
		if (order.sentAt) {
			entry.leadDays.push(
				Math.max(0, (firstReceipt.getTime() - order.sentAt.getTime()) / DAY_MS),
			);
		}

		const promised = order.confirmedDeliveryDate ?? order.expectedDate;
		if (promised) {
			entry.withPromise++;
			// Date-only promise: on time if received before the end of that day.
			if (firstReceipt.getTime() < promised.getTime() + DAY_MS) entry.onTime++;
		}

		totals.set(order.supplierId, entry);
	}

	const result = new Map<string, SupplierPerformance>();
	for (const supplier of suppliers) {
		const entry = totals.get(supplier.id);
		const handled = entry ? entry.accepted + entry.damaged + entry.short : 0;
		result.set(supplier.id, {
			supplierId: supplier.id,
			companyName: supplier.companyName,
			averageRating:
				supplier.averageRating && Number(supplier.averageRating) > 0
					? Number(supplier.averageRating)
					: null,
			purchaseOrdersReceived: entry?.orders ?? 0,
			fillRate:
				entry && entry.ordered > 0
					? round(Math.min(1, entry.accepted / entry.ordered), 3)
					: null,
			damageRate:
				entry && handled > 0 ? round(entry.damaged / handled, 3) : null,
			shortRate: entry && handled > 0 ? round(entry.short / handled, 3) : null,
			measuredLeadTimeDays:
				entry && entry.leadDays.length > 0
					? round(
							entry.leadDays.reduce((sum, value) => sum + value, 0) /
								entry.leadDays.length,
							1,
						)
					: null,
			onTimeRate:
				entry && entry.withPromise > 0
					? round(entry.onTime / entry.withPromise, 3)
					: null,
		});
	}

	return result;
};

export type SupplierOption = {
	supplierId: string;
	supplierName: string;
	productId: string;
	unitPrice: number;
	promisedLeadTimeDays: number;
	measuredLeadTimeDays: number | null;
	fillRate: number | null;
	damageRate: number | null;
	onTimeRate: number | null;
	averageRating: number | null;
	/** 0–100, higher is better. Weighted price, speed, reliability and rating. */
	score: number;
};

/**
 * Ranks the active suppliers of each product. Missing history is treated as
 * neutral (0.7) so new suppliers are neither favoured nor excluded.
 */
export const rankSupplierOptions = async (productIds: string[]) => {
	const links = await prisma.supplierProduct.findMany({
		where: {
			productId: { in: productIds },
			isActive: true,
			supplier: { isActive: true },
		},
		select: {
			supplierId: true,
			productId: true,
			unitPrice: true,
			leadTimeDays: true,
			supplier: { select: { companyName: true } },
		},
	});

	const performance = await getSupplierPerformance(
		Array.from(new Set(links.map((link) => link.supplierId))),
	);

	const byProduct = new Map<string, SupplierOption[]>();
	const grouped = new Map<string, typeof links>();
	for (const link of links) {
		const list = grouped.get(link.productId) ?? [];
		list.push(link);
		grouped.set(link.productId, list);
	}

	for (const [productId, options] of grouped) {
		const prices = options.map((option) => Number(option.unitPrice));
		const minPrice = Math.min(...prices);
		const leads = options.map((option) => {
			const perf = performance.get(option.supplierId);
			return Math.max(1, perf?.measuredLeadTimeDays ?? option.leadTimeDays);
		});
		const minLead = Math.min(...leads);

		const ranked = options.map((option, index) => {
			const perf = performance.get(option.supplierId);
			const price = Number(option.unitPrice);
			const priceScore = price > 0 ? minPrice / price : 1;
			const leadScore = minLead / leads[index];
			const fill = perf?.fillRate ?? 0.7;
			const quality =
				perf?.damageRate !== null && perf?.damageRate !== undefined
					? Math.max(0, 1 - perf.damageRate * 5)
					: 0.7;
			const onTime = perf?.onTimeRate ?? 0.7;
			const rating = perf?.averageRating ? perf.averageRating / 5 : 0.7;

			const score =
				0.35 * priceScore +
				0.15 * leadScore +
				0.15 * fill +
				0.1 * quality +
				0.1 * onTime +
				0.15 * rating;

			return {
				supplierId: option.supplierId,
				supplierName: option.supplier.companyName,
				productId,
				unitPrice: price,
				promisedLeadTimeDays: option.leadTimeDays,
				measuredLeadTimeDays: perf?.measuredLeadTimeDays ?? null,
				fillRate: perf?.fillRate ?? null,
				damageRate: perf?.damageRate ?? null,
				onTimeRate: perf?.onTimeRate ?? null,
				averageRating: perf?.averageRating ?? null,
				score: round(score * 100, 1),
			};
		});

		ranked.sort((left, right) => right.score - left.score);
		byProduct.set(productId, ranked);
	}

	return byProduct;
};
