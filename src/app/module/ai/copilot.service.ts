import type { BaseMessage } from "@langchain/core/messages";
import httpStatus from "http-status";
import * as z from "zod";
import type { Prisma } from "../../../generated/prisma/client.js";
import {
	AnomalyStatus,
	CopilotRole,
	PurchaseOrderStatus,
	SalesOrderStatus,
	UserRole,
} from "../../../generated/prisma/enums.js";
import {
	AIMessage,
	type AiTool,
	assertLlmConfigured,
	defineTool,
	HumanMessage,
	runToolLoop,
} from "../../ai/llm.js";
import { getSupplierPerformance } from "../../ai/supplierScores.js";
import { AppError } from "../../errors/AppError.js";
import { prisma } from "../../lib/prisma.js";
import type { RequestUser } from "../../middleware/checkAuth.js";
import { availableQuantity } from "../../utils/inventory.js";
import { buildMeta, getPagination } from "../../utils/pagination.js";
import { getWarehouseScopeIds } from "../../utils/warehouseScope.js";
import { forecastService } from "../forecasts/forecast.service.js";

const MAX_TOOL_CALLS = 6;
const HISTORY_MESSAGES = 12;
const DAY_MS = 24 * 60 * 60 * 1000;

const COST_ROLES: UserRole[] = [UserRole.ADMIN, UserRole.PURCHASE_MANAGER];
const canSeeCost = (user: RequestUser) => COST_ROLES.includes(user.role);

/**
 * Resolves the warehouses a tool may read. Warehouse-scoped roles are limited
 * to their assignments; asking for any other warehouse is refused.
 */
const resolveWarehouses = async (user: RequestUser, requested?: string) => {
	const scope = await getWarehouseScopeIds(user);
	if (requested) {
		if (scope !== null && !scope.includes(requested)) {
			throw new Error("You do not have access to that warehouse.");
		}
		return [requested];
	}
	return scope; // null = all warehouses
};

const warehouseFilter = (ids: string[] | null) =>
	ids === null ? {} : { warehouseId: { in: ids } };

const optionalUuid = z.string().uuid().optional();

