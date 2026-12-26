import {
	AnomalyStatus,
	GRNStatus,
	InvoiceStatus,
	PurchaseOrderStatus,
	SalesOrderStatus,
	ShipmentStatus,
	TransferStatus,
	UserRole,
} from "../../../generated/prisma/enums.js";
import { prisma } from "../../lib/prisma.js";
import type { RequestUser } from "../../middleware/checkAuth.js";
import { dhakaDate } from "../../utils/dhaka.js";
import { getWarehouseScopeIds } from "../../utils/warehouseScope.js";
import { anomalyScope } from "../ai/anomaly.service.js";

const PER_KIND = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

export type TaskKind =
	| "pick-order"
	| "dispatch-order"
	| "confirm-order"
	| "approve-purchase"
	| "send-purchase"
	| "chase-purchase"
	| "receive-purchase"
	| "confirm-delivery-date"
	| "review-receipt"
	| "approve-transfer"
	| "dispatch-transfer"
	| "receive-transfer"
	| "deliver"
	| "resolve-failed-delivery"
	| "review-anomaly"
	| "refund"
	| "collect-payment"
	| "pay-invoice"
	| "restock"
	| "expiring-stock";

/**
 * One thing the user can do next. It carries facts, not sentences, so the app
 * can write it in the user's language.
 */
export type Task = {
	kind: TaskKind;
	/** 1 = blocking someone or late, 2 = today's work, 3 = can wait. */
	priority: 1 | 2 | 3;
	id: string | null;
	reference: string | null;
	party: string | null;
	place: string | null;
	amount: number | null;
	count: number | null;
	done: number | null;
	since: Date | null;
	due: Date | null;
};

type Source = {
	kind: TaskKind;
	load: () => Promise<{ total: number; tasks: Task[] }>;
};

const task = (
	kind: TaskKind,
	priority: Task["priority"],
	data: Partial<Task>,
): Task => ({
	kind,
	priority,
	id: null,
	reference: null,
	party: null,
	place: null,
	amount: null,
	count: null,
	done: null,
	since: null,
	due: null,
	...data,
});

const oldest = { createdAt: "asc" } as const;

