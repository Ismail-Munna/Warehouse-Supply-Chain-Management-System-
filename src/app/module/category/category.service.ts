import httpStatus from "http-status";
import type { Prisma } from "../../../generated/prisma/client.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import type {
	CreateCategoryInput,
	ListCategoriesQuery,
	UpdateCategoryInput,
} from "./category.validation.js";

const listCategories = async (query: ListCategoriesQuery) => {
	const { page, limit, skip } = getPagination(query);
	const where: Prisma.CategoryWhereInput = {};

	if (query.searchTerm) {
		where.OR = [
			{ name: { contains: query.searchTerm, mode: "insensitive" } },
			{ description: { contains: query.searchTerm, mode: "insensitive" } },
		];
	}

	if (query.isActive !== undefined) {
		where.isActive = query.isActive;
	}

	const orderBy = {
		[query.sortBy ?? "createdAt"]: query.sortOrder ?? "desc",
	} as Prisma.CategoryOrderByWithRelationInput;

	const [total, data] = await Promise.all([
		prisma.category.count({ where }),
		prisma.category.findMany({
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

const createCategory = async (payload: CreateCategoryInput) => {
	const existing = await prisma.category.findUnique({
		where: { name: payload.name },
	});

	if (existing) {
		throw new AppError(
			httpStatus.CONFLICT,
			`Category "${payload.name}" already exists`,
		);
	}

	return prisma.category.create({
		data: {
			name: payload.name,
			description: payload.description,
			isActive: payload.isActive ?? true,
		},
	});
};

const updateCategory = async (id: string, payload: UpdateCategoryInput) => {
	const existing = await prisma.category.findUnique({ where: { id } });

	if (!existing) {
		throw new AppError(httpStatus.NOT_FOUND, "Category not found");
	}

	if (payload.name && payload.name !== existing.name) {
		const duplicate = await prisma.category.findUnique({
			where: { name: payload.name },
		});

		if (duplicate) {
			throw new AppError(
				httpStatus.CONFLICT,
				`Category "${payload.name}" already exists`,
			);
		}
	}

	return prisma.category.update({
		where: { id },
		data: payload,
	});
};

export const categoryService = {
	listCategories,
	createCategory,
	updateCategory,
};