const buildTools = (user: RequestUser) => {
	const tools: Array<{ roles: UserRole[] | "all"; tool: AiTool<unknown> }> = [
		{
			roles: "all",
			tool: defineTool({
				name: "list_warehouses",
				description:
					"List warehouses the user can access, with id, code and city.",
				parameters: { type: "object", properties: {} },
				schema: z.object({}).passthrough(),
				run: async () => {
					const ids = await resolveWarehouses(user);
					return prisma.warehouse.findMany({
						where: ids === null ? { isActive: true } : { id: { in: ids } },
						select: { id: true, name: true, code: true, city: true },
					});
				},
			}),
		},
		{
			roles: "all",
			tool: defineTool({
				name: "search_products",
				description:
					"Find products by name, SKU or barcode. Returns id, SKU, name, category, unit, sale price and whether batches are tracked.",
				parameters: {
					type: "object",
					properties: { query: { type: "string" }, limit: { type: "integer" } },
					required: ["query"],
				},
				schema: z.object({
					query: z.string().min(1).max(100),
					limit: z.number().int().min(1).max(25).optional(),
				}),
				run: async ({ query, limit }) => {
					const products = await prisma.product.findMany({
						where: {
							OR: [
								{ name: { contains: query, mode: "insensitive" } },
								{ sku: { contains: query, mode: "insensitive" } },
								{ barcode: query },
							],
						},
						take: limit ?? 10,
						select: {
							id: true,
							sku: true,
							name: true,
							isActive: true,
							trackBatches: true,
							salePrice: true,
							costPrice: true,
							category: { select: { name: true } },
							unit: { select: { abbreviation: true } },
						},
					});
					return products.map(({ costPrice, ...product }) => ({
						...product,
						salePrice: Number(product.salePrice),
						...(canSeeCost(user)
							? { costPrice: costPrice ? Number(costPrice) : null }
							: {}),
						category: product.category.name,
						unit: product.unit.abbreviation,
					}));
				},
			}),
		},
		{
			roles: "all",
			tool: defineTool({
				name: "get_stock_levels",
				description:
					"Stock per product and warehouse: on hand, reserved, damaged, available (excludes expired) and reorder level. Filter by productId and/or warehouseId, or lowStockOnly.",
				parameters: {
					type: "object",
					properties: {
						productId: { type: "string" },
						warehouseId: { type: "string" },
						lowStockOnly: { type: "boolean" },
						limit: { type: "integer" },
					},
				},
				schema: z.object({
					productId: optionalUuid,
					warehouseId: optionalUuid,
					lowStockOnly: z.boolean().optional(),
					limit: z.number().int().min(1).max(50).optional(),
				}),
				run: async ({ productId, warehouseId, lowStockOnly, limit }) => {
					const ids = await resolveWarehouses(user, warehouseId);
					const [rows, levels] = await Promise.all([
						prisma.inventory.findMany({
							where: {
								...warehouseFilter(ids),
								...(productId ? { productId } : {}),
							},
							select: {
								productId: true,
								warehouseId: true,
								quantityOnHand: true,
								quantityReserved: true,
								quantityDamaged: true,
								batch: { select: { expiryDate: true } },
								product: { select: { name: true, sku: true } },
								warehouse: { select: { name: true } },
							},
						}),
						prisma.reorderLevel.findMany({
							where: {
								...warehouseFilter(ids),
								...(productId ? { productId } : {}),
							},
							select: {
								productId: true,
								warehouseId: true,
								reorderLevel: true,
								safetyStock: true,
							},
						}),
					]);

					const totals = new Map<
						string,
						Record<string, unknown> & {
							available: number;
							reorderLevel: number;
						}
					>();
					for (const row of rows) {
						const key = `${row.warehouseId}:${row.productId}`;
						const entry = totals.get(key) ?? {
							product: `${row.product.name} (${row.product.sku})`,
							productId: row.productId,
							warehouse: row.warehouse.name,
							warehouseId: row.warehouseId,
							onHand: 0,
							reserved: 0,
							damaged: 0,
							available: 0,
							reorderLevel: 0,
						};
						entry.onHand = (entry.onHand as number) + row.quantityOnHand;
						entry.reserved = (entry.reserved as number) + row.quantityReserved;
						entry.damaged = (entry.damaged as number) + row.quantityDamaged;
						entry.available += availableQuantity(
							row,
							row.batch?.expiryDate ?? null,
						);
						totals.set(key, entry);
					}
					for (const level of levels) {
						const entry = totals.get(`${level.warehouseId}:${level.productId}`);
						if (entry) entry.reorderLevel = level.reorderLevel;
					}

					let result = Array.from(totals.values());
					if (lowStockOnly) {
						result = result.filter(
							(entry) =>
								entry.reorderLevel > 0 && entry.available < entry.reorderLevel,
						);
					}
					result.sort((left, right) => left.available - right.available);
					return { count: result.length, rows: result.slice(0, limit ?? 25) };
				},
			}),
		},
		{
			roles: "all",
			tool: defineTool({
				name: "get_expiring_batches",
				description:
					"Batches with stock that expire within the given number of days (default 30), soonest first. Includes already-expired stock.",
				parameters: {
					type: "object",
					properties: {
						days: { type: "integer" },
						warehouseId: { type: "string" },
					},
				},
				schema: z.object({
					days: z.number().int().min(1).max(365).optional(),
					warehouseId: optionalUuid,
				}),
				run: async ({ days, warehouseId }) => {
					const ids = await resolveWarehouses(user, warehouseId);
					const until = new Date(Date.now() + (days ?? 30) * DAY_MS);
					const rows = await prisma.inventory.findMany({
						where: {
							...warehouseFilter(ids),
							quantityOnHand: { gt: 0 },
							batch: { expiryDate: { lte: until } },
						},
						select: {
							quantityOnHand: true,
							quantityReserved: true,
							warehouse: { select: { name: true } },
							product: { select: { name: true, sku: true } },
							batch: { select: { batchNumber: true, expiryDate: true } },
						},
						orderBy: { batch: { expiryDate: "asc" } },
						take: 50,
					});
					return rows.map((row) => ({
						product: `${row.product.name} (${row.product.sku})`,
						warehouse: row.warehouse.name,
						batch: row.batch?.batchNumber,
						expiryDate: row.batch?.expiryDate?.toISOString().slice(0, 10),
						expired: row.batch?.expiryDate
							? row.batch.expiryDate.getTime() < Date.now()
							: false,
						onHand: row.quantityOnHand,
						reserved: row.quantityReserved,
					}));
				},
			}),
		},
		{
			roles: [
				UserRole.ADMIN,
				UserRole.PURCHASE_MANAGER,
				UserRole.WAREHOUSE_MANAGER,
				UserRole.SALES_OFFICER,
			],
			tool: defineTool({
				name: "get_sales_summary",
				description:
					"Sales (confirmed through delivered, excluding cancelled/returned) between two dates: total orders, units and revenue, plus top products. Dates are YYYY-MM-DD; default is the last 30 days.",
				parameters: {
					type: "object",
					properties: {
						from: { type: "string" },
						to: { type: "string" },
						warehouseId: { type: "string" },
						productId: { type: "string" },
					},
				},
				schema: z.object({
					from: z
						.string()
						.regex(/^\d{4}-\d{2}-\d{2}$/)
						.optional(),
					to: z
						.string()
						.regex(/^\d{4}-\d{2}-\d{2}$/)
						.optional(),
					warehouseId: optionalUuid,
					productId: optionalUuid,
				}),
				run: async ({ from, to, warehouseId, productId }) => {
					const ids = await resolveWarehouses(user, warehouseId);
					const end = to ? new Date(`${to}T23:59:59.999Z`) : new Date();
					const start = from
						? new Date(`${from}T00:00:00Z`)
						: new Date(end.getTime() - 30 * DAY_MS);
					const items = await prisma.salesOrderItem.findMany({
						where: {
							...(productId ? { productId } : {}),
							salesOrder: {
								...warehouseFilter(ids),
								createdAt: { gte: start, lte: end },
								status: {
									in: [
										SalesOrderStatus.CONFIRMED,
										SalesOrderStatus.PICKING,
										SalesOrderStatus.PACKED,
										SalesOrderStatus.DISPATCHED,
										SalesOrderStatus.DELIVERED,
									],
								},
							},
						},
						select: {
							quantity: true,
							unitPrice: true,
							salesOrderId: true,
							product: { select: { name: true, sku: true } },
						},
					});
					const orders = new Set(items.map((item) => item.salesOrderId));
					const products = new Map<
						string,
						{ units: number; revenue: number }
					>();
					let units = 0;
					let revenue = 0;
					for (const item of items) {
						const lineRevenue = item.quantity * Number(item.unitPrice);
						units += item.quantity;
						revenue += lineRevenue;
						const key = `${item.product.name} (${item.product.sku})`;
						const entry = products.get(key) ?? { units: 0, revenue: 0 };
						entry.units += item.quantity;
						entry.revenue += lineRevenue;
						products.set(key, entry);
					}
					return {
						from: start.toISOString().slice(0, 10),
						to: end.toISOString().slice(0, 10),
						orders: orders.size,
						units,
						revenueBDT: Number(revenue.toFixed(2)),
						topProducts: Array.from(products.entries())
							.sort((left, right) => right[1].revenue - left[1].revenue)
							.slice(0, 10)
							.map(([product, value]) => ({
								product,
								units: value.units,
								revenueBDT: Number(value.revenue.toFixed(2)),
							})),
					};
				},
			}),
		},
		{
			roles: [UserRole.ADMIN, UserRole.PURCHASE_MANAGER],
			tool: defineTool({
				name: "get_restock_forecast",
				description:
					"Monthly demand forecast (average of the last 3 complete months) and suggested order quantity per product and warehouse.",
				parameters: {
					type: "object",
					properties: {
						warehouseId: { type: "string" },
						productId: { type: "string" },
					},
				},
				schema: z.object({
					warehouseId: optionalUuid,
					productId: optionalUuid,
				}),
				run: async ({ warehouseId, productId }) => {
					const { data } = await forecastService.listForecasts({
						page: 1,
						limit: 25,
						warehouseId,
						productId,
						sortBy: "suggestedOrder",
						sortOrder: "desc",
					});
					return data;
				},
			}),
		},
		{
			roles: [UserRole.ADMIN, UserRole.WAREHOUSE_MANAGER],
			tool: defineTool({
				name: "get_anomalies",
				description:
					"Detected stock anomalies (unexplained variance) with severity, value at stake and reasons.",
				parameters: {
					type: "object",
					properties: {
						status: {
							type: "string",
							enum: ["OPEN", "CONFIRMED", "FALSE_ALARM"],
						},
						warehouseId: { type: "string" },
					},
				},
				schema: z.object({
					status: z.enum(["OPEN", "CONFIRMED", "FALSE_ALARM"]).optional(),
					warehouseId: optionalUuid,
				}),
				run: async ({ status, warehouseId }) => {
					const ids = await resolveWarehouses(user, warehouseId);
					const rows = await prisma.anomaly.findMany({
						where: {
							status:
								(status as AnomalyStatus | undefined) ?? AnomalyStatus.OPEN,
							...(ids === null
								? {}
								: {
										OR: [{ warehouseId: { in: ids } }, { warehouseId: null }],
									}),
						},
						orderBy: { detectedAt: "desc" },
						take: 20,
						select: {
							title: true,
							type: true,
							severity: true,
							status: true,
							valueAtStake: true,
							reasons: true,
							detectedAt: true,
						},
					});
					return rows.map((row) => ({
						...row,
						valueAtStake: Number(row.valueAtStake),
					}));
				},
			}),
		},
		{
			roles: [UserRole.ADMIN, UserRole.PURCHASE_MANAGER],
			tool: defineTool({
				name: "get_supplier_scores",
				description:
					"Measured supplier performance over the last year: fill rate, damage rate, short rate, measured lead time, on-time rate and average rating.",
				parameters: { type: "object", properties: {} },
				schema: z.object({}).passthrough(),
				run: async () => Array.from((await getSupplierPerformance()).values()),
			}),
		},
		{
			roles: [
				UserRole.ADMIN,
				UserRole.PURCHASE_MANAGER,
				UserRole.WAREHOUSE_MANAGER,
				UserRole.WAREHOUSE_STAFF,
			],
			tool: defineTool({
				name: "get_open_purchase_orders",
				description:
					"Open purchase orders (draft to partially received) with supplier, warehouse, expected date and remaining quantities.",
				parameters: {
					type: "object",
					properties: {
						warehouseId: { type: "string" },
						productId: { type: "string" },
					},
				},
				schema: z.object({
					warehouseId: optionalUuid,
					productId: optionalUuid,
				}),
				run: async ({ warehouseId, productId }) => {
					const ids = await resolveWarehouses(user, warehouseId);
					const orders = await prisma.purchaseOrder.findMany({
						where: {
							...warehouseFilter(ids),
							status: {
								in: [
									PurchaseOrderStatus.DRAFT,
									PurchaseOrderStatus.APPROVED,
									PurchaseOrderStatus.SENT,
									PurchaseOrderStatus.PARTIALLY_RECEIVED,
								],
							},
							...(productId ? { items: { some: { productId } } } : {}),
						},
						take: 20,
						orderBy: { createdAt: "desc" },
						select: {
							poNumber: true,
							status: true,
							expectedDate: true,
							confirmedDeliveryDate: true,
							totalAmount: true,
							supplier: { select: { companyName: true } },
							warehouse: { select: { name: true } },
							items: {
								select: {
									quantity: true,
									acceptedQuantity: true,
									product: { select: { name: true } },
								},
							},
						},
					});
					return orders.map((order) => ({
						poNumber: order.poNumber,
						status: order.status,
						supplier: order.supplier.companyName,
						warehouse: order.warehouse.name,
						expectedDate:
							(order.confirmedDeliveryDate ?? order.expectedDate)
								?.toISOString()
								.slice(0, 10) ?? null,
						...(canSeeCost(user)
							? { totalAmountBDT: Number(order.totalAmount) }
							: {}),
						items: order.items.map((item) => ({
							product: item.product.name,
							ordered: item.quantity,
							remaining: item.quantity - item.acceptedQuantity,
						})),
					}));
				},
			}),
		},
	];

	return tools
		.filter((entry) => entry.roles === "all" || entry.roles.includes(user.role))
		.map((entry) => entry.tool);
};

