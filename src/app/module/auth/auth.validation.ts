import * as z from "zod";

const emailSchema = z
	.string()
	.trim()
	.min(1, "Email is required")
	.max(255)
	.email("Invalid email address");

const passwordSchema = z
	.string()
	.min(8, "Password must be at least 8 characters")
	.max(128, "Password must be at most 128 characters");

const loginSchema = z.object({
	body: z.object({
		email: emailSchema,
		password: z.string().min(1, "Password is required"),
	}),
});

const setPasswordSchema = z
	.object({
		body: z.object({
			token: z.string().trim().min(1).optional(),
			password: z
				.string()
				.min(8, "Password must be at least 8 characters")
				.max(128, "Password must be at most 128 characters"),
		}),
		query: z.object({
			token: z.string().trim().min(1).optional(),
		}),
	})
	.refine((data) => Boolean(data.body.token || data.query.token), {
		message: "Invitation token is required",
		path: ["body", "token"],
	});

const forgotPasswordSchema = z.object({
	body: z.object({
		email: emailSchema,
	}),
});

const resetPasswordSchema = z
	.object({
		body: z.object({
			email: emailSchema,
			code: z.string().trim().min(4, "Reset code is required").max(12),
			newPassword: passwordSchema.optional(),
			password: passwordSchema.optional(),
		}),
	})
	.refine((data) => Boolean(data.body.newPassword || data.body.password), {
		message: "New password is required",
		path: ["body", "newPassword"],
	});

const changePasswordSchema = z.object({
	body: z.object({
		currentPassword: z.string().min(1, "Current password is required"),
		newPassword: z
			.string()
			.min(8, "Password must be at least 8 characters")
			.max(128, "Password must be at most 128 characters"),
	}),
});

export const authValidation = {
	loginSchema,
	setPasswordSchema,
	forgotPasswordSchema,
	resetPasswordSchema,
	changePasswordSchema,
};

export type LoginInput = z.infer<typeof loginSchema>["body"];
export type SetPasswordInput = z.infer<typeof setPasswordSchema>["body"];
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>["body"];
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>["body"];
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>["body"];
