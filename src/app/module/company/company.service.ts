import httpStatus from "http-status";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import type { UpdateCompanyInput } from "./company.validation.js";

const getCompany = async () => {
	const company = await prisma.company.findFirst({
		orderBy: { createdAt: "asc" },
	});

	if (!company) {
		throw new AppError(httpStatus.NOT_FOUND, "Company details are not set yet");
	}

	return company;
};

const updateCompany = async (payload: UpdateCompanyInput) => {
	const existing = await prisma.company.findFirst({
		orderBy: { createdAt: "asc" },
	});

	if (!existing) {
		if (!payload.name) {
			throw new AppError(
				httpStatus.BAD_REQUEST,
				"Company name is required when setting up company details",
			);
		}

		return prisma.company.create({
			data: {
				name: payload.name,
				address: payload.address,
				phone: payload.phone,
				email: payload.email,
				website: payload.website,
				logoUrl: payload.logoUrl,
				currency: payload.currency,
				timezone: payload.timezone,
			},
		});
	}

	return prisma.company.update({
		where: { id: existing.id },
		data: payload,
	});
};

export const companyService = {
	getCompany,
	updateCompany,
};
