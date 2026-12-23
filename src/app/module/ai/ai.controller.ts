import type { Request, Response } from "express";
import httpStatus from "http-status";
import { llmInfo } from "../../ai/llm.js";
import { requireUser } from "../../middleware/checkAuth.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { anomalyService } from "./anomaly.service.js";
import { copilotService } from "./copilot.service.js";
import { restockService } from "./restock.service.js";

type Query = Record<string, never>;
const q = <T>(req: Request) => req.query as unknown as T;

const ok = (
	res: Response,
	message: string,
	data: unknown,
	meta?: unknown,
	statusCode: number = httpStatus.OK,
) =>
	sendResponse(res, {
		statusCode,
		success: true,
		message,
		data,
		...(meta ? { meta: meta as never } : {}),
	});

const status = catchAsync(async (_req: Request, res: Response) => {
	ok(res, "AI status retrieved successfully", {
		...llmInfo(),
		features: {
			restockAgent: "LLM agent with deterministic fallback",
			anomalyDetection: "Statistical detection (no LLM required)",
			copilot: "LLM chat over read-only tools",
		},
	});
});

const runRestockAgent = catchAsync(async (req: Request, res: Response) => {
	const result = await restockService.runRestockAgent(requireUser(req), {
		warehouseId: req.body?.warehouseId,
	});
	ok(res, "Restock Agent run finished", result, undefined, httpStatus.CREATED);
});

const getRestockSuggestions = catchAsync(
	async (req: Request, res: Response) => {
		const result = await restockService.getSuggestions(
			q<{ warehouseId?: string }>(req).warehouseId,
		);
		ok(res, "Restock suggestions retrieved successfully", result);
	},
);

const listRuns = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await restockService.listRuns(q<Query>(req));
	ok(res, "Agent runs retrieved successfully", data, meta);
});

const getRun = catchAsync(async (req: Request, res: Response) => {
	ok(
		res,
		"Agent run retrieved successfully",
		await restockService.getRun(req.params.id as string),
	);
});

const scanAnomalies = catchAsync(async (req: Request, res: Response) => {
	const result = await anomalyService.runScan({
		windowDays: req.body?.windowDays,
	});
	ok(res, "Anomaly scan finished", result);
});

const listAnomalies = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await anomalyService.listAnomalies(
		requireUser(req),
		q<Query>(req),
	);
	ok(res, "Anomalies retrieved successfully", data, meta);
});

const getAnomaly = catchAsync(async (req: Request, res: Response) => {
	ok(
		res,
		"Anomaly retrieved successfully",
		await anomalyService.getAnomaly(requireUser(req), req.params.id as string),
	);
});

const reviewAnomaly = catchAsync(async (req: Request, res: Response) => {
	ok(
		res,
		"Anomaly reviewed successfully",
		await anomalyService.reviewAnomaly(
			requireUser(req),
			req.params.id as string,
			req.body,
		),
	);
});

const chat = catchAsync(async (req: Request, res: Response) => {
	ok(
		res,
		"Copilot answered",
		await copilotService.chat(requireUser(req), req.body),
	);
});

const listConversations = catchAsync(async (req: Request, res: Response) => {
	const { data, meta } = await copilotService.listConversations(
		requireUser(req),
		q<Query>(req),
	);
	ok(res, "Conversations retrieved successfully", data, meta);
});

const getConversation = catchAsync(async (req: Request, res: Response) => {
	ok(
		res,
		"Conversation retrieved successfully",
		await copilotService.getConversation(
			requireUser(req),
			req.params.id as string,
		),
	);
});

export const aiController = {
	status,
	runRestockAgent,
	getRestockSuggestions,
	listRuns,
	getRun,
	scanAnomalies,
	listAnomalies,
	getAnomaly,
	reviewAnomaly,
	chat,
	listConversations,
	getConversation,
};
