import type { Request, Response } from "express";
import httpStatus from "http-status";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { unitService } from "./unit.service.js";
import type { ListUnitsQuery } from "./unit.validation.js";

const listUnits = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await unitService.listUnits(
		req.query as unknown as ListUnitsQuery,
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Units retrieved successfully",
		data,
		meta,
	});
});

const createUnit = catchAsync(async (req: Request, res: Response) => {
	const result = await unitService.createUnit(req.body);

	sendResponse(res, {
		statusCode: httpStatus.CREATED,
		success: true,
		message: "Unit created successfully",
		data: result,
	});
});

const updateUnit = catchAsync(async (req: Request, res: Response) => {
	const result = await unitService.updateUnit(
		req.params.id as string,
		req.body,
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Unit updated successfully",
		data: result,
	});
});

export const unitController = {
	listUnits,
	createUnit,
	updateUnit,
};
