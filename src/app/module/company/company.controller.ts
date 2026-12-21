import type { Request, Response } from "express";
import httpStatus from "http-status";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { companyService } from "./company.service.js";

const getCompany = catchAsync(async (_req: Request, res: Response) => {
	const result = await companyService.getCompany();

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Company details retrieved successfully",
		data: result,
	});
});

const updateCompany = catchAsync(async (req: Request, res: Response) => {
	const result = await companyService.updateCompany(req.body);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Company details updated successfully",
		data: result,
	});
});

export const companyController = {
	getCompany,
	updateCompany,
};
