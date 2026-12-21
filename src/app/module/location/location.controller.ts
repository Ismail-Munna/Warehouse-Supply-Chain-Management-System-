import type { Request, Response } from "express";
import httpStatus from "http-status";
import { requireUser } from "../../middleware/checkAuth.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { locationService } from "./location.service.js";
import type { ListLocationsQuery } from "./location.validation.js";

const listLocations = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await locationService.listLocations(
		req.params.warehouseId as string,
		req.query as unknown as ListLocationsQuery,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Locations retrieved successfully",
		data,
		meta,
	});
});

const createLocation = catchAsync(async (req: Request, res: Response) => {
	const result = await locationService.createLocation(
		req.params.warehouseId as string,
		req.body,
	);

	sendResponse(res, {
		statusCode: httpStatus.CREATED,
		success: true,
		message: "Location created successfully",
		data: result,
	});
});

const updateLocation = catchAsync(async (req: Request, res: Response) => {
	const result = await locationService.updateLocation(
		req.params.id as string,
		req.body,
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Location updated successfully",
		data: result,
	});
});

const deleteLocation = catchAsync(async (req: Request, res: Response) => {
	const result = await locationService.deleteLocation(req.params.id as string);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Location deleted successfully",
		data: result,
	});
});

export const locationController = {
	listLocations,
	createLocation,
	updateLocation,
	deleteLocation,
};
