import type { Request, Response } from "express";
import httpStatus from "http-status";
import { requireUser } from "../../middleware/checkAuth.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { floorService } from "./floor.service.js";
import { warehouseService } from "./warehouse.service.js";
import type { ListWarehousesQuery } from "./warehouse.validation.js";

const listWarehouses = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await warehouseService.listWarehouses(
		req.query as unknown as ListWarehousesQuery,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Warehouses retrieved successfully",
		data,
		meta,
	});
});

const createWarehouse = catchAsync(async (req: Request, res: Response) => {
	const result = await warehouseService.createWarehouse(req.body);

	sendResponse(res, {
		statusCode: httpStatus.CREATED,
		success: true,
		message: "Warehouse created successfully",
		data: result,
	});
});

const updateWarehouse = catchAsync(async (req: Request, res: Response) => {
	const result = await warehouseService.updateWarehouse(
		req.params.id as string,
		req.body,
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Warehouse updated successfully",
		data: result,
	});
});

const getFloor = catchAsync(async (req: Request, res: Response) => {
	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Warehouse floor retrieved successfully",
		data: await floorService.getFloor(
			req.params.id as string,
			requireUser(req),
		),
	});
});

const listWarehouseOptions = catchAsync(
	async (_req: Request, res: Response) => {
		sendResponse(res, {
			statusCode: httpStatus.OK,
			success: true,
			message: "Warehouse options retrieved successfully",
			data: await warehouseService.listWarehouseOptions(),
		});
	},
);

export const warehouseController = {
	getFloor,
	listWarehouses,
	listWarehouseOptions,
	createWarehouse,
	updateWarehouse,
};
