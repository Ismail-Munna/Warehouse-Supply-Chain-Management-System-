import httpStatus from "http-status";
import type { Prisma } from "../../../generated/prisma/client.js";
import {
	GRNStatus,
	LocationType,
	PurchaseOrderStatus,
	UserRole,
	UserStatus,
} from "../../../generated/prisma/enums.js";
import { AppError } from "../../errors/AppError.js";
import { prisma, stockTransactionOptions } from "../../lib/prisma.js";
import { emitToWarehouse } from "../../lib/socket.js";
import type { RequestUser } from "../../middleware/checkAuth.js";
import { refreshLowStockAlert } from "../../utils/alerts.js";
import {
	addStock,
	getBinFreeSpace,
	getLocationUsedQuantities,
} from "../../utils/inventory.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import { generateDocNumber } from "../../utils/sequence.js";
import { isDateOnlyInPast } from "../../utils/validation.js";
import {
	assertWarehouseAccess,
	getWarehouseScopeIds,
} from "../../utils/warehouseScope.js";
import type {
	CreateGrnInput,
	ListGrnsQuery,
	PutawayEntryInput,
	PutawayInput,
	ReviewGrnInput,
} from "./grn.validation.js";

const grnInclude = {
	purchaseOrder: {
		select: {
			id: true,
			poNumber: true,
			status: true,
			supplierId: true,
			warehouseId: true,
			supplier: { select: { id: true, companyName: true } },
		},
	},
	warehouse: { select: { id: true, name: true, code: true } },
	createdBy: { select: { id: true, name: true, email: true } },
	reviewedBy: { select: { id: true, name: true, email: true } },
	items: {
		include: {
			product: {
				select: {
					id: true,
					name: true,
					sku: true,
					barcode: true,
					trackBatches: true,
					unit: { select: { id: true, name: true, abbreviation: true } },
				},
			},
			batch: {
				select: {
					id: true,
					batchNumber: true,
					expiryDate: true,
					manufactureDate: true,
				},
			},
			location: { select: { id: true, code: true, type: true } },
			putawayBy: { select: { id: true, name: true, email: true } },
			purchaseOrderItem: {
				select: {
					id: true,
					productId: true,
					quantity: true,
					acceptedQuantity: true,
				},
			},
		},
	},
} satisfies Prisma.GRNInclude;

const normalizePutawayEntries = (
	payload: PutawayInput,
): PutawayEntryInput[] => {
	if (Array.isArray(payload)) return payload;
	if ("entries" in payload) return payload.entries;
	return payload.items;
};

const assertGrnScope = async (
	grn: { warehouseId: string },
	user: RequestUser,
) => {
	if (
		user.role === UserRole.WAREHOUSE_MANAGER ||
		user.role === UserRole.WAREHOUSE_STAFF
	) {
		await assertWarehouseAccess(user, grn.warehouseId);
	}
};

const attachPutawaySummary = <
	T extends {
		items: Array<{
			acceptedQuantity: number;
			locationId: string | null;
			putawayAt: Date | null;
		}>;
	},
>(
	grn: T,
) => {
	const totalAcceptedQuantity = grn.items.reduce(
		(sum, item) => sum + item.acceptedQuantity,
		0,
	);
	const pendingPutawayQuantity = grn.items.reduce((sum, item) => {
		if (item.acceptedQuantity > 0 && !item.putawayAt && !item.locationId) {
			return sum + item.acceptedQuantity;
		}
		return sum;
	}, 0);

	const putawayStatus: "NOT_REQUIRED" | "PENDING" | "COMPLETED" =
		totalAcceptedQuantity === 0
			? "NOT_REQUIRED"
			: pendingPutawayQuantity > 0
				? "PENDING"
				: "COMPLETED";

	return {
		...grn,
		putawayStatus,
		putawayCompleted: putawayStatus !== "PENDING",
		pendingPutawayQuantity,
	};
};

const getGrnById = async (id: string, user: RequestUser) => {
	const grn = await prisma.gRN.findUnique({
		where: { id },
		include: grnInclude,
	});

	if (!grn) {
		throw new AppError(httpStatus.NOT_FOUND, "GRN not found");
	}

	await assertGrnScope(grn, user);
	return attachPutawaySummary(grn);
};

