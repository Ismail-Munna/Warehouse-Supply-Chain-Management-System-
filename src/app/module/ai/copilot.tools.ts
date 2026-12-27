import * as z from "zod";
import type { Prisma } from "../../../generated/prisma/client.js";
import {
	AnomalyStatus,
	InvoiceStatus,
	PurchaseOrderStatus,
	SalesOrderStatus,
	ShipmentStatus,
	UserRole,
} from "../../../generated/prisma/enums.js";
import { chart, records } from "../../ai/blocks.js";
import { type AiTool, defineTool } from "../../ai/llm.js";
import {
	getSupplierPerformance,
	rankSupplierOptions,
} from "../../ai/supplierScores.js";
import { prisma } from "../../lib/prisma.js";
import type { RequestUser } from "../../middleware/checkAuth.js";
import { dhakaDate, dhakaDayEnd, dhakaDayStart } from "../../utils/dhaka.js";
import { availableQuantity } from "../../utils/inventory.js";
import { getWarehouseScopeIds } from "../../utils/warehouseScope.js";
import { getTasks } from "../dashboard/tasks.service.js";
import {
	type ForecastRow,
	forecastService,
} from "../forecasts/forecast.service.js";
import { anomalyScope } from "./anomaly.service.js";

const DAY_MS = 24 * 60 * 60 * 1000;

const COST_ROLES: UserRole[] = [UserRole.ADMIN, UserRole.PURCHASE_MANAGER];
const canSeeSales = (user: RequestUser) =>
	user.role === UserRole.ADMIN || user.role === UserRole.SALES_OFFICER;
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

const day = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/)
	.optional();
const shortDate = (date: Date | null | undefined) =>
	date ? dhakaDate(date) : null;
const taka = (value: unknown) => Number(Number(value ?? 0).toFixed(2));
const listStatuses = (names: Record<string, string>) => ({
	type: "array",
	items: { type: "string", enum: Object.values(names) },
});

