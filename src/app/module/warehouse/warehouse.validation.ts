import * as z from "zod";
import { uuidParam } from "../../utils/validation.js";

const booleanQuery = z
	.enum(["true", "false"])
	.transform((value) => value === "true");

const warehouseIdParamSchema = z.object({
	params: z.object({
		id: z.string().uuid("Invalid warehouse id"),
	}),
});

const listWarehousesSchema = z.object({
	query: z.object({
		page: z.coerce.number().int().positive().optional(),
		limit: z.coerce.number().int().positive().max(100).optional(),
		searchTerm: z.string().trim().min(1).optional(),
		sortBy: z.enum(["name", "code", "city", "createdAt"]).optional(),
		sortOrder: z.enum(["asc", "desc"]).optional(),
		isActive: booleanQuery.optional(),
	}),
});

const createWarehouseSchema = z.object({
	body: z.object({
		name: z.string().trim().min(1, "Warehouse name is required").max(255),
		code: z.string().trim().min(1, "Warehouse code is required").max(50),
		address: z.string().trim().max(2000).nullable().optional(),
		city: z.string().trim().max(100).nullable().optional(),
		phone: z.string().trim().max(30).nullable().optional(),
		isActive: z.boolean().optional(),
	}),
});

const updateWarehouseSchema = z.object({
	params: warehouseIdParamSchema.shape.params,
	body: z.object({
		name: z
			.string()
			.trim()
			.min(1, "Warehouse name cannot be empty")
			.max(255)
			.optional(),
		code: z
			.string()
			.trim()
			.min(1, "Warehouse code cannot be empty")
			.max(50)
			.optional(),
		address: z.string().trim().max(2000).nullable().optional(),
		city: z.string().trim().max(100).nullable().optional(),
		phone: z.string().trim().max(30).nullable().optional(),
		isActive: z.boolean().optional(),
	}),
});

const warehouseFloorSchema = z.object({
	params: z.object({ id: uuidParam("warehouse") }),
});

export const warehouseValidation = {
	warehouseFloorSchema,
	listWarehousesSchema,
	createWarehouseSchema,
	updateWarehouseSchema,
};

export type ListWarehousesQuery = z.infer<typeof listWarehousesSchema>["query"];
export type CreateWarehouseInput = z.infer<
	typeof createWarehouseSchema
>["body"];
export type UpdateWarehouseInput = z.infer<
	typeof updateWarehouseSchema
>["body"];
