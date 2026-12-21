import * as z from "zod";

const updateCompanySchema = z.object({
	body: z.object({
		name: z
			.string()
			.trim()
			.min(1, "Company name cannot be empty")
			.max(255)
			.optional(),
		address: z.string().trim().max(2000).nullable().optional(),
		phone: z.string().trim().max(30).nullable().optional(),
		email: z.string().trim().max(255).nullable().optional(),
		website: z.string().trim().max(255).nullable().optional(),
		logoUrl: z.string().trim().max(2048).nullable().optional(),
		currency: z.string().trim().min(1).max(10).optional(),
		timezone: z.string().trim().min(1).max(64).optional(),
	}),
});

export const companyValidation = {
	updateCompanySchema,
};

export type UpdateCompanyInput = z.infer<typeof updateCompanySchema>["body"];
