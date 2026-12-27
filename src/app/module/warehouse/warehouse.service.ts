import httpStatus from "http-status";
import type { Prisma } from "../../../generated/prisma/client.js";
import { UserRole } from "../../../generated/prisma/enums.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import type { RequestUser } from "../../middleware/checkAuth.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import type {
	CreateWarehouseInput,
	ListWarehousesQuery,
	UpdateWarehouseInput,
} from "./warehouse.validation.js";

const SCOPED_ROLES: UserRole[] = [
	UserRole.WAREHOUSE_MANAGER,
	UserRole.WAREHOUSE_STAFF,
];

const listWarehouses = async (
	query: ListWarehousesQuery,
	user: RequestUser,
) => {
	const { page, limit, skip } = getPagination(query);
	const where: Prisma.WarehouseWhereInput = {};

	if (query.searchTerm) {
		where.OR = [
			{ name: { contains: query.searchTerm, mode: "insensitive" } },
			{ code: { contains: query.searchTerm, mode: "insensitive" } },
			{ city: { contains: query.searchTerm, mode: "insensitive" } },
		];
	}

	if (query.isActive !== undefined) {
		where.isActive = query.isActive;
	}

	if (SCOPED_ROLES.includes(user.role)) {
		const assignments = await prisma.userWarehouse.findMany({
			where: { userId: user.userId },
			select: { warehouseId: true },
		});

		where.id = { in: assignments.map((item) => item.warehouseId) };
	}

	const orderBy = {
		[query.sortBy ?? "createdAt"]: query.sortOrder ?? "desc",
	} as Prisma.WarehouseOrderByWithRelationInput;

	const [total, data] = await Promise.all([
		prisma.warehouse.count({ where }),
		prisma.warehouse.findMany({
			where,
			skip,
			take: limit,
			orderBy,
			include: {
				_count: { select: { locations: true, userAssignments: true } },
			},
		}),
	]);

	return { data, meta: buildMeta(page, limit, total) };
};

const createWarehouse = async (payload: CreateWarehouseInput) => {
	const existing = await prisma.warehouse.findUnique({
		where: { code: payload.code },
	});

	if (existing) {
		throw new AppError(
			httpStatus.CONFLICT,
			`Warehouse with code "${payload.code}" already exists`,
		);
	}

	return prisma.warehouse.create({
		data: {
			name: payload.name,
			code: payload.code,
			address: payload.address,
			city: payload.city,
			phone: payload.phone,
			isActive: payload.isActive ?? true,
		},
	});
};

const updateWarehouse = async (id: string, payload: UpdateWarehouseInput) => {
	const existing = await prisma.warehouse.findUnique({ where: { id } });

	if (!existing) {
		throw new AppError(httpStatus.NOT_FOUND, "Warehouse not found");
	}

	if (payload.code && payload.code !== existing.code) {
		const duplicate = await prisma.warehouse.findUnique({
			where: { code: payload.code },
		});

		if (duplicate) {
			throw new AppError(
				httpStatus.CONFLICT,
				`Warehouse with code "${payload.code}" already exists`,
			);
		}
	}

	return prisma.warehouse.update({
		where: { id },
		data: payload,
	});
};

/**
 * Names of every active warehouse, for choosing a transfer destination or a
 * customer's fulfilment warehouse. Holds no stock data, so it is not scoped.
 */
const listWarehouseOptions = () =>
	prisma.warehouse.findMany({
		where: { isActive: true },
		select: { id: true, name: true, code: true, city: true },
		orderBy: { name: "asc" },
	});

export const warehouseService = {
	listWarehouses,
	listWarehouseOptions,
	createWarehouse,
	updateWarehouse,
};
