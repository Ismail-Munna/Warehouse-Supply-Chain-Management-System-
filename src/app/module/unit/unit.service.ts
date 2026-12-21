import httpStatus from "http-status";
import type { Prisma } from "../../../generated/prisma/client.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import type {
	CreateUnitInput,
	ListUnitsQuery,
	UpdateUnitInput,
} from "./unit.validation.js";

const listUnits = async (query: ListUnitsQuery) => {
	const { page, limit, skip } = getPagination(query);
	const where: Prisma.UnitWhereInput = {};

	if (query.searchTerm) {
		where.OR = [
			{ name: { contains: query.searchTerm, mode: "insensitive" } },
			{ abbreviation: { contains: query.searchTerm, mode: "insensitive" } },
		];
	}

	if (query.isActive !== undefined) {
		where.isActive = query.isActive;
	}

	const orderBy = {
		[query.sortBy ?? "createdAt"]: query.sortOrder ?? "desc",
	} as Prisma.UnitOrderByWithRelationInput;

	const [total, data] = await Promise.all([
		prisma.unit.count({ where }),
		prisma.unit.findMany({
			where,
			skip,
			take: limit,
			orderBy,
			include: {
				_count: { select: { products: true } },
			},
		}),
	]);

	return { data, meta: buildMeta(page, limit, total) };
};

const createUnit = async (payload: CreateUnitInput) => {
	const duplicate = await prisma.unit.findFirst({
		where: {
			OR: [{ name: payload.name }, { abbreviation: payload.abbreviation }],
		},
	});

	if (duplicate) {
		throw new AppError(
			httpStatus.CONFLICT,
			duplicate.name === payload.name
				? `Unit "${payload.name}" already exists`
				: `Unit abbreviation "${payload.abbreviation}" already exists`,
		);
	}

	return prisma.unit.create({
		data: {
			name: payload.name,
			abbreviation: payload.abbreviation,
			description: payload.description,
			isActive: payload.isActive ?? true,
		},
	});
};

const updateUnit = async (id: string, payload: UpdateUnitInput) => {
	const existing = await prisma.unit.findUnique({ where: { id } });

	if (!existing) {
		throw new AppError(httpStatus.NOT_FOUND, "Unit not found");
	}

	if (
		(payload.name && payload.name !== existing.name) ||
		(payload.abbreviation && payload.abbreviation !== existing.abbreviation)
	) {
		const duplicate = await prisma.unit.findFirst({
			where: {
				id: { not: id },
				OR: [
					...(payload.name ? [{ name: payload.name }] : []),
					...(payload.abbreviation
						? [{ abbreviation: payload.abbreviation }]
						: []),
				],
			},
		});

		if (duplicate) {
			throw new AppError(
				httpStatus.CONFLICT,
				duplicate.name === payload.name
					? `Unit "${payload.name}" already exists`
					: `Unit abbreviation "${payload.abbreviation}" already exists`,
			);
		}
	}

	return prisma.unit.update({
		where: { id },
		data: payload,
	});
};

export const unitService = {
	listUnits,
	createUnit,
	updateUnit,
};