export const buildTools = (user: RequestUser) => {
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
								product: { select: { name: true, sku: true } },
								warehouse: { select: { name: true } },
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
						const key = `${level.warehouseId}:${level.productId}`;
						const entry = totals.get(key);
						if (entry) entry.reorderLevel = level.reorderLevel;
						// Sold out completely: there is no stock row left, only the level.
						else
							totals.set(key, {
								product: `${level.product.name} (${level.product.sku})`,
								productId: level.productId,
								warehouse: level.warehouse.name,
								warehouseId: level.warehouseId,
								onHand: 0,
								reserved: 0,
								damaged: 0,
								available: 0,
								reorderLevel: level.reorderLevel,
							});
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
				block: (result, { lowStockOnly }) =>
					records(
						"products",
						lowStockOnly ? "Below reorder level" : "Stock levels",
						(result.rows as Array<Record<string, string | number>>).map(
							(row) => ({
								id: String(row.productId),
								title: String(row.product),
								detail: `${row.available} available, reorder at ${row.reorderLevel}, ${row.warehouse}`,
							}),
						),
						result.count,
					),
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
					from: day,
					to: day,
					warehouseId: optionalUuid,
					productId: optionalUuid,
				}),
				run: async ({ from, to, warehouseId, productId }) => {
					const ids = await resolveWarehouses(user, warehouseId);
					const end = to ? dhakaDayEnd(to) : new Date();
					const start = dhakaDayStart(
						from ?? dhakaDate(new Date(end.getTime() - 29 * DAY_MS)),
					);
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
							salesOrder: { select: { createdAt: true } },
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
					const days = new Map<string, number>();
					for (
						let at = start.getTime();
						at <= end.getTime() && days.size < 92;
						at += DAY_MS
					) {
						days.set(dhakaDate(new Date(at)), 0);
					}
					for (const item of items) {
						const soldOn = dhakaDate(item.salesOrder.createdAt);
						if (days.has(soldOn)) {
							days.set(
								soldOn,
								taka(
									(days.get(soldOn) ?? 0) +
										item.quantity * Number(item.unitPrice),
								),
							);
						}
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
						from: dhakaDate(start),
						to: dhakaDate(end),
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
						revenueByDay: Object.fromEntries(days),
					};
				},
				block: (result) =>
					chart(
						"Sales per day",
						"line",
						"BDT",
						Object.entries(result.revenueByDay as Record<string, number>).map(
							([label, value]) => ({ label, value }),
						),
					),
			}),
		},
		{
			roles: [UserRole.ADMIN, UserRole.PURCHASE_MANAGER],
			tool: defineTool({
				name: "get_restock_forecast",
				description:
					"Expected sales for the next 30 days and suggested order quantity per product and warehouse, with the method, confidence, days of stock left and supplier lead time.",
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
				block: (result: ForecastRow[], { productId }) =>
					productId && result[0]
						? chart(
								`${result[0].productName}: units sold per week`,
								"bar",
								"units",
								result[0].recentWeeks.map((value, index, all) => ({
									label:
										index === all.length - 1
											? "Last week"
											: `${all.length - index} weeks ago`,
									value,
								})),
							)
						: chart(
								"Suggested order quantity",
								"bar",
								"units",
								result
									.filter((row) => row.suggestedOrder)
									.slice(0, 8)
									.map((row) => ({
										label: `${row.productName}, ${row.warehouseCode}`,
										value: row.suggestedOrder ?? 0,
									})),
							),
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
					await resolveWarehouses(user, warehouseId);
					const rows = await prisma.anomaly.findMany({
						where: {
							AND: [
								await anomalyScope(user),
								{ status: status ?? AnomalyStatus.OPEN },
								warehouseId ? { warehouseId } : {},
							],
						},
						orderBy: { detectedAt: "desc" },
						take: 20,
						select: {
							id: true,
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
				block: (result: Array<Record<string, string | number>>) =>
					records(
						"anomalies",
						"Anomalies",
						result.map((row) => ({
							id: String(row.id),
							title: String(row.title),
							detail: row.valueAtStake
								? `BDT ${Number(row.valueAtStake).toLocaleString("en")} at stake`
								: undefined,
							status: String(row.severity),
						})),
					),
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
							id: true,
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
						id: order.id,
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
				block: (result: Array<Record<string, string | null>>) =>
					records(
						"purchase-orders",
						"Open purchase orders",
						result.map((row) => ({
							id: String(row.id),
							title: String(row.poNumber),
							detail: [
								row.supplier,
								row.expectedDate && `expected ${row.expectedDate}`,
							]
								.filter(Boolean)
								.join(", "),
							status: String(row.status),
						})),
					),
			}),
		},
		{
			roles: [
				UserRole.ADMIN,
				UserRole.SALES_OFFICER,
				UserRole.WAREHOUSE_MANAGER,
				UserRole.WAREHOUSE_STAFF,
			],
			tool: defineTool({
				name: "get_sales_orders",
				description:
					"Sales orders with customer, warehouse, items and picking progress, oldest first. Filter by status or order number. CONFIRMED orders are waiting to be picked, PICKING are being picked, PACKED are waiting for dispatch.",
				parameters: {
					type: "object",
					properties: {
						statuses: listStatuses(SalesOrderStatus),
						orderNumber: { type: "string" },
						customer: { type: "string" },
						warehouseId: { type: "string" },
						limit: { type: "integer" },
					},
				},
				schema: z.object({
					statuses: z.array(z.enum(SalesOrderStatus)).max(8).optional(),
					orderNumber: z.string().max(100).optional(),
					customer: z.string().max(100).optional(),
					warehouseId: optionalUuid,
					limit: z.number().int().min(1).max(30).optional(),
				}),
				run: async ({
					statuses,
					orderNumber,
					customer,
					warehouseId,
					limit,
				}) => {
					const ids = await resolveWarehouses(user, warehouseId);
					const where = {
						...warehouseFilter(ids),
						...(statuses?.length ? { status: { in: statuses } } : {}),
						...(orderNumber
							? {
									orderNumber: {
										contains: orderNumber,
										mode: "insensitive" as const,
									},
								}
							: {}),
						...(customer
							? {
									customer: {
										name: {
											contains: customer,
											mode: "insensitive" as const,
										},
									},
								}
							: {}),
					};
					const [total, orders] = await Promise.all([
						prisma.salesOrder.count({ where }),
						prisma.salesOrder.findMany({
							where,
							orderBy: { createdAt: "asc" },
							take: limit ?? 15,
							select: {
								id: true,
								orderNumber: true,
								status: true,
								totalAmount: true,
								createdAt: true,
								customer: { select: { name: true } },
								warehouse: { select: { name: true } },
								items: {
									select: {
										quantity: true,
										pickedQuantity: true,
										product: { select: { name: true } },
									},
								},
							},
						}),
					]);
					return {
						total,
						orders: orders.map((order) => ({
							id: order.id,
							orderNumber: order.orderNumber,
							status: order.status,
							customer: order.customer.name,
							warehouse: order.warehouse.name,
							createdOn: shortDate(order.createdAt),
							...(canSeeSales(user)
								? { totalBDT: taka(order.totalAmount) }
								: {}),
							items: order.items.map((item) => ({
								product: item.product.name,
								ordered: item.quantity,
								picked: item.pickedQuantity,
							})),
						})),
					};
				},
				block: (result) =>
					records(
						"sales-orders",
						"Sales orders",
						(result.orders as Array<Record<string, string>>).map((row) => ({
							id: row.id,
							title: row.orderNumber,
							detail: `${row.customer}, ${row.createdOn}`,
							status: row.status,
						})),
						result.total,
					),
			}),
		},
		{
			roles: [
				UserRole.ADMIN,
				UserRole.SALES_OFFICER,
				UserRole.WAREHOUSE_MANAGER,
			],
			tool: defineTool({
				name: "get_shipments",
				description:
					"Deliveries with status, driver, customer, failure reason and new delivery date, newest first. By default only those still under way or failed.",
				parameters: {
					type: "object",
					properties: {
						statuses: listStatuses(ShipmentStatus),
						search: {
							type: "string",
							description: "Shipment number, order number or customer.",
						},
						warehouseId: { type: "string" },
					},
				},
				schema: z.object({
					statuses: z.array(z.enum(ShipmentStatus)).max(8).optional(),
					search: z.string().max(100).optional(),
					warehouseId: optionalUuid,
				}),
				run: async ({ statuses, search, warehouseId }) => {
					const ids = await resolveWarehouses(user, warehouseId);
					const text = { contains: search, mode: "insensitive" as const };
					const where: Prisma.ShipmentWhereInput = {
						salesOrder: warehouseFilter(ids),
						...(statuses?.length
							? { status: { in: statuses } }
							: search
								? {}
								: {
										status: {
											notIn: [
												ShipmentStatus.DELIVERED,
												ShipmentStatus.RETURNED,
												ShipmentStatus.CANCELLED,
											],
										},
									}),
						...(search
							? {
									OR: [
										{ shipmentNumber: text },
										{ salesOrder: { orderNumber: text } },
										{ salesOrder: { customer: { name: text } } },
									],
								}
							: {}),
					};
					const [total, shipments] = await Promise.all([
						prisma.shipment.count({ where }),
						prisma.shipment.findMany({
							where,
							orderBy: { createdAt: "desc" },
							take: 20,
							select: {
								id: true,
								shipmentNumber: true,
								status: true,
								dispatchedAt: true,
								deliveredAt: true,
								failureReason: true,
								rescheduledFor: true,
								driver: { select: { name: true } },
								salesOrder: {
									select: {
										orderNumber: true,
										customer: { select: { name: true } },
									},
								},
							},
						}),
					]);
					return {
						total,
						shipments: shipments.map((row) => ({
							id: row.id,
							shipmentNumber: row.shipmentNumber,
							orderNumber: row.salesOrder.orderNumber,
							customer: row.salesOrder.customer.name,
							status: row.status,
							driver: row.driver?.name ?? null,
							dispatchedOn: shortDate(row.dispatchedAt),
							deliveredOn: shortDate(row.deliveredAt),
							failureReason: row.failureReason,
							rescheduledFor: shortDate(row.rescheduledFor),
						})),
					};
				},
				block: (result) =>
					records(
						"shipments",
						"Deliveries",
						(result.shipments as Array<Record<string, string | null>>).map(
							(row) => ({
								id: String(row.id),
								title: String(row.shipmentNumber),
								detail: [row.customer, row.driver].filter(Boolean).join(", "),
								status: String(row.status),
							}),
						),
						result.total,
					),
			}),
		},
		{
			roles: [UserRole.ADMIN, UserRole.SALES_OFFICER],
			tool: defineTool({
				name: "get_invoices",
				description:
					"Customer invoices with total, paid and remaining amounts and due date, earliest due first. By default only unpaid ones. Set overdueOnly for invoices past their due date.",
				parameters: {
					type: "object",
					properties: {
						statuses: listStatuses(InvoiceStatus),
						overdueOnly: { type: "boolean" },
						customer: { type: "string" },
					},
				},
				schema: z.object({
					statuses: z.array(z.enum(InvoiceStatus)).max(4).optional(),
					overdueOnly: z.boolean().optional(),
					customer: z.string().max(100).optional(),
				}),
				run: async ({ statuses, overdueOnly, customer }) => {
					const today = new Date(`${dhakaDate()}T00:00:00Z`);
					const where = {
						status: {
							in: statuses?.length
								? statuses
								: [InvoiceStatus.UNPAID, InvoiceStatus.PARTIALLY_PAID],
						},
						...(overdueOnly ? { dueDate: { lt: today } } : {}),
						...(customer
							? {
									customer: {
										name: {
											contains: customer,
											mode: "insensitive" as const,
										},
									},
								}
							: {}),
					};
					const [sums, invoices] = await Promise.all([
						prisma.invoice.aggregate({
							where,
							_count: { _all: true },
							_sum: { totalAmount: true, paidAmount: true },
						}),
						prisma.invoice.findMany({
							where,
							orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }],
							take: 20,
							select: {
								id: true,
								invoiceNumber: true,
								status: true,
								totalAmount: true,
								paidAmount: true,
								dueDate: true,
								customer: { select: { name: true } },
							},
						}),
					]);
					return {
						total: sums._count._all,
						remainingBDT: taka(
							Number(sums._sum.totalAmount ?? 0) -
								Number(sums._sum.paidAmount ?? 0),
						),
						invoices: invoices.map((row) => ({
							id: row.id,
							invoiceNumber: row.invoiceNumber,
							customer: row.customer.name,
							status: row.status,
							totalBDT: taka(row.totalAmount),
							remainingBDT: taka(
								Number(row.totalAmount) - Number(row.paidAmount),
							),
							dueDate: row.dueDate?.toISOString().slice(0, 10) ?? null,
							overdue: Boolean(row.dueDate && row.dueDate < today),
						})),
					};
				},
				block: (result) =>
					records(
						"invoices",
						"Invoices",
						(result.invoices as Array<Record<string, string | number>>).map(
							(row) => ({
								id: String(row.id),
								title: String(row.invoiceNumber),
								detail: `${row.customer}, BDT ${Number(row.remainingBDT).toLocaleString("en")} left`,
								status: row.overdue ? "OVERDUE" : String(row.status),
							}),
						),
						result.total,
					),
			}),
		},
		{
			roles: "all",
			tool: defineTool({
				name: "get_my_tasks",
				description:
					"What the user should do next: records waiting for this user's role, most urgent first. Use for questions such as 'what needs my attention?'.",
				parameters: { type: "object", properties: {} },
				schema: z.object({}).passthrough(),
				run: async () => {
					const { total, counts, tasks } = await getTasks(user);
					return { total, counts, tasks: tasks.slice(0, 15) };
				},
			}),
		},
		{
			roles: [UserRole.ADMIN, UserRole.PURCHASE_MANAGER],
			tool: defineTool({
				name: "suggest_purchase_order",
				description:
					"Prepare a purchase order for one product and warehouse with the best supplier. Nothing is saved: the user gets a button that opens the filled-in form. Quantity defaults to the suggested order.",
				parameters: {
					type: "object",
					properties: {
						productId: { type: "string" },
						warehouseId: { type: "string" },
						quantity: { type: "integer" },
					},
					required: ["productId", "warehouseId"],
				},
				schema: z.object({
					productId: z.string().uuid(),
					warehouseId: z.string().uuid(),
					quantity: z.number().int().positive().max(1000000).optional(),
				}),
				run: async ({ productId, warehouseId, quantity }) => {
					const [forecasts, options] = await Promise.all([
						forecastService.computeForecasts({ productId, warehouseId }),
						rankSupplierOptions([productId]),
					]);
					const row = forecasts[0];
					if (!row) throw new Error("Product or warehouse not found.");
					const best = options.get(productId)?.[0];
					if (!best) {
						throw new Error(`No active supplier sells ${row.productName}.`);
					}
					const units = quantity ?? row.suggestedOrder ?? 0;
					if (units < 1) {
						throw new Error(
							`${row.productName} does not need restocking now. Ask the user for a quantity if they still want to order.`,
						);
					}
					return {
						product: row.productName,
						warehouse: row.warehouseName,
						supplier: best.supplierName,
						quantity: units,
						unitPriceBDT: best.unitPrice,
						totalBDT: taka(units * best.unitPrice),
						leadTimeDays: row.leadTimeDays,
						saved: false,
						supplierId: best.supplierId,
						otherSuppliers: (options.get(productId) ?? [])
							.slice(1, 3)
							.map(({ supplierName, unitPrice, score }) => ({
								supplierName,
								unitPrice,
								score,
							})),
					};
				},
				block: (result, { productId, warehouseId }) => ({
					type: "draft-order",
					title: "Suggested purchase order",
					supplierId: result.supplierId,
					supplierName: result.supplier,
					warehouseId,
					warehouseName: result.warehouse,
					items: [
						{
							productId,
							productName: result.product,
							quantity: result.quantity,
							unitPrice: result.unitPriceBDT,
						},
					],
					total: result.totalBDT,
				}),
			}),
		},
	];

	return tools
		.filter((entry) => entry.roles === "all" || entry.roles.includes(user.role))
		.map((entry) => entry.tool);
};
