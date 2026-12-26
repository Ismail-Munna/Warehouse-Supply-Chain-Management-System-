import type { Request, Response } from "express";
import httpStatus from "http-status";
import { llmInfo } from "../../ai/llm.js";
import { AppError } from "../../errors/AppError.js";
import { requireUser } from "../../middleware/checkAuth.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { anomalyService } from "./anomaly.service.js";
import { copilotService } from "./copilot.service.js";
import { restockService } from "./restock.service.js";
import { usageService } from "./usage.service.js";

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
	ok(res, "Restock Agent started", result, undefined, httpStatus.ACCEPTED);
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

/**
 * Same as chat, but sends the answer while it is written (server-sent events):
 * tool-start, tool-end, token, then done or error.
 */
const chatStream = catchAsync(async (req: Request, res: Response) => {
	const user = requireUser(req);
	const abort = new AbortController();
	res.on("close", () => abort.abort());
	res.writeHead(httpStatus.OK, {
		"Content-Type": "text/event-stream; charset=utf-8",
		"Cache-Control": "no-cache, no-transform",
		// Stops proxies such as nginx from holding the text back.
		"X-Accel-Buffering": "no",
	});
	const send = (event: string, data: unknown) => {
		if (!res.writableEnded && !abort.signal.aborted) {
			res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
		}
	};
	// Keeps the connection open while the model is thinking.
	const heartbeat = setInterval(() => {
		if (!res.writableEnded) res.write(": waiting\n\n");
	}, 15000);
	try {
		send(
			"done",
			await copilotService.chat(user, req.body, {
				onToolStart: (tool) => send("tool-start", { tool }),
				onToolEnd: (entry) => send("tool-end", entry),
				onToken: (text) => send("token", { text }),
				signal: abort.signal,
			}),
		);
	} catch (error) {
		send("error", {
			message:
				error instanceof AppError
					? error.message
					: "Something went wrong. Try again.",
		});
	} finally {
		clearInterval(heartbeat);
		res.end();
	}
});

const usage = catchAsync(async (req: Request, res: Response) => {
	ok(
		res,
		"AI usage retrieved successfully",
		await usageService.getUsage(q<{ days?: number }>(req).days),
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
	chatStream,
	usage,
	listConversations,
	getConversation,
};
