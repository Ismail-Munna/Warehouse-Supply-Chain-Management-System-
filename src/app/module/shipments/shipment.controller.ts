import type { Request, Response } from "express";
import httpStatus from "http-status";
import { AppError } from "../../errors/AppError.js";
import { uploadImageBuffer } from "../../lib/cloudinary.js";
import { requireUser } from "../../middleware/checkAuth.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { shipmentService } from "./shipment.service.js";
import type { ListShipmentsQuery, ProofInput } from "./shipment.validation.js";

const listShipments = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await shipmentService.listShipments(
		req.query as unknown as ListShipmentsQuery,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Shipments retrieved successfully",
		data,
		meta,
	});
});

const getShipment = catchAsync(async (req: Request, res: Response) => {
	const result = await shipmentService.getShipmentById(
		req.params.id as string,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Shipment retrieved successfully",
		data: result,
	});
});

const downloadChallan = catchAsync(async (req: Request, res: Response) => {
	const { fileName, buffer } = await shipmentService.buildChallanPdf(
		req.params.id as string,
		requireUser(req),
	);

	res.setHeader("Content-Type", "application/pdf");
	res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
	res.send(buffer);
});

const updateShipmentStatus = catchAsync(async (req: Request, res: Response) => {
	const result = await shipmentService.updateShipmentStatus(
		req.params.id as string,
		req.body,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Shipment status updated successfully",
		data: result,
	});
});

const uploadProof = catchAsync(async (req: Request, res: Response) => {
	const body = req.body as ProofInput;
	let proofUrl = body.proofUrl;

	if (req.file) {
		proofUrl = await uploadImageBuffer(
			req.file.buffer,
			req.file.mimetype,
			"stockflow/proofs",
		);
	} else if (!proofUrl) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Delivery proof (uploaded file or proofUrl) is required",
		);
	}

	const result = await shipmentService.uploadProof(
		req.params.id as string,
		body,
		proofUrl,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Delivery proof uploaded and shipment marked delivered",
		data: result,
	});
});

const rescheduleShipment = catchAsync(async (req: Request, res: Response) => {
	const result = await shipmentService.rescheduleShipment(
		req.params.id as string,
		req.body,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Shipment rescheduled successfully",
		data: result,
	});
});

const returnShipment = catchAsync(async (req: Request, res: Response) => {
	const result = await shipmentService.returnShipment(
		req.params.id as string,
		req.body,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Shipment return processed successfully",
		data: result,
	});
});

const shareLocation = catchAsync(async (req: Request, res: Response) => {
	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Location shared",
		data: await shipmentService.shareLocation(
			req.params.id as string,
			req.body,
			requireUser(req),
		),
	});
});

export const shipmentController = {
	shareLocation,
	listShipments,
	getShipment,
	downloadChallan,
	updateShipmentStatus,
	uploadProof,
	rescheduleShipment,
	returnShipment,
};
