import type { Request, Response } from "express";
import httpStatus from "http-status";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { customerService } from "./customer.service.js";
import type { ListCustomersQuery } from "./customer.validation.js";

const listCustomers = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await customerService.listCustomers(
		req.query as unknown as ListCustomersQuery,
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Customers retrieved successfully",
		data,
		meta,
	});
});

const createCustomer = catchAsync(async (req: Request, res: Response) => {
	const result = await customerService.createCustomer(req.body);

	sendResponse(res, {
		statusCode: httpStatus.CREATED,
		success: true,
		message: result.emailSent
			? "Customer created and invitation sent successfully"
			: "Customer created, but invitation email failed to send. Please resend the invitation.",
		data: result,
	});
});

const resendInvite = catchAsync(async (req: Request, res: Response) => {
	const result = await customerService.resendInvite(req.params.id as string);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Customer invitation resent successfully",
		data: result,
	});
});

const getCustomer = catchAsync(async (req: Request, res: Response) => {
	const result = await customerService.getCustomerById(req.params.id as string);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Customer retrieved successfully",
		data: result,
	});
});

const updateCustomer = catchAsync(async (req: Request, res: Response) => {
	const result = await customerService.updateCustomer(
		req.params.id as string,
		req.body,
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Customer updated successfully",
		data: result,
	});
});

export const customerController = {
	listCustomers,
	createCustomer,
	resendInvite,
	getCustomer,
	updateCustomer,
};