const listGrns = async (query: ListGrnsQuery, user: RequestUser) => {
	const { page, limit, skip } = getPagination(query);
	const where: Prisma.GRNWhereInput = {};

	if (
		user.role === UserRole.WAREHOUSE_MANAGER ||
		user.role === UserRole.WAREHOUSE_STAFF
	) {
		const scopeIds = await getWarehouseScopeIds(user);
		if (!scopeIds || scopeIds.length === 0) {
			return { data: [], meta: buildMeta(page, limit, 0) };
		}
		where.warehouseId = { in: scopeIds };
	}

	if (query.purchaseOrderId) where.purchaseOrderId = query.purchaseOrderId;
	if (query.warehouseId) {
		await assertWarehouseAccess(user, query.warehouseId);
		where.warehouseId = query.warehouseId;
	}

	if (query.from || query.to) {
		where.createdAt = {
			...(query.from ? { gte: query.from } : {}),
			...(query.to ? { lte: query.to } : {}),
		};
	}

	if (query.searchTerm) {
		where.OR = [
			{ grnNumber: { contains: query.searchTerm, mode: "insensitive" } },
			{
				purchaseOrder: {
					poNumber: {
						contains: query.searchTerm,
						mode: "insensitive",
					},
				},
			},
			{
				warehouse: {
					name: { contains: query.searchTerm, mode: "insensitive" },
				},
			},
		];
	}

	const orderBy = {
		[query.sortBy ?? "createdAt"]: query.sortOrder ?? "desc",
	} as Prisma.GRNOrderByWithRelationInput;

	const [total, data] = await Promise.all([
		prisma.gRN.count({ where }),
		prisma.gRN.findMany({
			where,
			skip,
			take: limit,
			orderBy,
			include: grnInclude,
		}),
	]);

	return {
		data: data.map((row) => attachPutawaySummary(row)),
		meta: buildMeta(page, limit, total),
	};
};

