import type { Request, Response } from "express";
import httpStatus from "http-status";
import { AppError } from "../../errors/AppError.js";
import { requireUser } from "../../middleware/checkAuth.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { usersService } from "./users.service.js";
import type { ListDriversQuery, ListUsersQuery } from "./users.validation.js";

const listUsers = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await usersService.listUsers(
		req.query as unknown as ListUsersQuery,
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Users retrieved successfully",
		data,
		meta,
	});
});

const getUser = catchAsync(async (req: Request, res: Response) => {
	const result = await usersService.getUserById(req.params.id as string);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "User retrieved successfully",
		data: result,
	});
});

const createUser = catchAsync(async (req: Request, res: Response) => {
	const result = await usersService.createUser(req.body);

	sendResponse(res, {
		statusCode: httpStatus.CREATED,
		success: true,
		message: result.emailSent
			? "User created and invitation sent successfully"
			: "User created, but invitation email failed to send. Please resend the invitation.",
		data: result,
	});
});

const updateUser = catchAsync(async (req: Request, res: Response) => {
	const result = await usersService.updateUser(
		req.params.id as string,
		req.body,
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "User updated successfully",
		data: result,
	});
});

const updateUserStatus = catchAsync(async (req: Request, res: Response) => {
	const actor = requireUser(req);
	const result = await usersService.updateUserStatus(
		req.params.id as string,
		req.body.status,
		actor.userId,
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: `User status updated to ${result.status} successfully`,
		data: result,
	});
});

const resendInvite = catchAsync(async (req: Request, res: Response) => {
	const result = await usersService.resendInvite(req.params.id as string);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Invitation resent successfully",
		data: result,
	});
});

const updateMyProfile = catchAsync(async (req: Request, res: Response) => {
	const user = requireUser(req);
	const result = await usersService.updateMyProfile(user.userId, req.body);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Profile updated successfully",
		data: result,
	});
});

const uploadProfileImage = catchAsync(async (req: Request, res: Response) => {
	const user = requireUser(req);

	if (!req.file) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"No file provided. Use form field 'profileImage'.",
		);
	}

	const result = await usersService.uploadProfileImage(user.userId, {
		buffer: req.file.buffer,
		mimetype: req.file.mimetype,
	});

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Profile image uploaded successfully",
		data: result,
	});
});

const listEligibleDrivers = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await usersService.listEligibleDrivers(
		req.query as unknown as ListDriversQuery,
		requireUser(req),
	);

	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Eligible drivers retrieved successfully",
		data,
		meta,
	});
});

export const usersController = {
	listUsers,
	listEligibleDrivers,
	getUser,
	createUser,
	updateUser,
	updateUserStatus,
	resendInvite,
	updateMyProfile,
	uploadProfileImage,
};
