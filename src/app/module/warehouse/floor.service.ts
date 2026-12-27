import httpStatus from "http-status";
import { LocationType } from "../../../generated/prisma/enums.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import type { RequestUser } from "../../middleware/checkAuth.js";
import { isBatchExpired } from "../../utils/inventory.js";
import { binPaths, walkingOrder } from "../../utils/walkingRoute.js";
import { assertWarehouseAccess } from "../../utils/warehouseScope.js";

const EXPIRING_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Every bin with how full it is and what is in it, for the floor view. */
const getFloor = async (id: string, user: RequestUser) => {
	const warehouse = await prisma.warehouse.findUnique({
		where: { id },
		select: { id: true, name: true, code: true, city: true },
	});
	if (!warehouse) {
		throw new AppError(httpStatus.NOT_FOUND, "Warehouse not found");
	}
	await assertWarehouseAccess(user, id);

	const [locations, stock, low] = await Promise.all([
		prisma.location.findMany({
			where: { warehouseId: id, isActive: true },
			select: {
				id: true,
				code: true,
				type: true,
				parentId: true,
				capacity: true,
			},
		}),
		prisma.inventory.findMany({
			where: {
				warehouseId: id,
				OR: [{ quantityOnHand: { gt: 0 } }, { quantityDamaged: { gt: 0 } }],
			},
			select: {
				locationId: true,
				quantityOnHand: true,
				quantityReserved: true,
				quantityDamaged: true,
				product: { select: { id: true, name: true, sku: true } },
				batch: { select: { batchNumber: true, expiryDate: true } },
			},
		}),
		prisma.reorderLevel.findMany({
			where: { warehouseId: id, lowStockAlertActive: true },
			select: { productId: true },
		}),
	]);

	const lowIds = new Set(low.map((level) => level.productId));
	const soon = Date.now() + EXPIRING_DAYS * DAY_MS;
	const byBin = new Map<string, typeof stock>();
	for (const row of stock) {
		byBin.set(row.locationId, [...(byBin.get(row.locationId) ?? []), row]);
	}
	const paths = binPaths(locations);

	const bins = locations.flatMap((location) => {
		const path = paths.get(location.id);
		if (location.type !== LocationType.BIN || !path) return [];
		const rows = byBin.get(location.id) ?? [];
		return [
			{
				id: location.id,
				code: location.code,
				path,
				capacity: location.capacity,
				used: rows.reduce(
					(sum, row) => sum + row.quantityOnHand + row.quantityDamaged,
					0,
				),
				products: rows.map((row) => ({
					productId: row.product.id,
					name: row.product.name,
					sku: row.product.sku,
					onHand: row.quantityOnHand,
					reserved: row.quantityReserved,
					damaged: row.quantityDamaged,
					batchNumber: row.batch?.batchNumber ?? null,
					expiryDate: row.batch?.expiryDate?.toISOString().slice(0, 10) ?? null,
					expired: isBatchExpired(row.batch?.expiryDate),
					expiringSoon: row.batch?.expiryDate
						? row.batch.expiryDate.getTime() <= soon
						: false,
					lowStock: lowIds.has(row.product.id),
				})),
			},
		];
	});

	return { warehouse, bins: walkingOrder(bins) };
};

export const floorService = { getFloor };