const createGrn = async (payload: CreateGrnInput, user: RequestUser) => {
	const poPreview = await prisma.purchaseOrder.findUnique({
		where: { id: payload.purchaseOrderId },
		select: { warehouseId: true },
	});

	if (!poPreview) {
		throw new AppError(httpStatus.NOT_FOUND, "Purchase order not found");
	}

	await assertWarehouseAccess(user, poPreview.warehouseId);

	const products = await prisma.product.findMany({
		where: { id: { in: payload.items.map((item) => item.productId) } },
		select: {
			id: true,
			name: true,
			trackBatches: true,
		},
	});
	const productMap = new Map(products.map((product) => [product.id, product]));

	const result = await prisma.$transaction(async (tx) => {
		const locked = await tx.$queryRaw<Array<{ id: string }>>`
			SELECT id FROM "PurchaseOrder" WHERE id = ${payload.purchaseOrderId} FOR UPDATE
		`;
		if (locked.length === 0) {
			throw new AppError(httpStatus.NOT_FOUND, "Purchase order not found");
		}

		const po = await tx.purchaseOrder.findUnique({
			where: { id: payload.purchaseOrderId },
			include: { items: true },
		});
		if (!po) {
			throw new AppError(httpStatus.NOT_FOUND, "Purchase order not found");
		}

		if (
			po.status !== PurchaseOrderStatus.SENT &&
			po.status !== PurchaseOrderStatus.PARTIALLY_RECEIVED
		) {
			throw new AppError(
				httpStatus.CONFLICT,
				"GRN requires a SENT or PARTIALLY_RECEIVED purchase order",
			);
		}

		const poItemByProduct = new Map(
			po.items.map((item) => [item.productId, item]),
		);

		let requiresReview = false;
		const preparedItems: Array<{
			purchaseOrderItemId: string;
			productId: string;
			acceptedQuantity: number;
			damagedQuantity: number;
			shortQuantity: number;
			batchId: string | null;
			batchNumber: string | null;
			expiryDate: Date | null;
			locationId: string | null;
		}> = [];

		const acceptedByPoItem = new Map<string, number>();

		for (const item of payload.items) {
			const product = productMap.get(item.productId);
			if (!product) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					"One or more products do not exist",
				);
			}

			const poItem = poItemByProduct.get(item.productId);
			if (!poItem) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					`Product "${product.name}" is not part of this purchase order`,
				);
			}

			let accepted = item.acceptedQuantity ?? 0;
			let damaged = item.damagedQuantity ?? 0;
			const short = item.shortQuantity ?? 0;

			if (accepted + damaged + short <= 0) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					`Each GRN item must record a quantity for "${product.name}"`,
				);
			}

			const remaining =
				poItem.quantity -
				poItem.acceptedQuantity -
				(acceptedByPoItem.get(poItem.id) ?? 0);

			if (accepted + damaged + short > remaining) {
				throw new AppError(
					httpStatus.CONFLICT,
					`Received quantity for "${product.name}" cannot exceed the remaining ordered quantity (${remaining})`,
				);
			}

			let batchId: string | null = null;
			let batchNumber: string | null = null;
			let expiryDate: Date | null = item.expiryDate ?? null;

			if (product.trackBatches) {
				if (!item.batchNumber || !item.expiryDate) {
					throw new AppError(
						httpStatus.BAD_REQUEST,
						`Batch number and expiry date are required for "${product.name}"`,
					);
				}

				batchNumber = item.batchNumber;
				expiryDate = item.expiryDate;

				if (isDateOnlyInPast(expiryDate)) {
					// Expired goods arriving at receiving are recorded as damaged.
					damaged += accepted;
					accepted = 0;
				}

				const existingBatch = await tx.batch.findUnique({
					where: {
						productId_batchNumber: {
							productId: product.id,
							batchNumber: item.batchNumber,
						},
					},
				});

				if (existingBatch) {
					const existingExpiry = existingBatch.expiryDate;
					if (
						existingExpiry &&
						existingExpiry.toISOString().slice(0, 10) !==
							expiryDate.toISOString().slice(0, 10)
					) {
						throw new AppError(
							httpStatus.CONFLICT,
							`Batch "${item.batchNumber}" for "${product.name}" already exists with a different expiry date`,
						);
					}

					const updatedBatch = await tx.batch.update({
						where: { id: existingBatch.id },
						data: {
							expiryDate: existingExpiry ?? expiryDate,
							manufactureDate:
								existingBatch.manufactureDate ?? item.manufactureDate ?? null,
						},
					});
					batchId = updatedBatch.id;
				} else {
					const createdBatch = await tx.batch.create({
						data: {
							productId: product.id,
							batchNumber: item.batchNumber,
							manufactureDate: item.manufactureDate ?? null,
							expiryDate,
						},
					});
					batchId = createdBatch.id;
				}
			} else if (item.batchNumber || item.expiryDate || item.manufactureDate) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					`Batch details are not allowed for non-batch product "${product.name}"`,
				);
			}

			if (damaged > 0 || short > 0) requiresReview = true;

			if (item.locationId && accepted <= 0) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					`Bin location can only be assigned when accepted quantity is greater than zero for "${product.name}"`,
				);
			}

			acceptedByPoItem.set(
				poItem.id,
				(acceptedByPoItem.get(poItem.id) ?? 0) + accepted,
			);

			preparedItems.push({
				purchaseOrderItemId: poItem.id,
				productId: product.id,
				acceptedQuantity: accepted,
				damagedQuantity: damaged,
				shortQuantity: short,
				batchId,
				batchNumber,
				expiryDate,
				locationId: item.locationId ?? null,
			});
		}

		const hasInlinePutaway = preparedItems.some((item) =>
			Boolean(item.locationId),
		);
		if (requiresReview && hasInlinePutaway) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"GRNs with damaged or short items require Warehouse Manager review before bin putaway",
			);
		}

		const putawayTimestamp = hasInlinePutaway ? new Date() : null;

		const createdGrn = await tx.gRN.create({
			data: {
				grnNumber: generateDocNumber("GRN"),
				purchaseOrderId: po.id,
				warehouseId: po.warehouseId,
				status: requiresReview ? GRNStatus.SUBMITTED : GRNStatus.REVIEWED,
				requiresReview,
				photos: payload.photos ?? [],
				createdById: user.userId,
				items: {
					create: preparedItems.map((item) => ({
						purchaseOrderItemId: item.purchaseOrderItemId,
						productId: item.productId,
						acceptedQuantity: item.acceptedQuantity,
						damagedQuantity: item.damagedQuantity,
						shortQuantity: item.shortQuantity,
						batchId: item.batchId,
						batchNumber: item.batchNumber,
						expiryDate: item.expiryDate,
						locationId: item.locationId,
						putawayById: item.locationId ? user.userId : null,
						putawayAt: item.locationId ? putawayTimestamp : null,
					})),
				},
			},
		});

		for (const item of preparedItems) {
			if (!item.locationId || item.acceptedQuantity <= 0) continue;

			await addStock(tx, {
				warehouseId: po.warehouseId,
				locationId: item.locationId,
				productId: item.productId,
				batchId: item.batchId,
				quantity: item.acceptedQuantity,
				createdById: user.userId,
				movementType: "RECEIPT",
				referenceType: "GRN",
				referenceId: createdGrn.id,
				referenceNumber: createdGrn.grnNumber,
			});
		}

		for (const [poItemId, accepted] of acceptedByPoItem.entries()) {
			if (accepted <= 0) continue;
			await tx.purchaseOrderItem.update({
				where: { id: poItemId },
				data: { acceptedQuantity: { increment: accepted } },
			});
		}

		const allReceived = po.items.every(
			(item) =>
				item.acceptedQuantity + (acceptedByPoItem.get(item.id) ?? 0) >=
				item.quantity,
		);

		await tx.purchaseOrder.update({
			where: { id: po.id },
			data: {
				status: allReceived
					? PurchaseOrderStatus.RECEIVED
					: PurchaseOrderStatus.PARTIALLY_RECEIVED,
				version: po.version + 1,
			},
		});

		return {
			createdGrn,
			putawaySummaryItems: preparedItems.map((item) => ({
				acceptedQuantity: item.acceptedQuantity,
				locationId: item.locationId,
				putawayAt: item.locationId ? putawayTimestamp : null,
			})),
			putawayProductIds: preparedItems
				.filter((item) => Boolean(item.locationId) && item.acceptedQuantity > 0)
				.map((item) => item.productId),
		};
	}, stockTransactionOptions);

	// Keep relation-heavy reads outside the interactive transaction so the
	// transaction only contains the write-critical stock and status updates.
	const refreshedGrn = await prisma.gRN
		.findUnique({
			where: { id: result.createdGrn.id },
			include: grnInclude,
		})
		.catch((error) => {
			console.error("Failed to load committed GRN:", error);
			return null;
		});

	const grn =
		refreshedGrn ??
		({
			...result.createdGrn,
			items: result.putawaySummaryItems,
		} as typeof result.createdGrn & {
			items: typeof result.putawaySummaryItems;
		});

	// The GRN is already committed at this point. Post-commit side effects must
	// never turn a successful receipt into a 5xx response.
	if (result.putawayProductIds.length > 0) {
		try {
			for (const productId of result.putawayProductIds) {
				await refreshLowStockAlert(grn.warehouseId, productId);
			}
			emitToWarehouse(grn.warehouseId, "stock:updated", {
				warehouseId: grn.warehouseId,
			});
		} catch (error) {
			console.error("GRN post-receipt stock side effects failed:", error);
		}
	}

	if (result.createdGrn.requiresReview) {
		try {
			const managers = await prisma.user.findMany({
				where: {
					role: UserRole.WAREHOUSE_MANAGER,
					status: UserStatus.ACTIVE,
					warehouses: { some: { warehouseId: grn.warehouseId } },
				},
				select: { id: true },
			});

			if (managers.length > 0) {
				const { notifyUsers } = await import("../../utils/notifications.js");
				const poNumber = refreshedGrn?.purchaseOrder.poNumber;
				await notifyUsers({
					userIds: managers.map((manager) => manager.id),
					type: "PURCHASE",
					title: `GRN ${grn.grnNumber} requires review`,
					message: `GRN ${grn.grnNumber} for ${poNumber ?? "the purchase order"} recorded damaged or short items and requires Warehouse Manager review.`,
					data: {
						grnId: grn.id,
						purchaseOrderId: grn.purchaseOrderId,
					},
				}).catch(() => undefined);
			}
		} catch (error) {
			console.error("GRN review notification failed:", error);
		}
	}

	return attachPutawaySummary(grn);
};

