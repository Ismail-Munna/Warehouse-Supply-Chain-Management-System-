import httpStatus from "http-status";
import * as z from "zod";
import type { Prisma } from "../../../generated/prisma/client.js";
import {
	AgentRunStatus,
	AgentTrigger,
	NotificationType,
	PurchaseOrderStatus,
	UserRole,
	UserStatus,
} from "../../../generated/prisma/enums.js";
import {
	defineTool,
	isLlmConfigured,
	llmInfo,
	runToolLoop,
	type TokenUsage,
} from "../../ai/llm.js";
import {
	rankSupplierOptions,
	type SupplierOption,
} from "../../ai/supplierScores.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import { emitToUser } from "../../lib/socket.js";
import type { RequestUser } from "../../middleware/checkAuth.js";
import { notifyUsers } from "../../utils/notifications.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import { plural } from "../../utils/plural.js";
import { forecastService } from "../forecasts/forecast.service.js";
import { purchaseOrderService } from "../purchase-orders/purchaseOrder.service.js";

const money = (value: number | string) =>
	`BDT ${Number(value).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

const MAX_QUANTITY_FACTOR = 1.5;
/** Products shown to the model at a time, so none are cut off. */
const PAGE_SIZE = 40;
const MAX_SUPPLIER_OPTIONS = 3;
/** A run that has not written a step for this long was interrupted. */
const STALE_AFTER_MS = 5 * 60 * 1000;

export type RestockCandidate = {
	productId: string;
	productSku: string;
	productName: string;
	warehouseId: string;
	warehouseName: string;
	monthlyForecast: number;
	available: number;
	incoming: number;
	inDraftPurchaseOrders: number;
	reorderLevel: number;
	safetyStock: number;
	/** Quantity still to order after stock, incoming and existing drafts. */
	neededQuantity: number;
	basis: "forecast" | "reorder-level";
	lowStock: boolean;
};

/**
 * Products that need restocking, computed deterministically from the
 * StockFlow forecast (section 20) and reorder levels. Quantities already in
 * DRAFT purchase orders are subtracted so the agent never double-orders.
 */
export const getRestockCandidates = async (
	warehouseId?: string,
): Promise<RestockCandidate[]> => {
	const forecasts = await forecastService.computeForecasts({ warehouseId });

	const draftItems = await prisma.purchaseOrderItem.findMany({
		where: {
			purchaseOrder: {
				status: PurchaseOrderStatus.DRAFT,
				...(warehouseId ? { warehouseId } : {}),
			},
		},
		select: {
			productId: true,
			quantity: true,
			purchaseOrder: { select: { warehouseId: true } },
		},
	});
	const draftMap = new Map<string, number>();
	for (const item of draftItems) {
		const key = `${item.purchaseOrder.warehouseId}:${item.productId}`;
		draftMap.set(key, (draftMap.get(key) ?? 0) + item.quantity);
	}

	const candidates: RestockCandidate[] = [];
	for (const row of forecasts) {
		const key = `${row.warehouseId}:${row.productId}`;
		const inDrafts = draftMap.get(key) ?? 0;
		const lowStock = row.reorderLevel > 0 && row.available < row.reorderLevel;

		let base: number;
		let basis: RestockCandidate["basis"];
		if (row.suggestedOrder !== null) {
			base = row.suggestedOrder;
			basis = "forecast";
		} else {
			// Not enough history to forecast: fall back to topping up to the
			// reorder level plus safety stock.
			base = Math.max(
				0,
				row.reorderLevel + row.safetyStock - row.available - row.incoming,
			);
			basis = "reorder-level";
		}

		// Low stock with nothing incoming always deserves at least a top-up.
		if (lowStock && base === 0 && row.incoming === 0) {
			base = Math.max(0, row.reorderLevel + row.safetyStock - row.available);
			basis = "reorder-level";
		}

		const needed = Math.max(0, base - inDrafts);
		if (needed <= 0) continue;

		candidates.push({
			productId: row.productId,
			productSku: row.productSku,
			productName: row.productName,
			warehouseId: row.warehouseId,
			warehouseName: row.warehouseName,
			monthlyForecast: row.forecast,
			available: row.available,
			incoming: row.incoming,
			inDraftPurchaseOrders: inDrafts,
			reorderLevel: row.reorderLevel,
			safetyStock: row.safetyStock,
			neededQuantity: needed,
			basis,
			lowStock,
		});
	}

	candidates.sort(
		(left, right) =>
			Number(right.lowStock) - Number(left.lowStock) ||
			right.neededQuantity - left.neededQuantity,
	);
	return candidates;
};

type ProposalItem = {
	productId: string;
	productName: string;
	quantity: number;
	unitPrice: number;
	lineTotal: number;
};

export type Proposal = {
	supplierId: string;
	supplierName: string;
	warehouseId: string;
	warehouseName: string;
	items: ProposalItem[];
	total: number;
	reason: string;
};

/**
 * Deterministic plan: best-scored supplier per product, grouped per supplier
 * and warehouse. Used as the fallback when the LLM is unavailable and shown
 * next to the agent's plan for review.
 */
export const buildDeterministicProposals = (
	candidates: RestockCandidate[],
	options: Map<string, SupplierOption[]>,
) => {
	const groups = new Map<string, Proposal>();
	const unsourced: string[] = [];

	for (const candidate of candidates) {
		const best = options.get(candidate.productId)?.[0];
		if (!best) {
			unsourced.push(candidate.productName);
			continue;
		}
		const key = `${best.supplierId}:${candidate.warehouseId}`;
		const group = groups.get(key) ?? {
			supplierId: best.supplierId,
			supplierName: best.supplierName,
			warehouseId: candidate.warehouseId,
			warehouseName: candidate.warehouseName,
			items: [],
			total: 0,
			reason:
				"Highest supplier score (price, lead time, fill rate, quality, rating)",
		};
		const lineTotal = Number(
			(best.unitPrice * candidate.neededQuantity).toFixed(2),
		);
		group.items.push({
			productId: candidate.productId,
			productName: candidate.productName,
			quantity: candidate.neededQuantity,
			unitPrice: best.unitPrice,
			lineTotal,
		});
		group.total = Number((group.total + lineTotal).toFixed(2));
		groups.set(key, group);
	}

	return { proposals: Array.from(groups.values()), unsourced };
};

const SYSTEM_PROMPT = `You are the StockFlow Restock Agent for a warehouse company in Bangladesh (currency BDT).
Your job: prepare DRAFT purchase orders for products that need restocking. A human must approve every PO; you can never approve or send anything.

