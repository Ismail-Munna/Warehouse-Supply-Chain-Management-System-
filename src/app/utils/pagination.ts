import type { TMeta } from "./sendResponse.js";

export const getPagination = (query: { page?: number; limit?: number }) => {
	const page = query.page ?? 1;
	const limit = query.limit ?? 10;

	return {
		page,
		limit,
		skip: (page - 1) * limit,
	};
};

export const buildMeta = (
	page: number,
	limit: number,
	total: number,
): TMeta => ({
	page,
	limit,
	total,
	totalPages: Math.ceil(total / limit),
});