const reviewGrn = async (
	id: string,
	payload: ReviewGrnInput,
	user: RequestUser,
) => {
	const existing = await prisma.gRN.findUnique({ where: { id } });
	if (!existing) {
		throw new AppError(httpStatus.NOT_FOUND, "GRN not found");
	}

	await assertWarehouseAccess(user, existing.warehouseId);

	if (existing.status === GRNStatus.REVIEWED) {
		throw new AppError(httpStatus.CONFLICT, "GRN has already been reviewed");
	}

	if (!existing.requiresReview) {
		throw new AppError(httpStatus.CONFLICT, "GRN does not require review");
	}

	const updated = await prisma.gRN.update({
		where: { id },
		data: {
			status: GRNStatus.REVIEWED,
			reviewNote: payload.reviewNote,
			reviewedById: user.userId,
			reviewedAt: new Date(),
			...(payload.photos ? { photos: { push: payload.photos } } : {}),
		},
		include: grnInclude,
	});

	return attachPutawaySummary(updated);
};

const getPutawaySuggestions = async (id: string, user: RequestUser) => {
	const grn = await prisma.gRN.findUnique({
		where: { id },
		include: {
			warehouse: { select: { id: true, name: true, code: true } },
			items: {
				include: {
					product: { select: { id: true, name: true, sku: true } },
					batch: {
						select: { id: true, batchNumber: true, expiryDate: true },
					},
				},
			},
		},
	});
	if (!grn) {
		throw new AppError(httpStatus.NOT_FOUND, "GRN not found");
	}

	await assertGrnScope(grn, user);

	const pendingItems = grn.items.filter(
		(item) => item.acceptedQuantity > 0 && !item.putawayAt && !item.locationId,
	);

	const bins = await prisma.location.findMany({
		where: {
			warehouseId: grn.warehouseId,
			type: LocationType.BIN,
			isActive: true,
		},
		orderBy: { code: "asc" },
		select: { id: true, code: true, type: true, capacity: true },
	});

	const binIds = bins.map((bin) => bin.id);
	const productIds = Array.from(
		new Set(pendingItems.map((item) => item.productId)),
	);
	const [usageMap, storedRows] =
		binIds.length > 0 && productIds.length > 0
			? await Promise.all([
					getLocationUsedQuantities(prisma, binIds),
					prisma.inventory.findMany({
						where: {
							locationId: { in: binIds },
							productId: { in: productIds },
							OR: [
								{ quantityOnHand: { gt: 0 } },
								{ quantityDamaged: { gt: 0 } },
							],
						},
						select: { locationId: true, productId: true, batchId: true },
					}),
				])
			: [new Map<string, number>(), []];

	const storedByLocation = new Map<
		string,
		Array<{ productId: string; batchId: string | null }>
	>();
	for (const row of storedRows) {
		const existing = storedByLocation.get(row.locationId) ?? [];
		existing.push({ productId: row.productId, batchId: row.batchId });
		storedByLocation.set(row.locationId, existing);
	}

	const items = pendingItems.map((item) => {
		const candidates = bins
			.map((bin) => {
				const usedQuantity = usageMap.get(bin.id) ?? 0;
				const freeSpace = getBinFreeSpace(bin.capacity, usedQuantity);
				const stored = storedByLocation.get(bin.id) ?? [];
				const holdsProduct = stored.some(
					(row) => row.productId === item.productId,
				);
				const holdsSameBatch =
					Boolean(item.batchId) &&
					stored.some(
						(row) =>
							row.productId === item.productId && row.batchId === item.batchId,
					);

				let priority: number;
				let reason:
					| "SAME_PRODUCT_BATCH"
					| "SAME_PRODUCT"
					| "EMPTY_BIN"
					| "ANY_BIN";
				if (holdsSameBatch) {
					priority = 1;
					reason = "SAME_PRODUCT_BATCH";
				} else if (holdsProduct) {
					priority = 2;
					reason = "SAME_PRODUCT";
				} else if (usedQuantity === 0) {
					priority = 3;
					reason = "EMPTY_BIN";
				} else {
					priority = 4;
					reason = "ANY_BIN";
				}

				return {
					locationId: bin.id,
					code: bin.code,
					type: bin.type,
					capacity: bin.capacity,
					usedQuantity,
					freeSpace,
					priority,
					reason,
					effectiveFree:
						freeSpace === null ? Number.POSITIVE_INFINITY : freeSpace,
				};
			})
			.filter((candidate) => candidate.effectiveFree > 0)
			.sort(
				(left, right) =>
					left.priority - right.priority || left.code.localeCompare(right.code),
			);

		const mapSuggestion = (
			candidate: (typeof candidates)[number],
			suggestedQuantity: number,
		) => ({
			locationId: candidate.locationId,
			code: candidate.code,
			type: candidate.type,
			priority: candidate.priority,
			reason: candidate.reason,
			capacity: candidate.capacity,
			usedQuantity: candidate.usedQuantity,
			freeSpace: candidate.freeSpace,
			suggestedQuantity,
		});

		const singleBin = candidates.find(
			(candidate) => candidate.effectiveFree >= item.acceptedQuantity,
		);

		if (singleBin) {
			return {
				grnItemId: item.id,
				productId: item.productId,
				productName: item.product.name,
				productSku: item.product.sku,
				batchId: item.batchId,
				batchNumber: item.batchNumber ?? item.batch?.batchNumber ?? null,
				expiryDate: item.expiryDate,
				acceptedQuantity: item.acceptedQuantity,
				canFulfill: true,
				requiresSplit: false,
				unallocatedQuantity: 0,
				suggestions: [mapSuggestion(singleBin, item.acceptedQuantity)],
			};
		}

		let remaining = item.acceptedQuantity;
		const suggestions: ReturnType<typeof mapSuggestion>[] = [];
		for (const candidate of candidates) {
			if (remaining <= 0) break;
			const quantity = Math.min(candidate.effectiveFree, remaining);
			if (quantity <= 0) continue;
			suggestions.push(mapSuggestion(candidate, quantity));
			remaining -= quantity;
		}

		return {
			grnItemId: item.id,
			productId: item.productId,
			productName: item.product.name,
			productSku: item.product.sku,
			batchId: item.batchId,
			batchNumber: item.batchNumber ?? item.batch?.batchNumber ?? null,
			expiryDate: item.expiryDate,
			acceptedQuantity: item.acceptedQuantity,
			canFulfill: remaining === 0,
			requiresSplit: suggestions.length > 1,
			unallocatedQuantity: remaining,
			suggestions,
		};
	});

	return {
		grnId: grn.id,
		grnNumber: grn.grnNumber,
		warehouseId: grn.warehouseId,
		warehouse: grn.warehouse,
		status: grn.status,
		requiresReview: grn.requiresReview,
		items,
	};
};

