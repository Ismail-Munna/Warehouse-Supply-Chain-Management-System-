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
} from "../../ai/llm.js";
import {
	rankSupplierOptions,
	type SupplierOption,
} from "../../ai/supplierScores.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import type { RequestUser } from "../../middleware/checkAuth.js";
import { notifyUsers } from "../../utils/notifications.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import { forecastService } from "../forecasts/forecast.service.js";
import { purchaseOrderService } from "../purchase-orders/purchaseOrder.service.js";

const MAX_TOOL_CALLS = 8;
const MAX_QUANTITY_FACTOR = 1.5;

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
	const { data: forecasts } = await forecastService.listForecasts({
		page: 1,
		limit: 100000,
		warehouseId,
	});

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
1. Call get_restock_candidates to see which products need stock and how much (neededQuantity is already net of available, incoming and existing drafts).
2. Call compare_suppliers for those products. Prefer the best overall score, but you may pick a slightly more expensive supplier when it is clearly faster or more reliable for a low-stock item. Explain such choices.
3. Optionally call get_open_purchase_orders to double-check for duplicates.
4. Group items per supplier and warehouse, then call create_draft_purchase_orders ONCE with all orders.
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
	const running = await prisma.agentRun.findFirst({
		where: {
			status: AgentRunStatus.RUNNING,
			startedAt: { gte: new Date(Date.now() - 10 * 60 * 1000) },
		},
		select: { id: true },
	});
	if (running) {
		throw new AppError(
			httpStatus.CONFLICT,
			"A Restock Agent run is already in progress. Try again in a few minutes.",
		);
	}
};

const runRestockAgent = async (
	user: Pick<RequestUser, "userId" | "role">,
	options: { warehouseId?: string; trigger?: AgentTrigger } = {},
) => {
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

	let stepIndex = 0;
	const addStep = (data: {
		kind: string;
		toolName?: string;
		content?: string;
		input?: unknown;
		output?: unknown;
	}) =>
		prisma.agentStep.create({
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

	try {
		// Deterministic baseline, always computed.
		const candidates = await getRestockCandidates(options.warehouseId);
		const supplierOptions = await rankSupplierOptions(
			Array.from(new Set(candidates.map((candidate) => candidate.productId))),
		);
		const { proposals, unsourced } = buildDeterministicProposals(
			candidates,
			supplierOptions,
		);
		const proposalsJson = {
			proposals,
			unsourced,
		} as unknown as Prisma.InputJsonValue;

		if (candidates.length === 0) {
			return finishRun(run.id, {
				status: AgentRunStatus.NO_ACTION,
				summary:
					"No new purchase orders are needed: available stock, incoming deliveries and existing draft orders already cover forecast demand and reorder levels.",
				proposals: proposalsJson,
			});
		}

		if (!isLlmConfigured()) {
			await addStep({
				kind: "ERROR",
				content: "LLM not configured; returned deterministic suggestions.",
			});
			return finishRun(run.id, {
				status: AgentRunStatus.FALLBACK,
				summary: fallbackSummary(proposals, unsourced),
				proposals: proposalsJson,
			});
		}

		const candidateKeys = new Map(
			candidates.map((candidate) => [
				`${candidate.warehouseId}:${candidate.productId}`,
				candidate,
			]),
		);
		const createdPoIds: string[] = [];
		let draftsCreated = false;

		const tools = [
			defineTool({
				name: "get_restock_candidates",
				description:
					"List products that need restocking with forecast, available, incoming, reorder level and neededQuantity.",
				parameters: {
					type: "object",
					properties: {},
					additionalProperties: false,
				},
				schema: z.object({}).passthrough(),
				run: async () => candidates,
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
						options: supplierOptions.get(productId) ?? [],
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
					"Create DRAFT purchase orders (one per supplier and warehouse). Call once. Prices come from the supplier price list. Drafts still need approval by another user.",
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
					if (draftsCreated) {
						throw new Error(
							"Draft purchase orders were already created in this run.",
						);
					}

					// Validate the whole plan before creating anything.
					const plan = orders.map((order) => {
						const items = order.items.map((item) => {
							const candidate = candidateKeys.get(
								`${order.warehouseId}:${item.productId}`,
							);
							if (!candidate) {
								throw new Error(
									`Product ${item.productId} does not need restocking in warehouse ${order.warehouseId}.`,
								);
							}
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
						const productIds = items.map((item) => item.productId);
						if (new Set(productIds).size !== productIds.length) {
							throw new Error("A product appears twice in the same order.");
						}
						return { ...order, items };
					});

					draftsCreated = true;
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
			maxToolCalls: MAX_TOOL_CALLS,
			onThought: (text) =>
				addStep({ kind: "THOUGHT", content: text }).then(() => undefined),
			onToolCall: async (entry) => {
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

		await prisma.agentRun.update({
			where: { id: run.id },
			data: { toolCalls: result.trace.length },
		});

		const total = await poTotal(createdPoIds);
		if (createdPoIds.length > 0) {
			await notifyApprovers(user.userId, createdPoIds.length, total, run.id);
		}

		return finishRun(run.id, {
			status:
				createdPoIds.length > 0
					? AgentRunStatus.AWAITING_APPROVAL
					: AgentRunStatus.NO_ACTION,
			summary:
				result.finalText ||
				(createdPoIds.length > 0
					? `Drafted ${createdPoIds.length} purchase order(s) totalling BDT ${total}.`
					: "The agent did not create any purchase orders."),
			proposals: proposalsJson,
			createdPoIds,
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : "Agent failed";
		await addStep({ kind: "ERROR", content: message }).catch(() => undefined);

		// LLM or network failure: fall back to deterministic suggestions.
		const current = await prisma.agentRun.findUnique({
			where: { id: run.id },
			select: { createdPoIds: true },
		});
		const candidates = await getRestockCandidates(options.warehouseId).catch(
			() => [],
		);
		const supplierOptions = await rankSupplierOptions(
			candidates.map((candidate) => candidate.productId),
		).catch(() => new Map());
		const { proposals, unsourced } = buildDeterministicProposals(
			candidates,
			supplierOptions,
		);
		return finishRun(run.id, {
			status:
				current && current.createdPoIds.length > 0
					? AgentRunStatus.AWAITING_APPROVAL
					: AgentRunStatus.FALLBACK,
			summary: `AI agent was unavailable (${message}). ${fallbackSummary(proposals, unsourced)}`,
			proposals: { proposals, unsourced } as unknown as Prisma.InputJsonValue,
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
		`Suggested ${proposals.length} purchase order(s) totalling BDT ${total.toFixed(2)}, using the best-scored supplier for each product. No orders were created; review the suggestions and create POs manually.`,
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
		message: `${count} draft purchase order(s) totalling BDT ${total.toFixed(2)} are waiting for your approval.`,
		data: { agentRunId: runId },
	}).catch((error) => console.error("Restock notification failed:", error));
};

const finishRun = (
	id: string,
	data: {
		status: AgentRunStatus;
		summary: string;
		proposals?: Prisma.InputJsonValue;
		createdPoIds?: string[];
		error?: string;
	},
) =>
	prisma.agentRun.update({
		where: { id },
		data: {
			status: data.status,
			summary: data.summary,
			proposals: data.proposals,
			...(data.createdPoIds ? { createdPoIds: data.createdPoIds } : {}),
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
	return runRestockAgent(
		{ userId: admin.id, role: admin.role },
		{ trigger: AgentTrigger.SCHEDULED },
	);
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
