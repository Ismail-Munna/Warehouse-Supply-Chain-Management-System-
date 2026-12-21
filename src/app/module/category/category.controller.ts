import type { Request, Response } from "express";
import httpStatus from "http-status";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { categoryService } from "./category.service.js";
import type { ListCategoriesQuery } from "./category.validation.js";

const listCategories = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await categoryService.listCategories(
		req.query as unknown as ListCategoriesQuery,
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Categories retrieved successfully",
		data,
		meta,
	});
});

const createCategory = catchAsync(async (req: Request, res: Response) => {
	const result = await categoryService.createCategory(req.body);

	sendResponse(res, {
		statusCode: httpStatus.CREATED,
		success: true,
		message: "Category created successfully",
		data: result,
	});
});

const updateCategory = catchAsync(async (req: Request, res: Response) => {
	const result = await categoryService.updateCategory(
		req.params.id as string,
		req.body,
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Category updated successfully",
		data: result,
	});
});

export const categoryController = {
	listCategories,
	createCategory,
	updateCategory,
};