const putawayGrn = async (
	id: string,
	payload: PutawayInput,
	user: RequestUser,
) => {
	const entries = normalizePutawayEntries(payload);

	const preview = await prisma.gRN.findUnique({
		where: { id },
		select: { warehouseId: true },
	});
	if (!preview) {
		throw new AppError(httpStatus.NOT_FOUND, "GRN not found");
	}
	await assertWarehouseAccess(user, preview.warehouseId);

	const affectedProducts = new Set<string>();
	let warehouseId = preview.warehouseId;

	await prisma.$transaction(async (tx) => {
		const locked = await tx.$queryRaw<Array<{ id: string }>>`
			SELECT id FROM "GRN" WHERE id = ${id} FOR UPDATE
		`;
		if (locked.length === 0) {
			throw new AppError(httpStatus.NOT_FOUND, "GRN not found");
		}

		const grn = await tx.gRN.findUnique({
			where: { id },
			include: { items: true },
		});
		if (!grn) {
			throw new AppError(httpStatus.NOT_FOUND, "GRN not found");
		}

		warehouseId = grn.warehouseId;

		if (grn.requiresReview && grn.status !== GRNStatus.REVIEWED) {
			throw new AppError(
				httpStatus.CONFLICT,
				"GRN must be reviewed by a Warehouse Manager before putaway",
			);
		}

		const grouped = new Map<string, PutawayEntryInput[]>();
		for (const entry of entries) {
			const list = grouped.get(entry.grnItemId) ?? [];
			list.push(entry);
			grouped.set(entry.grnItemId, list);
		}

		const now = new Date();

		for (const [grnItemId, allocations] of grouped.entries()) {
			const item = grn.items.find((row) => row.id === grnItemId);
			if (!item) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					"GRN item not found in this GRN",
				);
			}

			if (item.putawayAt || item.locationId) {
				throw new AppError(
					httpStatus.CONFLICT,
					"One or more GRN items have already been put away",
				);
			}

			const existingMovements = await tx.stockMovement.count({
				where: {
					referenceType: "GRN",
					referenceId: grn.id,
					productId: item.productId,
				},
			});
			if (existingMovements > 0) {
				throw new AppError(
					httpStatus.CONFLICT,
					"Stock has already been posted for one or more GRN items",
				);
			}

			if (item.acceptedQuantity <= 0) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					"GRN item has no accepted quantity to put away",
				);
			}

			const allocationTotal = allocations.reduce(
				(sum, entry) => sum + entry.quantity,
				0,
			);

			if (allocationTotal !== item.acceptedQuantity) {
				throw new AppError(
					httpStatus.BAD_REQUEST,
					`Putaway quantity (${allocationTotal}) must equal the accepted quantity (${item.acceptedQuantity})`,
				);
			}

			for (let index = 0; index < allocations.length; index += 1) {
				const allocation = allocations[index];
				if (!allocation) continue;

				if (index === 0) {
					await tx.gRNItem.update({
						where: { id: item.id },
						data: {
							acceptedQuantity: allocation.quantity,
							locationId: allocation.locationId,
							putawayById: user.userId,
							putawayAt: now,
						},
					});
				} else {
					await tx.gRNItem.create({
						data: {
							grnId: grn.id,
							purchaseOrderItemId: item.purchaseOrderItemId,
							productId: item.productId,
							acceptedQuantity: allocation.quantity,
							damagedQuantity: 0,
							shortQuantity: 0,
							batchId: item.batchId,
							batchNumber: item.batchNumber,
							expiryDate: item.expiryDate,
							locationId: allocation.locationId,
							putawayById: user.userId,
							putawayAt: now,
						},
					});
				}

				await addStock(tx, {
					warehouseId: grn.warehouseId,
					locationId: allocation.locationId,
					productId: item.productId,
					batchId: item.batchId,
					quantity: allocation.quantity,
					createdById: user.userId,
					movementType: "RECEIPT",
					referenceType: "GRN",
					referenceId: grn.id,
					referenceNumber: grn.grnNumber,
				});

				affectedProducts.add(item.productId);
			}
		}
	}, stockTransactionOptions);

	const refreshed = await prisma.gRN
		.findUnique({
			where: { id },
			include: grnInclude,
		})
		.catch((error) => {
			console.error("Failed to load put-away GRN:", error);
			return null;
		});

	try {
		for (const productId of affectedProducts) {
			await refreshLowStockAlert(warehouseId, productId);
		}

		emitToWarehouse(warehouseId, "stock:updated", { warehouseId });
	} catch (error) {
		console.error("GRN post-putaway stock side effects failed:", error);
	}

	return refreshed ? attachPutawaySummary(refreshed) : refreshed;
};

export const grnService = {
	listGrns,
	getGrnById,
	createGrn,
	reviewGrn,
	getPutawaySuggestions,
	putawayGrn,
};
