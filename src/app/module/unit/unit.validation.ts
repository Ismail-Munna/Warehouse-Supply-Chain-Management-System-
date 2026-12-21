import * as z from "zod";

const booleanQuery = z
	.enum(["true", "false"])
	.transform((value) => value === "true");

const unitIdParam = z.object({
	id: z.string().uuid("Invalid unit id"),
});

const listUnitsSchema = z.object({
	query: z.object({
		page: z.coerce.number().int().positive().optional(),
		limit: z.coerce.number().int().positive().max(100).optional(),
		searchTerm: z.string().trim().min(1).optional(),
		sortBy: z.enum(["name", "abbreviation", "createdAt"]).optional(),
		sortOrder: z.enum(["asc", "desc"]).optional(),
		isActive: booleanQuery.optional(),
	}),
});

const createUnitSchema = z.object({
	body: z.object({
		name: z.string().trim().min(1, "Unit name is required").max(100),
		abbreviation: z
			.string()
			.trim()
			.min(1, "Unit abbreviation is required")
			.max(20),
		description: z.string().trim().max(2000).nullable().optional(),
		isActive: z.boolean().optional(),
	}),
});

const updateUnitSchema = z.object({
	params: unitIdParam,
	body: z.object({
		name: z
			.string()
			.trim()
			.min(1, "Unit name cannot be empty")
			.max(100)
			.optional(),
		abbreviation: z
			.string()
			.trim()
			.min(1, "Unit abbreviation cannot be empty")
			.max(20)
			.optional(),
		description: z.string().trim().max(2000).nullable().optional(),
		isActive: z.boolean().optional(),
	}),
});

export const unitValidation = {
	listUnitsSchema,
	createUnitSchema,
	updateUnitSchema,
};

export type ListUnitsQuery = z.infer<typeof listUnitsSchema>["query"];
export type CreateUnitInput = z.infer<typeof createUnitSchema>["body"];
export type UpdateUnitInput = z.infer<typeof updateUnitSchema>["body"];
