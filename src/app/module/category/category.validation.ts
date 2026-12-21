import * as z from "zod";

const booleanQuery = z
	.enum(["true", "false"])
	.transform((value) => value === "true");

const categoryIdParam = z.object({
	id: z.string().uuid("Invalid category id"),
});

const listCategoriesSchema = z.object({
	query: z.object({
		page: z.coerce.number().int().positive().optional(),
		limit: z.coerce.number().int().positive().max(100).optional(),
		searchTerm: z.string().trim().min(1).optional(),
		sortBy: z.enum(["name", "createdAt"]).optional(),
		sortOrder: z.enum(["asc", "desc"]).optional(),
		isActive: booleanQuery.optional(),
	}),
});

const createCategorySchema = z.object({
	body: z.object({
		name: z.string().trim().min(1, "Category name is required").max(150),
		description: z.string().trim().max(2000).nullable().optional(),
		isActive: z.boolean().optional(),
	}),
});

const updateCategorySchema = z.object({
	params: categoryIdParam,
	body: z.object({
		name: z
			.string()
			.trim()
			.min(1, "Category name cannot be empty")
			.max(150)
			.optional(),
		description: z.string().trim().max(2000).nullable().optional(),
		isActive: z.boolean().optional(),
	}),
});

export const categoryValidation = {
	listCategoriesSchema,
	createCategorySchema,
	updateCategorySchema,
};

export type ListCategoriesQuery = z.infer<typeof listCategoriesSchema>["query"];
export type CreateCategoryInput = z.infer<typeof createCategorySchema>["body"];
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>["body"];