export const getTasks = async (user: RequestUser) => {
	const scope = await getWarehouseScopeIds(user);
	const here = scope === null ? {} : { warehouseId: { in: scope } };
	const today = new Date(`${dhakaDate()}T00:00:00Z`);
	const is = (...roles: UserRole[]) => roles.includes(user.role);
	const {
		ADMIN,
		PURCHASE_MANAGER,
		WAREHOUSE_MANAGER,
		WAREHOUSE_STAFF,
		SALES_OFFICER,
		DRIVER,
		SUPPLIER,
		CUSTOMER,
	} = UserRole;
	const sources: Source[] = [];

	const purchase = (
		kind: TaskKind,
		where: NonNullable<
			Parameters<typeof prisma.purchaseOrder.findMany>[0]
		>["where"],
		priority: (due: Date | null) => Task["priority"],
	) =>
		sources.push({
			kind,
			load: async () => {
				const filter = { ...here, ...where };
				const [total, orders] = await Promise.all([
					prisma.purchaseOrder.count({ where: filter }),
					prisma.purchaseOrder.findMany({
						where: filter,
						orderBy: oldest,
						take: PER_KIND,
						select: {
							id: true,
							poNumber: true,
							totalAmount: true,
							createdAt: true,
							expectedDate: true,
							confirmedDeliveryDate: true,
							supplier: { select: { companyName: true } },
							warehouse: { select: { name: true } },
						},
					}),
				]);
				return {
					total,
					tasks: orders.map((order) => {
						const due = order.confirmedDeliveryDate ?? order.expectedDate;
						return task(kind, priority(due), {
							id: order.id,
							reference: order.poNumber,
							party: is(SUPPLIER) ? null : order.supplier.companyName,
							place: order.warehouse.name,
							// Warehouse roles do not see purchase costs.
							amount: is(ADMIN, PURCHASE_MANAGER, SUPPLIER)
								? Number(order.totalAmount)
								: null,
							since: order.createdAt,
							due,
						});
					}),
				};
			},
		});

	const sales = (
		kind: TaskKind,
		statuses: SalesOrderStatus[],
		priority: (order: { createdAt: Date; status: string }) => Task["priority"],
	) =>
		sources.push({
			kind,
			load: async () => {
				const where = { ...here, status: { in: statuses } };
				const [total, orders] = await Promise.all([
					prisma.salesOrder.count({ where }),
					prisma.salesOrder.findMany({
						where,
						orderBy: oldest,
						take: PER_KIND,
						select: {
							id: true,
							orderNumber: true,
							status: true,
							totalAmount: true,
							createdAt: true,
							customer: { select: { name: true } },
							warehouse: { select: { name: true } },
							items: { select: { quantity: true, pickedQuantity: true } },
						},
					}),
				]);
				return {
					total,
					tasks: orders.map((order) =>
						task(kind, priority(order), {
							id: order.id,
							reference: order.orderNumber,
							party: order.customer.name,
							place: order.warehouse.name,
							amount: is(ADMIN, SALES_OFFICER)
								? Number(order.totalAmount)
								: null,
							count: order.items.reduce((sum, item) => sum + item.quantity, 0),
							done: order.items.reduce(
								(sum, item) => sum + item.pickedQuantity,
								0,
							),
							since: order.createdAt,
						}),
					),
				};
			},
		});

	const transfer = (
		kind: TaskKind,
		status: TransferStatus,
		side: "sourceWarehouseId" | "destinationWarehouseId",
	) =>
		sources.push({
			kind,
			load: async () => {
				const where = {
					status,
					...(scope === null ? {} : { [side]: { in: scope } }),
				};
				const [total, transfers] = await Promise.all([
					prisma.transfer.count({ where }),
					prisma.transfer.findMany({
						where,
						orderBy: oldest,
						take: PER_KIND,
						select: {
							id: true,
							transferNumber: true,
							createdAt: true,
							sourceWarehouse: { select: { name: true } },
							destinationWarehouse: { select: { name: true } },
							items: { select: { quantity: true } },
						},
					}),
				]);
				return {
					total,
					tasks: transfers.map((row) =>
						task(kind, 2, {
							id: row.id,
							reference: row.transferNumber,
							party: row.destinationWarehouse.name,
							place: row.sourceWarehouse.name,
							count: row.items.reduce((sum, item) => sum + item.quantity, 0),
							since: row.createdAt,
						}),
					),
				};
			},
		});

	const shipment = (
		kind: TaskKind,
		statuses: ShipmentStatus[],
		where: { driverId?: string },
	) =>
		sources.push({
			kind,
			load: async () => {
				const filter = {
					...where,
					status: { in: statuses },
					...(scope === null
						? {}
						: { salesOrder: { warehouseId: { in: scope } } }),
				};
				const [total, shipments] = await Promise.all([
					prisma.shipment.count({ where: filter }),
					prisma.shipment.findMany({
						where: filter,
						orderBy: oldest,
						take: PER_KIND,
						select: {
							id: true,
							shipmentNumber: true,
							status: true,
							createdAt: true,
							rescheduledFor: true,
							salesOrder: { select: { customer: { select: { name: true } } } },
						},
					}),
				]);
				return {
					total,
					tasks: shipments.map((row) =>
						task(
							kind,
							kind === "resolve-failed-delivery" ||
								row.status === ShipmentStatus.OUT_FOR_DELIVERY
								? 1
								: 2,
							{
								id: row.id,
								reference: row.shipmentNumber,
								party: row.salesOrder.customer.name,
								since: row.createdAt,
								due: row.rescheduledFor,
							},
						),
					),
				};
			},
		});

	const invoice = (
		kind: TaskKind,
		where: NonNullable<Parameters<typeof prisma.invoice.findMany>[0]>["where"],
	) =>
		sources.push({
			kind,
			load: async () => {
				const [total, invoices] = await Promise.all([
					prisma.invoice.count({ where }),
					prisma.invoice.findMany({
						where,
						orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }],
						take: PER_KIND,
						select: {
							id: true,
							invoiceNumber: true,
							totalAmount: true,
							paidAmount: true,
							dueDate: true,
							createdAt: true,
							customer: { select: { name: true } },
						},
					}),
				]);
				return {
					total,
					tasks: invoices.map((row) =>
						task(
							kind,
							kind === "refund" || (row.dueDate && row.dueDate < today) ? 1 : 3,
							{
								id: row.id,
								reference: row.invoiceNumber,
								party: is(CUSTOMER) ? null : row.customer.name,
								amount:
									kind === "refund"
										? Number(row.paidAmount)
										: Number(row.totalAmount) - Number(row.paidAmount),
								since: row.createdAt,
								due: row.dueDate,
							},
						),
					),
				};
			},
		});

	const { SENT, PARTIALLY_RECEIVED } = PurchaseOrderStatus;
	const late = {
		status: { in: [SENT, PARTIALLY_RECEIVED] },
		OR: [
			{ confirmedDeliveryDate: { lt: today } },
			{ confirmedDeliveryDate: null, expectedDate: { lt: today } },
		],
	};

	if (is(ADMIN, PURCHASE_MANAGER)) {
		purchase(
			"approve-purchase",
			// Nobody approves an order they created.
			{ status: PurchaseOrderStatus.DRAFT, createdById: { not: user.userId } },
			() => 1,
		);
		purchase(
			"send-purchase",
			{ status: PurchaseOrderStatus.APPROVED },
			() => 2,
		);
		purchase("chase-purchase", late, () => 1);
		sources.push({
			kind: "restock",
			load: async () => {
				const total = await prisma.reorderLevel.count({
					where: { lowStockAlertActive: true },
				});
				return {
					total: total ? 1 : 0,
					tasks: total ? [task("restock", 1, { count: total })] : [],
				};
			},
		});
	}
	if (is(WAREHOUSE_MANAGER, WAREHOUSE_STAFF)) {
		purchase(
			"receive-purchase",
			{
				status: { in: [SENT, PARTIALLY_RECEIVED] },
				OR: [
					{ confirmedDeliveryDate: { lte: today } },
					{ confirmedDeliveryDate: null, expectedDate: { lte: today } },
				],
			},
			(due) => (due && due < today ? 1 : 2),
		);
	}
	if (is(SUPPLIER)) {
		purchase(
			"confirm-delivery-date",
			{
				status: SENT,
				confirmedDeliveryDate: null,
				supplier: { userId: user.userId },
			},
			() => 1,
		);
	}
	if (is(ADMIN, SALES_OFFICER)) {
		sales("confirm-order", [SalesOrderStatus.PENDING], () => 1);
		invoice("refund", { refundRequired: true });
		invoice("collect-payment", {
			status: { in: [InvoiceStatus.UNPAID, InvoiceStatus.PARTIALLY_PAID] },
			dueDate: { lt: today },
		});
	}
	if (is(WAREHOUSE_STAFF)) {
		sales(
			"pick-order",
			[SalesOrderStatus.PICKING, SalesOrderStatus.CONFIRMED],
			(order) =>
				order.status === SalesOrderStatus.PICKING ||
				order.createdAt.getTime() < Date.now() - DAY_MS
					? 1
					: 2,
		);
	}
	if (is(ADMIN, WAREHOUSE_MANAGER)) {
		sales("dispatch-order", [SalesOrderStatus.PACKED], () => 1);
		shipment("resolve-failed-delivery", [ShipmentStatus.FAILED], {});
		transfer("approve-transfer", TransferStatus.REQUESTED, "sourceWarehouseId");
		const open = {
			AND: [
				await anomalyScope(user),
				{ status: AnomalyStatus.OPEN },
				// Reviewing a finding about your own work is not allowed.
				{ OR: [{ userId: null }, { userId: { not: user.userId } }] },
			],
		};
		sources.push({
			kind: "review-anomaly",
			load: async () => {
				const [total, rows] = await Promise.all([
					prisma.anomaly.count({ where: open }),
					prisma.anomaly.findMany({
						where: open,
						orderBy: [{ severity: "desc" }, { detectedAt: "asc" }],
						take: PER_KIND,
						select: {
							id: true,
							title: true,
							severity: true,
							valueAtStake: true,
							detectedAt: true,
						},
					}),
				]);
				return {
					total,
					tasks: rows.map((row) =>
						task("review-anomaly", row.severity === "HIGH" ? 1 : 3, {
							id: row.id,
							reference: row.title,
							amount: Number(row.valueAtStake) || null,
							since: row.detectedAt,
						}),
					),
				};
			},
		});
	}
	if (is(WAREHOUSE_MANAGER)) {
		sources.push({
			kind: "review-receipt",
			load: async () => {
				const where = {
					...here,
					requiresReview: true,
					status: { not: GRNStatus.REVIEWED },
				};
				const [total, receipts] = await Promise.all([
					prisma.gRN.count({ where }),
					prisma.gRN.findMany({
						where,
						orderBy: oldest,
						take: PER_KIND,
						select: {
							id: true,
							grnNumber: true,
							createdAt: true,
							warehouse: { select: { name: true } },
							purchaseOrder: {
								select: { supplier: { select: { companyName: true } } },
							},
						},
					}),
				]);
				return {
					total,
					tasks: receipts.map((row) =>
						task("review-receipt", 2, {
							id: row.id,
							reference: row.grnNumber,
							party: row.purchaseOrder.supplier.companyName,
							place: row.warehouse.name,
							since: row.createdAt,
						}),
					),
				};
			},
		});
	}
	if (is(ADMIN, WAREHOUSE_MANAGER)) {
		sources.push({
			kind: "expiring-stock",
			load: async () => {
				const total = await prisma.inventory.count({
					where: {
						...here,
						quantityOnHand: { gt: 0 },
						batch: {
							expiryDate: { lte: new Date(today.getTime() + 7 * DAY_MS) },
						},
					},
				});
				return {
					total: total ? 1 : 0,
					tasks: total ? [task("expiring-stock", 2, { count: total })] : [],
				};
			},
		});
	}
	if (is(WAREHOUSE_MANAGER, WAREHOUSE_STAFF)) {
		transfer("dispatch-transfer", TransferStatus.APPROVED, "sourceWarehouseId");
		transfer(
			"receive-transfer",
			TransferStatus.IN_TRANSIT,
			"destinationWarehouseId",
		);
	}
	if (is(DRIVER)) {
		shipment(
			"deliver",
			[
				ShipmentStatus.OUT_FOR_DELIVERY,
				ShipmentStatus.IN_TRANSIT,
				ShipmentStatus.DISPATCHED,
			],
			{ driverId: user.userId },
		);
	}
	if (is(CUSTOMER)) {
		invoice("pay-invoice", {
			status: { in: [InvoiceStatus.UNPAID, InvoiceStatus.PARTIALLY_PAID] },
			customer: { userId: user.userId },
		});
	}

	const loaded = await Promise.all(
		sources.map(async ({ kind, load }) => ({ kind, ...(await load()) })),
	);
	const tasks = loaded
		.flatMap((source) => source.tasks)
		.sort(
			(left, right) =>
				left.priority - right.priority ||
				(left.since?.getTime() ?? 0) - (right.since?.getTime() ?? 0),
		);

	return {
		total: loaded.reduce((sum, source) => sum + source.total, 0),
		counts: loaded
			.filter((source) => source.total > 0)
			.map(({ kind, total }) => ({ kind, total })),
		tasks,
	};
};
