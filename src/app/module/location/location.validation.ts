import * as z from "zod";
import { LocationType } from "../../../generated/prisma/enums.js";

const booleanQuery = z
	.enum(["true", "false"])
	.transform((value) => value === "true");

const warehouseParam = z.object({
	warehouseId: z.string().uuid("Invalid warehouse id"),
});

const locationParam = z.object({
	id: z.string().uuid("Invalid location id"),
});

const listLocationsSchema = z.object({
	params: warehouseParam,
	query: z.object({
		page: z.coerce.number().int().positive().optional(),
		limit: z.coerce.number().int().positive().max(100).optional(),
		searchTerm: z.string().trim().min(1).optional(),
		type: z.enum(LocationType).optional(),
		parentId: z.string().uuid("Invalid parent id").optional(),
		isActive: booleanQuery.optional(),
		sortBy: z.enum(["code", "type", "createdAt"]).optional(),
		sortOrder: z.enum(["asc", "desc"]).optional(),
	}),
});

const createLocationSchema = z.object({
	params: warehouseParam,
	body: z.object({
		type: z.enum(LocationType),
		code: z.string().trim().min(1, "Location code is required").max(50),
		parentId: z.string().uuid("Invalid parent id").nullable().optional(),
		capacity: z
			.number()
			.int()
			.positive("Capacity must be greater than 0")
			.optional(),
		isActive: z.boolean().optional(),
	}),
});

const updateLocationSchema = z.object({
	params: locationParam,
	body: z.object({
		code: z
			.string()
			.trim()
			.min(1, "Location code cannot be empty")
			.max(50)
			.optional(),
		capacity: z
			.number()
			.int()
			.positive("Capacity must be greater than 0")
			.optional(),
		isActive: z.boolean().optional(),
	}),
});

const locationIdSchema = z.object({
	params: locationParam,
});

export const locationValidation = {
	listLocationsSchema,
	createLocationSchema,
	updateLocationSchema,
	locationIdSchema,
};

export type ListLocationsQuery = z.infer<typeof listLocationsSchema>["query"];
export type CreateLocationInput = z.infer<typeof createLocationSchema>["body"];
export type UpdateLocationInput = z.infer<typeof updateLocationSchema>["body"];
