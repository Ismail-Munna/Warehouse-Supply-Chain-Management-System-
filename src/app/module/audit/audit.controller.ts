import type { Request, Response } from "express";
import httpStatus from "http-status";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { auditService } from "./audit.service.js";
import type { ListAuditQuery } from "./audit.validation.js";

const listAudit = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await auditService.listAudit(
		req.query as unknown as ListAuditQuery,
	);
	sendResponse(res, {
		statusCode: httpStatus.OK,
		success: true,
		message: "Activity retrieved successfully",
		data,
		meta,
	});
});

export const auditController = { listAudit };
