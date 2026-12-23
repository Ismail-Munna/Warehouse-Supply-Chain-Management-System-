import * as z from "zod";
import { UserRole, UserStatus } from "../../../generated/prisma/enums.js";

const userIdParam = z.object({
	id: z.string().uuid("Invalid user id"),
});

const deliveryAddressesSchema = z
	.array(z.union([z.string().trim().min(1), z.record(z.string(), z.unknown())]))
	.max(20);

const listUsersSchema = z.object({
	query: z.object({
		page: z.coerce.number().int().positive().optional(),
		limit: z.coerce.number().int().positive().max(100).optional(),
		searchTerm: z.string().trim().min(1).optional(),
		role: z.enum(UserRole).optional(),
		status: z.enum(UserStatus).optional(),
		warehouseId: z.string().uuid("Invalid warehouse id").optional(),
		sortBy: z.enum(["name", "email", "role", "status", "createdAt"]).optional(),
		sortOrder: z.enum(["asc", "desc"]).optional(),
	}),
});

const listDriversSchema = z.object({
	query: z.object({
		page: z.coerce.number().int().positive().optional(),
		limit: z.coerce.number().int().positive().max(100).optional(),
		searchTerm: z.string().trim().min(1).optional(),
		warehouseId: z.string().uuid("Invalid warehouse id").optional(),
		sortBy: z.enum(["name", "createdAt"]).optional(),
		sortOrder: z.enum(["asc", "desc"]).optional(),
	}),
});

const createUserSchema = z.object({
	body: z.object({
		name: z.string().trim().min(1, "Name is required").max(255),
		email: z
			.string()
			.trim()
			.min(1, "Email is required")
			.max(255)
			.email("Invalid email address"),
		role: z.enum(UserRole),
		phone: z.string().trim().max(30).nullable().optional(),
		employeeCode: z.string().trim().max(50).nullable().optional(),
		vehicleNumber: z.string().trim().max(50).nullable().optional(),
		licenceNumber: z.string().trim().max(100).nullable().optional(),
		warehouseIds: z
			.array(z.string().uuid("Invalid warehouse id"))
			.max(100)
			.optional(),
		companyName: z.string().trim().max(255).optional(),
		contactPerson: z.string().trim().max(255).optional(),
		address: z.string().trim().max(2000).optional(),
		paymentTerms: z.string().trim().max(255).optional(),
		billingAddress: z.string().trim().max(2000).optional(),
		deliveryAddresses: deliveryAddressesSchema.optional(),
	}),
});

const updateUserSchema = z.object({
	params: userIdParam,
	body: z.object({
		name: z.string().trim().min(1, "Name cannot be empty").max(255).optional(),
		email: z
			.string()
			.trim()
			.min(1, "Email cannot be empty")
			.max(255)
			.email("Invalid email address")
			.optional(),
		role: z.enum(UserRole).optional(),
		phone: z.string().trim().max(30).nullable().optional(),
		employeeCode: z.string().trim().max(50).nullable().optional(),
		vehicleNumber: z.string().trim().max(50).nullable().optional(),
		licenceNumber: z.string().trim().max(100).nullable().optional(),
		warehouseIds: z
			.array(z.string().uuid("Invalid warehouse id"))
			.max(100)
			.optional(),
		companyName: z.string().trim().max(255).optional(),
		contactPerson: z.string().trim().max(255).optional(),
		address: z.string().trim().max(2000).optional(),
		paymentTerms: z.string().trim().max(255).optional(),
		billingAddress: z.string().trim().max(2000).optional(),
		deliveryAddresses: deliveryAddressesSchema.optional(),
	}),
});

const updateUserStatusSchema = z.object({
	params: userIdParam,
	body: z.object({
		status: z.enum([UserStatus.ACTIVE, UserStatus.BLOCKED]),
	}),
});

const updateMyProfileSchema = z.object({
	body: z.object({
		name: z.string().trim().min(1, "Name cannot be empty").max(255).optional(),
		phone: z.string().trim().max(30).nullable().optional(),
		profileImage: z.string().trim().max(2048).nullable().optional(),
		vehicleNumber: z.string().trim().max(50).nullable().optional(),
		licenceNumber: z.string().trim().max(100).nullable().optional(),
		companyName: z.string().trim().max(255).optional(),
		contactPerson: z.string().trim().max(255).optional(),
		address: z.string().trim().max(2000).optional(),
		paymentTerms: z.string().trim().max(255).optional(),
		billingAddress: z.string().trim().max(2000).optional(),
		deliveryAddresses: deliveryAddressesSchema.optional(),
	}),
});

const userIdSchema = z.object({
	params: userIdParam,
});

export const usersValidation = {
	listUsersSchema,
	listDriversSchema,
	createUserSchema,
	updateUserSchema,
	updateUserStatusSchema,
	updateMyProfileSchema,
	userIdSchema,
};

export type ListUsersQuery = z.infer<typeof listUsersSchema>["query"];
export type ListDriversQuery = z.infer<typeof listDriversSchema>["query"];
export type CreateUserInput = z.infer<typeof createUserSchema>["body"];
export type UpdateUserInput = z.infer<typeof updateUserSchema>["body"];
export type UpdateUserStatusInput = z.infer<
	typeof updateUserStatusSchema
>["body"];
export type UpdateMyProfileInput = z.infer<
	typeof updateMyProfileSchema
>["body"];