const systemPrompt = (
	user: RequestUser,
	toolNames: string[],
) => `You are StockFlow Ops Copilot, an assistant for a warehouse and supply chain company in Bangladesh.
Today is ${new Date().toISOString().slice(0, 10)}. Times are Asia/Dhaka. Currency is BDT.
The user is ${user.name}, role ${user.role}.

Rules:
- Answer only from tool results. Never invent or estimate numbers. If the tools cannot answer, say so.
- You are read-only. You cannot create, edit, approve or delete anything; tell the user which screen to use instead.
- Available tools: ${toolNames.join(", ")}. If a question needs data you have no tool for (for example cost prices for this role), politely say it is not available to them.
- Resolve product or warehouse names to ids with search_products or list_warehouses before filtering.
- Describe anomalies as "unexplained variance"; never accuse a person.
- Answer in the user's language (English or Bangla). Be concise; use short bullet lists or a small table for multiple items.
- End with one line "Data used:" naming the tools you relied on.`;

const chat = async (
	user: RequestUser,
	payload: { message: string; conversationId?: string },
) => {
	assertLlmConfigured();

	let conversation = payload.conversationId
		? await prisma.copilotConversation.findFirst({
				where: { id: payload.conversationId, userId: user.userId },
			})
		: null;
	if (payload.conversationId && !conversation) {
		throw new AppError(httpStatus.NOT_FOUND, "Conversation not found");
	}

	const previous = conversation
		? await prisma.copilotMessage.findMany({
				where: { conversationId: conversation.id },
				orderBy: { createdAt: "desc" },
				take: HISTORY_MESSAGES,
			})
		: [];
	const history: BaseMessage[] = previous
		.reverse()
		.map((message) =>
			message.role === CopilotRole.USER
				? new HumanMessage(message.content)
				: new AIMessage(message.content),
		);

	const tools = buildTools(user);
	let result: Awaited<ReturnType<typeof runToolLoop>>;
	try {
		result = await runToolLoop({
			system: systemPrompt(
				user,
				tools.map((tool) => tool.name),
			),
			history,
			userMessage: payload.message,
			tools,
			maxToolCalls: MAX_TOOL_CALLS,
		});
	} catch (error) {
		throw new AppError(
			httpStatus.BAD_GATEWAY,
			`The AI service did not respond: ${error instanceof Error ? error.message : "unknown error"}`,
		);
	}

	const toolsUsed = result.trace.map((entry) => ({
		tool: entry.tool,
		args: entry.args,
		ok: entry.ok,
		...(entry.ok ? {} : { error: entry.error }),
	}));
	const answer =
		result.finalText ||
		"I could not produce an answer. Please rephrase your question.";

	if (!conversation) {
		conversation = await prisma.copilotConversation.create({
			data: { userId: user.userId, title: payload.message.slice(0, 120) },
		});
	}

	await prisma.$transaction([
		prisma.copilotMessage.create({
			data: {
				conversationId: conversation.id,
				role: CopilotRole.USER,
				content: payload.message,
			},
		}),
		prisma.copilotMessage.create({
			data: {
				conversationId: conversation.id,
				role: CopilotRole.ASSISTANT,
				content: answer,
				toolsUsed: toolsUsed as Prisma.InputJsonValue,
			},
		}),
		prisma.copilotConversation.update({
			where: { id: conversation.id },
			data: { updatedAt: new Date() },
		}),
	]);

	return { conversationId: conversation.id, answer, toolsUsed };
};

const listConversations = async (
	user: RequestUser,
	query: { page?: number; limit?: number },
) => {
	const { page, limit, skip } = getPagination(query);
	const where = { userId: user.userId };
	const [data, total] = await Promise.all([
		prisma.copilotConversation.findMany({
			where,
			orderBy: { updatedAt: "desc" },
			skip,
			take: limit,
		}),
		prisma.copilotConversation.count({ where }),
	]);
	return { data, meta: buildMeta(page, limit, total) };
};

const getConversation = async (user: RequestUser, id: string) => {
	const conversation = await prisma.copilotConversation.findFirst({
		where: { id, userId: user.userId },
		include: { messages: { orderBy: { createdAt: "asc" } } },
	});
	if (!conversation)
		throw new AppError(httpStatus.NOT_FOUND, "Conversation not found");
	return conversation;
};

export const copilotService = { chat, listConversations, getConversation };
