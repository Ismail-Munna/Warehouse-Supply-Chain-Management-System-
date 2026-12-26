import httpStatus from "http-status";
import type { Prisma } from "../../../generated/prisma/client.js";
import { LocationType, UserRole } from "../../../generated/prisma/enums.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import type { RequestUser } from "../../middleware/checkAuth.js";
import {
	getBinFreeSpace,
	getLocationUsedQuantities,
} from "../../utils/inventory.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import type {
	CreateLocationInput,
	ListLocationsQuery,
	UpdateLocationInput,
} from "./location.validation.js";

const REQUIRED_PARENT_TYPE: Record<LocationType, LocationType | null> = {
	[LocationType.ZONE]: null,
	[LocationType.RACK]: LocationType.ZONE,
	[LocationType.SHELF]: LocationType.RACK,
	[LocationType.BIN]: LocationType.SHELF,
};

const listLocations = async (
	warehouseId: string,
	query: ListLocationsQuery,
	user: RequestUser,
) => {
	const warehouse = await prisma.warehouse.findUnique({
		where: { id: warehouseId },
		select: { id: true },
	});

	if (!warehouse) {
		throw new AppError(httpStatus.NOT_FOUND, "Warehouse not found");
	}

	if (
		user.role === UserRole.WAREHOUSE_MANAGER ||
		user.role === UserRole.WAREHOUSE_STAFF
	) {
		const assignment = await prisma.userWarehouse.findUnique({
			where: {
				userId_warehouseId: {
					userId: user.userId,
					warehouseId,
				},
			},
		});

		if (!assignment) {
			throw new AppError(
				httpStatus.FORBIDDEN,
				"You do not have access to this warehouse",
			);
		}
	}

	const { page, limit, skip } = getPagination(query);
	const where: Prisma.LocationWhereInput = { warehouseId };

	if (query.type) where.type = query.type;
	if (query.parentId) where.parentId = query.parentId;
	if (query.isActive !== undefined) where.isActive = query.isActive;
	if (query.searchTerm) {
		where.code = { contains: query.searchTerm, mode: "insensitive" };
	}

	const orderBy = {
		[query.sortBy ?? "createdAt"]: query.sortOrder ?? "asc",
	} as Prisma.LocationOrderByWithRelationInput;

	const [total, locations] = await Promise.all([
		prisma.location.count({ where }),
		prisma.location.findMany({
			where,
			skip,
			take: limit,
			orderBy,
			include: {
				parent: { select: { id: true, code: true, type: true } },
				_count: { select: { children: true, inventories: true } },
			},
		}),
	]);

	const binIds = locations
		.filter((location) => location.type === LocationType.BIN)
		.map((location) => location.id);
	const usageMap = await getLocationUsedQuantities(prisma, binIds);

	const data = locations.map((location) => {
		const isBin = location.type === LocationType.BIN;
		const usedQuantity = isBin ? (usageMap.get(location.id) ?? 0) : 0;
		return {
			...location,
			usedQuantity,
			freeSpace: isBin
				? getBinFreeSpace(location.capacity, usedQuantity)
				: null,
		};
	});

	return { data, meta: buildMeta(page, limit, total) };
};

const createLocation = async (
	warehouseId: string,
	payload: CreateLocationInput,
) => {
	const warehouse = await prisma.warehouse.findUnique({
		where: { id: warehouseId },
		select: { id: true },
	});

	if (!warehouse) {
		throw new AppError(httpStatus.NOT_FOUND, "Warehouse not found");
	}

	const expectedParentType = REQUIRED_PARENT_TYPE[payload.type];

	if (expectedParentType === null) {
		if (payload.parentId) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"A ZONE cannot have a parent location",
			);
		}
	} else {
		if (!payload.parentId) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				`A ${payload.type} must have a parent ${expectedParentType}`,
			);
		}

		const parent = await prisma.location.findUnique({
			where: { id: payload.parentId },
			select: { id: true, warehouseId: true, type: true },
		});

		if (!parent || parent.warehouseId !== warehouseId) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"Parent location not found in this warehouse",
			);
		}

		if (parent.type !== expectedParentType) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				`A ${payload.type} must have a ${expectedParentType} parent`,
			);
		}
	}

	if (payload.type === LocationType.BIN) {
		if (!payload.capacity) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"Capacity is required for a BIN location",
			);
		}
	} else if (payload.capacity !== undefined) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Capacity can only be set for a BIN location",
		);
	}

	const existing = await prisma.location.findUnique({
		where: {
			warehouseId_code: {
				warehouseId,
				code: payload.code,
			},
		},
	});

	if (existing) {
		throw new AppError(
			httpStatus.CONFLICT,
			`Location with code "${payload.code}" already exists in this warehouse`,
		);
	}

	return prisma.location.create({
		data: {
			warehouseId,
			type: payload.type,
			code: payload.code,
			parentId: payload.parentId ?? null,
			capacity:
				payload.type === LocationType.BIN ? (payload.capacity ?? null) : null,
			isActive: payload.isActive ?? true,
		},
	});
};

const updateLocation = async (id: string, payload: UpdateLocationInput) => {
	const existing = await prisma.location.findUnique({ where: { id } });

	if (!existing) {
		throw new AppError(httpStatus.NOT_FOUND, "Location not found");
	}

	if (payload.capacity !== undefined && existing.type !== LocationType.BIN) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Capacity can only be set for a BIN location",
		);
	}

	if (payload.code && payload.code !== existing.code) {
		const duplicate = await prisma.location.findUnique({
			where: {
				warehouseId_code: {
					warehouseId: existing.warehouseId,
					code: payload.code,
				},
			},
		});

		if (duplicate) {
			throw new AppError(
				httpStatus.CONFLICT,
				`Location with code "${payload.code}" already exists in this warehouse`,
			);
		}
	}

	return prisma.location.update({
		where: { id },
		data: payload,
	});
};

const deleteLocation = async (id: string) => {
	const existing = await prisma.location.findUnique({
		where: { id },
		include: {
			_count: {
				select: {
					children: true,
					inventories: true,
					stockMovements: true,
					grnItems: true,
				},
			},
		},
	});

	if (!existing) {
		throw new AppError(httpStatus.NOT_FOUND, "Location not found");
	}

	const { children, inventories, stockMovements, grnItems } = existing._count;

	if (children || inventories || stockMovements || grnItems) {
		throw new AppError(
			httpStatus.CONFLICT,
			"Location is not empty and cannot be removed",
		);
	}

	await prisma.location.delete({ where: { id } });

	return { id };
};

export const locationService = {
	listLocations,
	createLocation,
	updateLocation,
	deleteLocation,
};