Work in this order:
1. Call get_restock_candidates to see which products need stock and how much (neededQuantity is already net of available, incoming and existing drafts). Products come in pages, most urgent first.
2. Call compare_suppliers for the products on that page. Prefer the best overall score, but you may pick a slightly more expensive supplier when it is clearly faster or more reliable for a low-stock item. Explain such choices.
3. Optionally call get_open_purchase_orders to double-check for duplicates.
4. Group items per supplier and warehouse, then call create_draft_purchase_orders for that page. Repeat steps 1 to 4 for each remaining page. Never order the same product for the same warehouse twice.
   - Use neededQuantity as the quantity unless you have a clear reason; never exceed 1.5x neededQuantity.
   - Only order products returned by get_restock_candidates, and only from suppliers returned by compare_suppliers for that product.
   - Prices are filled in by the system from the supplier price list; do not invent prices.
5. Finish with a short plain-language summary for the purchase manager: what you drafted, the total cost, why you chose each supplier, and anything you skipped (e.g. no supplier).

Rules: never invent numbers; use only values returned by tools. If nothing needs restocking, say so and do not create orders. Keep the final summary under 200 words.`;

const createDraftsSchema = z.object({
	orders: z
		.array(
			z.object({
				supplierId: z.string().uuid(),
				warehouseId: z.string().uuid(),
				reason: z.string().max(500).optional(),
				items: z
					.array(
						z.object({
							productId: z.string().uuid(),
							quantity: z.number().int().positive(),
						}),
					)
					.min(1),
			}),
		)
		.min(1)
		.max(20),
});

const ensureNoRunInProgress = async () => {
	await closeStaleRuns();
	const running = await prisma.agentRun.findFirst({
		where: { status: AgentRunStatus.RUNNING },
		select: { id: true },
	});
	if (running) {
		throw new AppError(
			httpStatus.CONFLICT,
			"A Restock Agent run is already in progress. Try again in a few minutes.",
		);
	}
};

/** Ends runs that stopped without finishing, for example after a restart. */
export const closeStaleRuns = async () => {
	const quietSince = new Date(Date.now() - STALE_AFTER_MS);
	const stale = await prisma.agentRun.findMany({
		where: {
			status: AgentRunStatus.RUNNING,
			startedAt: { lt: quietSince },
			steps: { none: { createdAt: { gte: quietSince } } },
		},
		select: { id: true, createdPoIds: true },
	});
	for (const run of stale) {
		await finishRun(run.id, {
			status: run.createdPoIds.length
				? AgentRunStatus.AWAITING_APPROVAL
				: AgentRunStatus.FAILED,
			summary: run.createdPoIds.length
				? `The run was interrupted after drafting ${plural(run.createdPoIds.length, "purchase order")}. Review them before running the agent again.`
				: "The run was interrupted before it created any orders. Run the agent again.",
			error: "Interrupted",
		});
	}
};

type Actor = Pick<RequestUser, "userId" | "role">;
type RunOptions = { warehouseId?: string; trigger?: AgentTrigger };

/** Records a new run. The work itself happens in executeRun. */
const createRun = async (user: Actor, options: RunOptions) => {
	if (options.warehouseId) {
		const warehouse = await prisma.warehouse.findUnique({
			where: { id: options.warehouseId },
			select: { id: true },
		});
		if (!warehouse)
			throw new AppError(httpStatus.NOT_FOUND, "Warehouse not found");
	}

	await ensureNoRunInProgress();

	const run = await prisma.agentRun.create({
		data: {
			trigger: options.trigger ?? AgentTrigger.MANUAL,
			triggeredById: user.userId,
			warehouseId: options.warehouseId ?? null,
			model: llmInfo().model,
		},
	});

	// Two people can press Run at the same moment. The earlier run stays.
	const earlier = await prisma.agentRun.findFirst({
		where: { status: AgentRunStatus.RUNNING, id: { not: run.id } },
		orderBy: [{ startedAt: "asc" }, { id: "asc" }],
		select: { id: true, startedAt: true },
	});
	if (
		earlier &&
		(earlier.startedAt < run.startedAt ||
			(earlier.startedAt.getTime() === run.startedAt.getTime() &&
				earlier.id < run.id))
	) {
		await prisma.agentRun.delete({ where: { id: run.id } });
		throw new AppError(
			httpStatus.CONFLICT,
			"A Restock Agent run is already in progress. Try again in a few minutes.",
		);
	}
	return run;
};

/**
 * Starts the agent and returns at once, so the app can show each step as it
 * happens instead of waiting on one long request.
 */
const runRestockAgent = async (user: Actor, options: RunOptions = {}) => {
	const run = await createRun(user, options);
	void executeRun(run, user, options).catch((error) =>
		console.error("Restock Agent run failed:", error),
	);
	return { ...run, steps: [] };
};

const executeRun = async (
	run: { id: string },
	user: Actor,
	options: RunOptions,
) => {
	const createdPoIds: string[] = [];
	let proposals: Proposal[] = [];
	let unsourced: string[] = [];
	let usage: TokenUsage = { promptTokens: 0, completionTokens: 0 };
	let toolCalls = 0;
	const finish = async (data: Parameters<typeof finishRun>[1]) => {
		const finished = await finishRun(run.id, {
			...data,
			proposals: { proposals, unsourced } as unknown as Prisma.InputJsonValue,
			usage,
			toolCalls,
		});
		emitToUser(user.userId, "agent:finished", {
			runId: run.id,
			status: finished.status,
		});
		return finished;
	};

	let stepIndex = 0;
	const addStep = async (data: {
		kind: string;
		toolName?: string;
		content?: string;
		input?: unknown;
		output?: unknown;
	}) => {
		const step = await prisma.agentStep.create({
			data: {
				runId: run.id,
				index: stepIndex++,
				kind: data.kind,
				toolName: data.toolName ?? null,
				content: data.content ?? null,
				input: (data.input ?? undefined) as Prisma.InputJsonValue | undefined,
				output: (data.output ?? undefined) as Prisma.InputJsonValue | undefined,
			},
		});
		emitToUser(user.userId, "agent:step", {
			runId: run.id,
			index: step.index,
			kind: step.kind,
			toolName: step.toolName,
		});
	};

	try {
		// Deterministic baseline, always computed.
		const candidates = await getRestockCandidates(options.warehouseId);
		const supplierOptions = await rankSupplierOptions(
			Array.from(new Set(candidates.map((candidate) => candidate.productId))),
		);
		({ proposals, unsourced } = buildDeterministicProposals(
			candidates,
			supplierOptions,
		));
		await addStep({
			kind: "PLAN",
			content: `Checked stock, incoming deliveries and forecast demand: ${plural(candidates.length, "product")} need restocking.`,
		});

		if (candidates.length === 0) {
			return finish({
				status: AgentRunStatus.NO_ACTION,
				summary:
					"No new purchase orders are needed: available stock, incoming deliveries and existing draft orders already cover forecast demand and reorder levels.",
			});
		}

		if (!isLlmConfigured()) {
			await addStep({
				kind: "ERROR",
				content: "LLM not configured; returned deterministic suggestions.",
			});
			return finish({
				status: AgentRunStatus.FALLBACK,
				summary: fallbackSummary(proposals, unsourced),
			});
		}

		const candidateKeys = new Map(
			candidates.map((candidate) => [
				`${candidate.warehouseId}:${candidate.productId}`,
				candidate,
			]),
		);
		const ordered = new Set<string>();
		const pages = Math.ceil(candidates.length / PAGE_SIZE);

		const tools = [
			defineTool({
				name: "get_restock_candidates",
				description:
					"List products that need restocking, most urgent first, with forecast, available, incoming, reorder level and neededQuantity. Returns one page and the number of pages.",
				parameters: {
					type: "object",
					properties: {
						page: { type: "integer", description: "Starts at 1." },
					},
				},
				schema: z.object({ page: z.number().int().min(1).optional() }),
				run: async ({ page = 1 }) => ({
					page,
					pages,
					total: candidates.length,
					// Only what the decision needs. Short rows keep a page readable.
					products: candidates
						.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
						.map((row) => ({
							productId: row.productId,
							product: row.productName,
							warehouseId: row.warehouseId,
							warehouse: row.warehouseName,
							neededQuantity: row.neededQuantity,
							next30Days: row.monthlyForecast,
							available: row.available,
							incoming: row.incoming,
							reorderLevel: row.reorderLevel,
							lowStock: row.lowStock,
						})),
				}),
			}),
			defineTool({
				name: "compare_suppliers",
				description:
					"Rank the active suppliers for the given products by price, measured lead time, fill rate, damage rate, on-time rate and rating. Score 0-100, higher is better.",
				parameters: {
					type: "object",
					properties: {
						productIds: { type: "array", items: { type: "string" } },
					},
					required: ["productIds"],
				},
				schema: z.object({ productIds: z.array(z.string()).min(1).max(200) }),
				run: async ({ productIds }) =>
					productIds.map((productId) => ({
						productId,
						options: (supplierOptions.get(productId) ?? [])
							.slice(0, MAX_SUPPLIER_OPTIONS)
							.map(({ productId: _, ...option }) => option),
					})),
			}),
			defineTool({
				name: "get_open_purchase_orders",
				description:
					"Show open purchase orders (draft, approved, sent, partially received) that contain the given products.",
				parameters: {
					type: "object",
					properties: {
						productIds: { type: "array", items: { type: "string" } },
					},
					required: ["productIds"],
				},
				schema: z.object({ productIds: z.array(z.string()).min(1).max(200) }),
				run: async ({ productIds }) => {
					const items = await prisma.purchaseOrderItem.findMany({
						where: {
							productId: { in: productIds },
							purchaseOrder: {
								status: {
									in: [
										PurchaseOrderStatus.DRAFT,
										PurchaseOrderStatus.APPROVED,
										PurchaseOrderStatus.SENT,
										PurchaseOrderStatus.PARTIALLY_RECEIVED,
									],
								},
							},
						},
						select: {
							productId: true,
							quantity: true,
							acceptedQuantity: true,
							purchaseOrder: {
								select: {
									poNumber: true,
									status: true,
									warehouseId: true,
									supplier: { select: { companyName: true } },
								},
							},
						},
						take: 100,
					});
					return items.map((item) => ({
						productId: item.productId,
						poNumber: item.purchaseOrder.poNumber,
						status: item.purchaseOrder.status,
						warehouseId: item.purchaseOrder.warehouseId,
						supplier: item.purchaseOrder.supplier.companyName,
						remainingQuantity: item.quantity - item.acceptedQuantity,
					}));
				},
			}),
			defineTool({
				name: "create_draft_purchase_orders",
				description:
					"Create DRAFT purchase orders (one per supplier and warehouse). A product can be ordered only once per warehouse in a run. Prices come from the supplier price list. Drafts still need approval by another user.",
				parameters: {
					type: "object",
					properties: {
						orders: {
							type: "array",
							items: {
								type: "object",
								properties: {
									supplierId: { type: "string" },
									warehouseId: { type: "string" },
									reason: {
										type: "string",
										description:
											"Why this supplier and quantity, one or two sentences.",
									},
									items: {
										type: "array",
										items: {
											type: "object",
											properties: {
												productId: { type: "string" },
												quantity: { type: "integer" },
											},
											required: ["productId", "quantity"],
										},
									},
								},
								required: ["supplierId", "warehouseId", "items"],
							},
						},
					},
					required: ["orders"],
				},
				schema: createDraftsSchema,
				run: async ({ orders }) => {
					// Validate the whole plan before creating anything.
					const inPlan = new Set<string>();
					const plan = orders.map((order) => {
						const items = order.items.map((item) => {
							const key = `${order.warehouseId}:${item.productId}`;
							const candidate = candidateKeys.get(key);
							if (!candidate) {
								throw new Error(
									`Product ${item.productId} does not need restocking in warehouse ${order.warehouseId}.`,
								);
							}
							if (ordered.has(key) || inPlan.has(key)) {
								throw new Error(
									`${candidate.productName} is already ordered for ${candidate.warehouseName} in this run.`,
								);
							}
							inPlan.add(key);
							const option = supplierOptions
								.get(item.productId)
								?.find((entry) => entry.supplierId === order.supplierId);
							if (!option) {
								throw new Error(
									`Supplier ${order.supplierId} does not supply ${candidate.productName}.`,
								);
							}
							const maxQuantity = Math.ceil(
								candidate.neededQuantity * MAX_QUANTITY_FACTOR,
							);
							if (item.quantity > maxQuantity) {
								throw new Error(
									`Quantity ${item.quantity} for ${candidate.productName} exceeds the limit of ${maxQuantity} (1.5x needed).`,
								);
							}
							return {
								productId: item.productId,
								quantity: item.quantity,
								unitPrice: option.unitPrice,
							};
						});
						return { ...order, items };
					});

					const created = [];
					for (const order of plan) {
						const po = await purchaseOrderService.createPurchaseOrder(
							{
								supplierId: order.supplierId,
								warehouseId: order.warehouseId,
								items: order.items,
								notes:
									`Drafted by AI Restock Agent (run ${run.id}). ${order.reason ?? ""}`.trim(),
							},
							{ userId: user.userId, role: user.role } as RequestUser,
						);
						createdPoIds.push(po.id);
						for (const item of order.items) {
							ordered.add(`${order.warehouseId}:${item.productId}`);
						}
						// Saved right away: a later failure must not hide these orders.
						await prisma.agentRun.update({
							where: { id: run.id },
							data: { createdPoIds: { push: po.id } },
						});
						created.push({
							purchaseOrderId: po.id,
							poNumber: po.poNumber,
							totalAmount: Number(po.totalAmount),
							items: order.items.length,
						});
					}
					return {
						created,
						note: "Drafts created. A different user must approve them.",
					};
				},
			}),
		];

		const result = await runToolLoop({
			system: SYSTEM_PROMPT,
			userMessage: options.warehouseId
				? `Prepare restock purchase orders for warehouse ${options.warehouseId}.`
				: "Prepare restock purchase orders for all warehouses.",
			tools,
			// Two reads and a create per page, with room to correct a mistake.
			maxToolCalls: Math.min(40, 5 + pages * 3),
			onUsage: (total) => {
				usage = total;
			},
			onThought: (text) =>
				addStep({ kind: "THOUGHT", content: text }).then(() => undefined),
			onToolCall: async (entry) => {
				toolCalls++;
				await addStep({
					kind: entry.ok ? "TOOL_CALL" : "ERROR",
					toolName: entry.tool,
					input: entry.args,
					output: entry.ok
						? summariseOutput(entry.result)
						: { error: entry.error },
				});
			},
		});

		const total = await poTotal(createdPoIds);
		if (createdPoIds.length > 0) {
			await notifyApprovers(user.userId, createdPoIds.length, total, run.id);
		}

		return finish({
			status:
				createdPoIds.length > 0
					? AgentRunStatus.AWAITING_APPROVAL
					: AgentRunStatus.NO_ACTION,
			summary:
				result.finalText ||
				(createdPoIds.length > 0
					? `Drafted ${plural(createdPoIds.length, "purchase order")} totalling ${money(total)}.`
					: "The agent did not create any purchase orders."),
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : "Agent failed";
		await addStep({ kind: "ERROR", content: message }).catch(() => undefined);

		// Orders drafted before the failure are real and still need approval.
		if (createdPoIds.length > 0) {
			const total = await poTotal(createdPoIds).catch(() => 0);
			await notifyApprovers(user.userId, createdPoIds.length, total, run.id);
			return finish({
				status: AgentRunStatus.AWAITING_APPROVAL,
				summary: `Drafted ${plural(createdPoIds.length, "purchase order")} totalling ${money(total)}, then the AI stopped responding. Review the drafts. Other products may still need ordering.`,
				error: message,
			});
		}
		return finish({
			status: AgentRunStatus.FALLBACK,
			summary: `The AI did not respond, so no orders were created. ${fallbackSummary(proposals, unsourced)}`,
			error: message,
		});
	}
};

const summariseOutput = (value: unknown) => {
	const text = JSON.stringify(value ?? null);
	if (text.length <= 20000) return value as Prisma.InputJsonValue;
	return { truncated: true, preview: text.slice(0, 20000) };
};

const poTotal = async (ids: string[]) => {
	if (ids.length === 0) return 0;
	const aggregate = await prisma.purchaseOrder.aggregate({
		where: { id: { in: ids } },
		_sum: { totalAmount: true },
	});
	return Number(aggregate._sum.totalAmount ?? 0);
};

const fallbackSummary = (proposals: Proposal[], unsourced: string[]) => {
	if (proposals.length === 0 && unsourced.length === 0) {
		return "No restock suggestions.";
	}
	const total = proposals.reduce((sum, proposal) => sum + proposal.total, 0);
	const parts = [
		`Suggested ${plural(proposals.length, "purchase order")} totalling ${money(total)}, using the best-scored supplier for each product. Review them and create the orders you want.`,
	];
	if (unsourced.length > 0) {
		parts.push(`No active supplier for: ${unsourced.join(", ")}.`);
	}
	return parts.join(" ");
};

const notifyApprovers = async (
	creatorId: string,
	count: number,
	total: number,
	runId: string,
) => {
	const approvers = await prisma.user.findMany({
		where: {
			status: UserStatus.ACTIVE,
			role: { in: [UserRole.ADMIN, UserRole.PURCHASE_MANAGER] },
			id: { not: creatorId },
		},
		select: { id: true },
	});
	await notifyUsers({
		userIds: approvers.map((approver) => approver.id),
		type: NotificationType.PURCHASE,
		title: "AI Restock Agent drafted purchase orders",
		message: `${plural(count, "draft purchase order")} totalling ${money(total)} are waiting for your approval.`,
		data: { agentRunId: runId },
	}).catch((error) => console.error("Restock notification failed:", error));
};

const finishRun = (
	id: string,
	data: {
		status: AgentRunStatus;
		summary: string;
		proposals?: Prisma.InputJsonValue;
		usage?: TokenUsage;
		toolCalls?: number;
		error?: string;
	},
) =>
	prisma.agentRun.update({
		where: { id },
		data: {
			status: data.status,
			summary: data.summary,
			proposals: data.proposals,
			...data.usage,
			...(data.toolCalls === undefined ? {} : { toolCalls: data.toolCalls }),
			error: data.error ?? null,
			finishedAt: new Date(),
		},
		include: { steps: { orderBy: { index: "asc" } } },
	});

/** Scheduled morning run, acting as the first active Admin. */
export const runScheduledRestock = async () => {
	if (!isLlmConfigured()) return null;
	const admin = await prisma.user.findFirst({
		where: { role: UserRole.ADMIN, status: UserStatus.ACTIVE },
		orderBy: { createdAt: "asc" },
		select: { id: true, role: true },
	});
	if (!admin) return null;
	const actor = { userId: admin.id, role: admin.role };
	const options = { trigger: AgentTrigger.SCHEDULED };
	return executeRun(await createRun(actor, options), actor, options);
};

const listRuns = async (query: {
	page?: number;
	limit?: number;
	status?: AgentRunStatus;
}) => {
	const { page, limit, skip } = getPagination(query);
	const where = query.status ? { status: query.status } : {};
	const [data, total] = await Promise.all([
		prisma.agentRun.findMany({
			where,
			orderBy: { startedAt: "desc" },
			skip,
			take: limit,
		}),
		prisma.agentRun.count({ where }),
	]);
	return { data, meta: buildMeta(page, limit, total) };
};

const getRun = async (id: string) => {
	const run = await prisma.agentRun.findUnique({
		where: { id },
		include: { steps: { orderBy: { index: "asc" } } },
	});
	if (!run) throw new AppError(httpStatus.NOT_FOUND, "Agent run not found");

	const purchaseOrders = run.createdPoIds.length
		? await prisma.purchaseOrder.findMany({
				where: { id: { in: run.createdPoIds } },
				select: {
					id: true,
					poNumber: true,
					status: true,
					totalAmount: true,
					supplier: { select: { companyName: true } },
					warehouse: { select: { name: true } },
				},
			})
		: [];

	return { ...run, purchaseOrders };
};

const getSuggestions = async (warehouseId?: string) => {
	const candidates = await getRestockCandidates(warehouseId);
	const options = await rankSupplierOptions(
		Array.from(new Set(candidates.map((candidate) => candidate.productId))),
	);
	return { candidates, ...buildDeterministicProposals(candidates, options) };
};

export const restockService = {
	runRestockAgent,
	listRuns,
	getRun,
	getSuggestions,
};
