import "dotenv/config";
import bcrypt from "bcryptjs";
import config from "../app/config/index.js";
import { prisma } from "../app/lib/prisma.js";
import type { RequestUser } from "../app/middleware/checkAuth.js";
import { salesOrderService } from "../app/module/sales-orders/salesOrder.service.js";
import { transferService } from "../app/module/transfers/transfer.service.js";
import type { Prisma } from "../generated/prisma/client.js";
import {
	GRNStatus,
	LocationType,
	MovementType,
	PurchaseOrderStatus,
	SalesOrderStatus,
	TransferStatus,
	UserRole,
	UserStatus,
} from "../generated/prisma/enums.js";

/**
 * Demo data for StockFlow with ~6 months of history, so the forecast, the
 * Restock Agent, the anomaly detector and the Copilot have something real to
 * work on. It also plants known anomalies in the current week, which lets us
 * measure whether the detector finds them (see `npm run ai:eval`).
 *
 * Run once on an empty database (after `npm run seed:admin`):
 *   npm run seed:demo
 * All demo users share the password in DEMO_PASSWORD (default Demo@12345).
 */

const DAY = 24 * 60 * 60 * 1000;
const WEEKS = 26;
const EMPTY_BIN_CAPACITY = 200;
const PASSWORD = process.env.DEMO_PASSWORD || "Demo@12345";
const now = new Date();
const todayUtc = Date.UTC(
	now.getUTCFullYear(),
	now.getUTCMonth(),
	now.getUTCDate(),
);

// Deterministic random numbers so every seed produces the same data.
let seed = 20261223;
const rand = () => {
	seed = (seed + 0x6d2b79f5) | 0;
	let t = seed;
	t = Math.imul(t ^ (t >>> 15), t | 1);
	t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
	return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (min: number, max: number) =>
	Math.round(min + rand() * (max - min));
const pick = <T>(items: T[]) => items[Math.floor(rand() * items.length)];

/** A time on day `daysAgo` at the given Dhaka hour (UTC+6). */
const at = (daysAgo: number, dhakaHour: number, minute = 0) =>
	new Date(
		todayUtc -
			daysAgo * DAY +
			(dhakaHour - 6) * 60 * 60 * 1000 +
			minute * 60 * 1000,
	);
const dateOnly = (daysAgo: number) => new Date(todayUtc - daysAgo * DAY);

let counter = 0;
const docNo = (prefix: string) =>
	`${prefix}-DEMO-${String(++counter).padStart(5, "0")}`;

// EAN-13 in the 20 prefix reserved for in-store use, so it never matches a real product.
const storeBarcode = (number: number) => {
	const body = `20${String(number).padStart(10, "0")}`;
	const sum = [...body].reduce(
		(total, digit, index) => total + Number(digit) * (index % 2 ? 3 : 1),
		0,
	);
	return `${body}${(10 - (sum % 10)) % 10}`;
};

const main = async () => {
	const admin = await prisma.user.findFirst({
		where: { role: UserRole.ADMIN },
		orderBy: { createdAt: "asc" },
	});
	if (!admin)
		throw new Error("No admin found. Run `npm run seed:admin` first.");
	if (await prisma.warehouse.findUnique({ where: { code: "DHK" } })) {
		console.log("Demo data already exists (warehouse DHK); skipping.");
		return;
	}

	const passwordHash = await bcrypt.hash(PASSWORD, config.bcrypt_salt_rounds);
	const longAgo = new Date(todayUtc - 220 * DAY);

	if (!(await prisma.company.findFirst())) {
		await prisma.company.create({
			data: {
				name: "StockFlow Demo Traders Ltd.",
				address: "Tejgaon, Dhaka",
				phone: "+8801700000000",
				email: "info@stockflow.local",
			},
		});
	}

	// Users
	const user = (
		name: string,
		email: string,
		role: UserRole,
		extra: Record<string, string> = {},
	) =>
		prisma.user.create({
			data: {
				name,
				email,
				role,
				status: UserStatus.ACTIVE,
				passwordHash,
				createdAt: longAgo,
				...extra,
			},
		});
	const pm = await user(
		"Nusrat Jahan",
		"purchase@stockflow.local",
		UserRole.PURCHASE_MANAGER,
		{ employeeCode: "EMP-101" },
	);
	const wm = await user(
		"Tanvir Ahmed",
		"manager.dhaka@stockflow.local",
		UserRole.WAREHOUSE_MANAGER,
		{ employeeCode: "EMP-102" },
	);
	const wmCtg = await user(
		"Farhana Akter",
		"manager.ctg@stockflow.local",
		UserRole.WAREHOUSE_MANAGER,
		{ employeeCode: "EMP-103" },
	);
	const rahim = await user(
		"Rahim Uddin",
		"rahim@stockflow.local",
		UserRole.WAREHOUSE_STAFF,
		{ employeeCode: "EMP-104" },
	);
	const karim = await user(
		"Karim Hossain",
		"karim@stockflow.local",
		UserRole.WAREHOUSE_STAFF,
		{ employeeCode: "EMP-105" },
	);
	const sales = await user(
		"Sadia Islam",
		"sales@stockflow.local",
		UserRole.SALES_OFFICER,
		{ employeeCode: "EMP-106" },
	);
	const jamal = await user(
		"Jamal Mia",
		"driver@stockflow.local",
		UserRole.DRIVER,
		{
			employeeCode: "EMP-107",
			vehicleNumber: "DHA-METRO-11-2345",
			licenceNumber: "DL-889911",
		},
	);

	// Warehouses and bins (Zone → Rack → Shelf → Bin)
	const makeWarehouse = async (code: string, name: string, city: string) => {
		const warehouse = await prisma.warehouse.create({
			data: {
				code,
				name,
				city,
				address: `${city}, Bangladesh`,
				createdAt: longAgo,
			},
		});
		// Two zones, three racks each, three shelves per rack, two bins per shelf.
		const bins: Array<{ id: string }> = [];
		const add = (type: LocationType, name: string, parentId?: string) =>
			prisma.location.create({
				data: {
					warehouseId: warehouse.id,
					parentId,
					type,
					code: name,
					capacity: type === LocationType.BIN ? EMPTY_BIN_CAPACITY : null,
				},
				select: { id: true },
			});
		for (const z of [1, 2]) {
			const zone = await add(LocationType.ZONE, `Z${z}`);
			for (const r of [1, 2, 3]) {
				const rackCode = `Z${z}-R${r}`;
				const rack = await add(LocationType.RACK, rackCode, zone.id);
				for (const s of [1, 2, 3]) {
					const shelfCode = `${rackCode}-S${s}`;
					const shelf = await add(LocationType.SHELF, shelfCode, rack.id);
					for (const b of [1, 2]) {
						bins.push(
							await add(LocationType.BIN, `${shelfCode}-B${b}`, shelf.id),
						);
					}
				}
			}
		}
		// Each product has its own bin, spread over the floor.
		const homes = new Map<string, string>();
		const binFor = (productId: string) => {
			const known = homes.get(productId);
			if (known) return known;
			const bin = bins[(homes.size * 7) % bins.length].id;
			homes.set(productId, bin);
			return bin;
		};
		return { warehouse, binFor };
	};
	const dhk = await makeWarehouse("DHK", "Dhaka Central", "Dhaka");
	const ctg = await makeWarehouse("CTG", "Chattogram Hub", "Chattogram");
	const sites = [dhk, ctg];
	await prisma.userWarehouse.createMany({
		data: [
			{ userId: wm.id, warehouseId: dhk.warehouse.id },
			{ userId: wmCtg.id, warehouseId: ctg.warehouse.id },
			{ userId: rahim.id, warehouseId: dhk.warehouse.id },
			{ userId: karim.id, warehouseId: dhk.warehouse.id },
			{ userId: karim.id, warehouseId: ctg.warehouse.id },
			{ userId: jamal.id, warehouseId: dhk.warehouse.id },
			{ userId: jamal.id, warehouseId: ctg.warehouse.id },
		],
	});

	// Catalog
	const grocery = await prisma.category.create({ data: { name: "Grocery" } });
	const beverage = await prisma.category.create({
		data: { name: "Beverages" },
	});
	const care = await prisma.category.create({
		data: { name: "Personal Care" },
	});
	const sack = await prisma.unit.create({
		data: { name: "Sack", abbreviation: "sack" },
	});
	const piece = await prisma.unit.create({
		data: { name: "Piece", abbreviation: "pcs" },
	});
	const carton = await prisma.unit.create({
		data: { name: "Carton", abbreviation: "ctn" },
	});

	type Spec = {
		sku: string;
		name: string;
		categoryId: string;
		unitId: string;
		cost: number;
		sale: number;
		batches: boolean;
		weekly: [number, number];
		reorder: number;
		safety: number;
		stock: [number, number];
	};
	// weekly: base weekly demand in [DHK, CTG]; stock: final on-hand in [DHK, CTG].
	const specs: Spec[] = [
		{
			sku: "RICE-MIN-25",
			name: "Miniket Rice 25kg",
			categoryId: grocery.id,
			unitId: sack.id,
			cost: 1650,
			sale: 1850,
			batches: false,
			weekly: [30, 14],
			reorder: 60,
			safety: 30,
			stock: [42, 70],
		},
		{
			sku: "DAL-MSR-50",
			name: "Masoor Dal 50kg",
			categoryId: grocery.id,
			unitId: sack.id,
			cost: 5200,
			sale: 5800,
			batches: false,
			weekly: [8, 4],
			reorder: 20,
			safety: 8,
			stock: [35, 18],
		},
		{
			sku: "OIL-SOY-5L",
			name: "Soybean Oil 5L",
			categoryId: grocery.id,
			unitId: piece.id,
			cost: 850,
			sale: 960,
			batches: true,
			weekly: [60, 25],
			reorder: 120,
			safety: 60,
			stock: [95, 140],
		},
		{
			sku: "SUG-WHT-50",
			name: "White Sugar 50kg",
			categoryId: grocery.id,
			unitId: sack.id,
			cost: 6100,
			sale: 6600,
			batches: false,
			weekly: [6, 5],
			reorder: 15,
			safety: 6,
			stock: [30, 9],
		},
		{
			sku: "ATTA-50",
			name: "Atta Flour 50kg",
			categoryId: grocery.id,
			unitId: sack.id,
			cost: 2700,
			sale: 3050,
			batches: false,
			weekly: [10, 6],
			reorder: 25,
			safety: 10,
			stock: [60, 40],
		},
		{
			sku: "TEA-BLK-1K",
			name: "Black Tea 1kg",
			categoryId: beverage.id,
			unitId: piece.id,
			cost: 520,
			sale: 620,
			batches: true,
			weekly: [25, 12],
			reorder: 50,
			safety: 25,
			stock: [120, 33],
		},
		{
			sku: "WTR-500-24",
			name: "Mineral Water 500ml x24",
			categoryId: beverage.id,
			unitId: carton.id,
			cost: 280,
			sale: 360,
			batches: true,
			weekly: [40, 30],
			reorder: 80,
			safety: 40,
			stock: [210, 150],
		},
		{
			sku: "BIS-CRM-CTN",
			name: "Cream Biscuits Carton",
			categoryId: grocery.id,
			unitId: carton.id,
			cost: 900,
			sale: 1080,
			batches: true,
			weekly: [12, 8],
			reorder: 25,
			safety: 12,
			stock: [60, 45],
		},
		{
			sku: "SOAP-LUX-100",
			name: "Beauty Soap 100g",
			categoryId: care.id,
			unitId: piece.id,
			cost: 45,
			sale: 60,
			batches: false,
			weekly: [150, 80],
			reorder: 300,
			safety: 150,
			stock: [800, 520],
		},
		{
			sku: "SHMP-180",
			name: "Shampoo 180ml",
			categoryId: care.id,
			unitId: piece.id,
			cost: 210,
			sale: 260,
			batches: false,
			weekly: [40, 20],
			reorder: 80,
			safety: 40,
			stock: [65, 120],
		},
	];

	const products: Array<{
		product: { id: string; name: string };
		spec: (typeof specs)[number];
	}> = [];
	for (const [index, spec] of specs.entries()) {
		const product = await prisma.product.create({
			data: {
				sku: spec.sku,
				barcode: storeBarcode(index + 1),
				name: spec.name,
				categoryId: spec.categoryId,
				unitId: spec.unitId,
				costPrice: spec.cost,
				salePrice: spec.sale,
				trackBatches: spec.batches,
				createdAt: longAgo,
			},
		});
		products.push({ product, spec });
		for (const [index, site] of sites.entries()) {
			await prisma.reorderLevel.create({
				data: {
					productId: product.id,
					warehouseId: site.warehouse.id,
					reorderLevel: Math.round(spec.reorder * (index ? 0.6 : 1)),
					safetyStock: Math.round(spec.safety * (index ? 0.6 : 1)),
				},
			});
		}
	}

	// Suppliers: one reliable, one cheap but inconsistent, one fast but pricier.
	const makeSupplier = async (
		name: string,
		email: string,
		terms: string,
		rating: number,
	) => {
		const supplierUser = await user(`${name} Sales`, email, UserRole.SUPPLIER);
		return prisma.supplier.create({
			data: {
				userId: supplierUser.id,
				companyName: name,
				contactPerson: `${name} Desk`,
				phone: "+8801800000000",
				paymentTerms: terms,
				averageRating: rating,
				createdAt: longAgo,
			},
		});
	};
	const supReliable = await makeSupplier(
		"Meghna Wholesale",
		"meghna@supplier.local",
		"Net 30",
		4.6,
	);
	const supCheap = await makeSupplier(
		"Padma Traders",
		"padma@supplier.local",
		"Cash on delivery",
		3.4,
	);
	const supFast = await makeSupplier(
		"Jamuna Distribution",
		"jamuna@supplier.local",
		"Net 15",
		4.2,
	);
	const supplierProfiles = [
		{
			supplier: supReliable,
			priceFactor: 0.97,
			lead: 7,
			damage: 0.01,
			short: 0.005,
			late: 0.1,
		},
		{
			supplier: supCheap,
			priceFactor: 0.92,
			lead: 10,
			damage: 0.04,
			short: 0.03,
			late: 0.45,
		},
		{
			supplier: supFast,
			priceFactor: 1.03,
			lead: 3,
			damage: 0.015,
			short: 0.01,
			late: 0.05,
		},
	];
	for (const [index, { product, spec }] of products.entries()) {
		// Every product has two or three suppliers.
		const offered =
			index % 3 === 0
				? supplierProfiles
				: supplierProfiles.filter((_, i) => i !== index % 3);
		for (const profile of offered) {
			await prisma.supplierProduct.create({
				data: {
					supplierId: profile.supplier.id,
					productId: product.id,
					unitPrice: Math.round(spec.cost * profile.priceFactor),
					leadTimeDays: profile.lead,
				},
			});
		}
	}

	// Customers
	const customers = [];
	for (const [name, email] of [
		["Karwan Bazar Superstore", "karwan@customer.local"],
		["Agrabad Mini Mart", "agrabad@customer.local"],
		["Uttara Family Shop", "uttara@customer.local"],
		["Halishahar General Store", "halishahar@customer.local"],
	]) {
		const customerUser = await user(name, email, UserRole.CUSTOMER);
		customers.push(
			await prisma.customer.create({
				data: {
					userId: customerUser.id,
					name,
					phone: "+8801900000000",
					billingAddress: `${name}, Bangladesh`,
				},
			}),
		);
	}

	// Batches for tracked products (one per warehouse, plus a short-dated one in Dhaka).
	const batchOf = new Map<string, string>();
	for (const { product, spec } of products) {
		if (!spec.batches) continue;
		for (const site of sites) {
			const batch = await prisma.batch.create({
				data: {
					productId: product.id,
					batchNumber: `${spec.sku}-${site.warehouse.code}-01`,
					manufactureDate: dateOnly(120),
					expiryDate: dateOnly(-240),
				},
			});
			batchOf.set(`${site.warehouse.id}:${product.id}`, batch.id);
		}
	}

	const movements: Prisma.StockMovementCreateManyInput[] = [];
	const onHand = new Map<string, number>(); // net movements, to reconcile opening stock
	const move = (m: {
		type: MovementType;
		productId: string;
		site: (typeof sites)[number];
		quantity: number;
		createdAt: Date;
		createdById: string;
		referenceType?: string;
		referenceNumber?: string;
		reason?: string;
		sign: 1 | -1;
	}) => {
		const key = `${m.site.warehouse.id}:${m.productId}`;
		movements.push({
			type: m.type,
			productId: m.productId,
			warehouseId: m.site.warehouse.id,
			locationId: m.site.binFor(m.productId),
			batchId: batchOf.get(key) ?? null,
			quantity: m.quantity,
			createdAt: m.createdAt,
			createdById: m.createdById,
			referenceType: m.referenceType ?? null,
			referenceNumber: m.referenceNumber ?? null,
			reason: m.reason ?? null,
		});
		onHand.set(key, (onHand.get(key) ?? 0) + m.sign * m.quantity);
	};

	// Sales history: two orders per warehouse per week, with mild seasonality and noise.
	let orders = 0;
	for (let week = WEEKS; week >= 1; week--) {
		for (const [siteIndex, site] of sites.entries()) {
			for (let slot = 0; slot < 2; slot++) {
				const daysAgo = week * 7 - between(0, 6);
				if (daysAgo < 8) continue; // the current week is filled in separately
				const createdAt = at(daysAgo, between(9, 17), between(0, 59));
				const customer = customers[siteIndex * 2 + slot];
				const lines = [];
				for (const { product, spec } of products) {
					const season = 1 + 0.15 * Math.sin((week / WEEKS) * Math.PI * 2);
					const qty = Math.max(
						0,
						Math.round(
							(spec.weekly[siteIndex] / 2) * season * (0.75 + rand() * 0.5),
						),
					);
					if (qty > 0) lines.push({ product, spec, qty });
				}
				const order = await prisma.salesOrder.create({
					data: {
						orderNumber: docNo("SO"),
						customerId: customer.id,
						warehouseId: site.warehouse.id,
						status: SalesOrderStatus.DELIVERED,
						totalAmount: lines.reduce(
							(sum, line) => sum + line.qty * line.spec.sale,
							0,
						),
						createdById: sales.id,
						confirmedById: sales.id,
						createdAt,
						confirmedAt: createdAt,
						packedAt: new Date(createdAt.getTime() + 0.2 * DAY),
						dispatchedAt: new Date(createdAt.getTime() + 0.3 * DAY),
						deliveredAt: new Date(createdAt.getTime() + DAY),
						items: {
							create: lines.map((line) => ({
								productId: line.product.id,
								quantity: line.qty,
								unitPrice: line.spec.sale,
								pickedQuantity: line.qty,
								createdAt,
							})),
						},
					},
				});
				orders++;
				for (const line of lines) {
					move({
						type: MovementType.DISPATCH,
						productId: line.product.id,
						site,
						quantity: line.qty,
						createdAt: new Date(createdAt.getTime() + 0.3 * DAY),
						createdById: wm.id,
						referenceType: "SALES_ORDER",
						referenceNumber: order.orderNumber,
						sign: -1,
					});
				}
			}
		}
	}

	// Current week: normal sales, plus a planted biscuit spike in Chattogram from one customer.
	for (const [siteIndex, site] of sites.entries()) {
		const createdAt = at(3, 11);
		const lines = products.map(({ product, spec }) => ({
			product,
			spec,
			qty:
				spec.sku === "BIS-CRM-CTN" && siteIndex === 1
					? 46
					: Math.round(spec.weekly[siteIndex] * (0.85 + rand() * 0.3)),
		}));
		const order = await prisma.salesOrder.create({
			data: {
				orderNumber: docNo("SO"),
				customerId: customers[siteIndex * 2].id,
				warehouseId: site.warehouse.id,
				status: SalesOrderStatus.DISPATCHED,
				totalAmount: lines.reduce(
					(sum, line) => sum + line.qty * line.spec.sale,
					0,
				),
				createdById: sales.id,
				confirmedById: sales.id,
				createdAt,
				confirmedAt: createdAt,
				packedAt: createdAt,
				dispatchedAt: createdAt,
				items: {
					create: lines.map((line) => ({
						productId: line.product.id,
						quantity: line.qty,
						unitPrice: line.spec.sale,
						pickedQuantity: line.qty,
						createdAt,
					})),
				},
			},
		});
		orders++;
		for (const line of lines) {
			move({
				type: MovementType.DISPATCH,
				productId: line.product.id,
				site,
				quantity: line.qty,
				createdAt,
				createdById: wm.id,
				referenceType: "SALES_ORDER",
				referenceNumber: order.orderNumber,
				sign: -1,
			});
		}
	}

	// Purchase history: about every 3 weeks per warehouse, rotating suppliers.
	let purchaseOrders = 0;
	const receive = async (
		site: (typeof sites)[number],
		profile: (typeof supplierProfiles)[number],
		sentDaysAgo: number,
		overrides?: { damage: number; short: number },
	) => {
		const links = await prisma.supplierProduct.findMany({
			where: { supplierId: profile.supplier.id },
			include: { product: true },
		});
		const chosen = links.filter(() => rand() < 0.6).slice(0, 5);
		if (chosen.length === 0) chosen.push(links[0]);
		const siteIndex = sites.indexOf(site);
		const items = chosen.map((link) => {
			const spec = specs.find(
				(entry) => entry.sku === link.product.sku,
			) as Spec;
			return {
				link,
				quantity: Math.max(10, Math.round(spec.weekly[siteIndex] * 3)),
			};
		});
		const late = rand() < profile.late;
		const leadDays = Math.max(
			1,
			profile.lead + (late ? between(3, 6) : between(-1, 0)),
		);
		const receivedDaysAgo = Math.max(0.5, sentDaysAgo - leadDays);
		const receivedAt = at(Math.floor(receivedDaysAgo), between(10, 16));
		const po = await prisma.purchaseOrder.create({
			data: {
				poNumber: docNo("PO"),
				supplierId: profile.supplier.id,
				warehouseId: site.warehouse.id,
				status: PurchaseOrderStatus.RECEIVED,
				expectedDate: dateOnly(sentDaysAgo - profile.lead),
				totalAmount: items.reduce(
					(sum, item) => sum + item.quantity * Number(item.link.unitPrice),
					0,
				),
				createdById: pm.id,
				approvedById: admin.id,
				approvedAt: at(sentDaysAgo + 1, 10),
				sentAt: at(sentDaysAgo, 11),
				createdAt: at(sentDaysAgo + 2, 10),
				items: {
					create: items.map((item) => ({
						productId: item.link.productId,
						quantity: item.quantity,
						unitPrice: item.link.unitPrice,
						acceptedQuantity: 0,
					})),
				},
			},
			include: { items: true },
		});
		const rates = overrides ?? { damage: profile.damage, short: profile.short };
		const grnLines = po.items.map((item) => {
			const damaged = Math.round(item.quantity * rates.damage * (0.5 + rand()));
			const short = Math.round(item.quantity * rates.short * (0.5 + rand()));
			return {
				item,
				damaged,
				short,
				accepted: item.quantity - damaged - short,
			};
		});
		const hasProblem = grnLines.some((line) => line.damaged + line.short > 0);
		const grn = await prisma.gRN.create({
			data: {
				grnNumber: docNo("GRN"),
				purchaseOrderId: po.id,
				warehouseId: site.warehouse.id,
				createdById: rahim.id,
				createdAt: receivedAt,
				status: hasProblem ? GRNStatus.REVIEWED : GRNStatus.SUBMITTED,
				requiresReview: hasProblem,
				...(hasProblem
					? {
							reviewedById: wm.id,
							reviewedAt: receivedAt,
							reviewNote: "Checked with supplier",
						}
					: {}),
			},
		});
		for (const line of grnLines) {
			await prisma.gRNItem.create({
				data: {
					grnId: grn.id,
					purchaseOrderItemId: line.item.id,
					productId: line.item.productId,
					acceptedQuantity: line.accepted,
					damagedQuantity: line.damaged,
					shortQuantity: line.short,
					batchId:
						batchOf.get(`${site.warehouse.id}:${line.item.productId}`) ?? null,
					locationId: site.binFor(line.item.productId),
					putawayById: rahim.id,
					putawayAt: receivedAt,
					createdAt: receivedAt,
				},
			});
			await prisma.purchaseOrderItem.update({
				where: { id: line.item.id },
				data: { acceptedQuantity: line.accepted },
			});
			move({
				type: MovementType.RECEIPT,
				productId: line.item.productId,
				site,
				quantity: line.accepted,
				createdAt: receivedAt,
				createdById: rahim.id,
				referenceType: "GRN",
				referenceNumber: grn.grnNumber,
				sign: 1,
			});
		}
		purchaseOrders++;
	};
	for (let daysAgo = WEEKS * 7; daysAgo > 14; daysAgo -= 21) {
		for (const site of sites) {
			for (const profile of supplierProfiles)
				await receive(site, profile, daysAgo - between(0, 6));
		}
	}
	// Planted: Padma Traders' delivery this week is badly damaged/short.
	await receive(dhk, supplierProfiles[1], 12, { damage: 0.16, short: 0.1 });
	// A normal recent delivery from Meghna for comparison.
	await receive(ctg, supplierProfiles[0], 9);

	// Routine small adjustments (count corrections) by both staff members.
	for (let week = WEEKS; week >= 2; week--) {
		for (const staff of [rahim, karim]) {
			if (rand() < 0.5) continue;
			const { product } = pick(products);
			move({
				type: MovementType.ADJUSTMENT,
				productId: product.id,
				site: dhk,
				quantity: between(1, 3),
				createdAt: at(week * 7 - between(0, 6), between(9, 18)),
				createdById: staff.id,
				referenceType: "ADJUSTMENT_DECREASE",
				reason: "Cycle count correction",
				sign: -1,
			});
		}
		// Karim occasionally works one late shift.
		if (rand() < 0.25) {
			const { product } = pick(products);
			move({
				type: MovementType.RECEIPT,
				productId: product.id,
				site: ctg,
				quantity: between(5, 10),
				createdAt: at(week * 7 - 2, 21),
				createdById: karim.id,
				referenceType: "GRN",
				sign: 1,
			});
		}
	}

	// Planted: this week, Karim records large late-night write-downs of soybean oil in Dhaka.
	const oil = products.find(({ spec }) => spec.sku === "OIL-SOY-5L")?.product;
	if (oil) {
		for (const [daysAgo, hour, qty] of [
			[5, 22, 9],
			[4, 23, 12],
			[3, 22, 8],
			[2, 21, 11],
			[1, 23, 10],
		] as const) {
			move({
				type: MovementType.ADJUSTMENT,
				productId: oil.id,
				site: dhk,
				quantity: qty,
				createdAt: at(daysAgo, hour, 15),
				createdById: karim.id,
				referenceType: "ADJUSTMENT_DECREASE",
				reason: "Damaged in storage",
				sign: -1,
			});
		}
	}

	// Transfers Dhaka → Chattogram every 4 weeks, normally with near-zero loss.
	const water = products.find(({ spec }) => spec.sku === "WTR-500-24")?.product;
	const soap = products.find(
		({ spec }) => spec.sku === "SOAP-LUX-100",
	)?.product;
	let transfers = 0;
	const transfer = async (daysAgo: number, lossRate: number) => {
		if (!water || !soap) return;
		const lines = [
			{ product: water, quantity: 60 },
			{ product: soap, quantity: 200 },
		].map((line) => {
			const missing = Math.round(line.quantity * lossRate);
			return { ...line, received: line.quantity - missing };
		});
		const sentAt = at(daysAgo + 1, 10);
		const receivedAt = at(daysAgo, 15);
		const created = await prisma.transfer.create({
			data: {
				transferNumber: docNo("TR"),
				sourceWarehouseId: dhk.warehouse.id,
				destinationWarehouseId: ctg.warehouse.id,
				status: TransferStatus.RECEIVED,
				requestedById: rahim.id,
				approvedById: wm.id,
				approvedAt: sentAt,
				dispatchedAt: sentAt,
				receivedAt,
				createdAt: at(daysAgo + 2, 10),
				items: {
					create: lines.map((line) => ({
						productId: line.product.id,
						quantity: line.quantity,
						receivedQuantity: line.received,
						differenceReason:
							line.received < line.quantity ? "Missing on arrival" : null,
					})),
				},
			},
		});
		for (const line of lines) {
			move({
				type: MovementType.TRANSFER_OUT,
				productId: line.product.id,
				site: dhk,
				quantity: line.quantity,
				createdAt: sentAt,
				createdById: rahim.id,
				referenceType: "TRANSFER",
				referenceNumber: created.transferNumber,
				sign: -1,
			});
			move({
				type: MovementType.TRANSFER_IN,
				productId: line.product.id,
				site: ctg,
				quantity: line.received,
				createdAt: receivedAt,
				createdById: wmCtg.id,
				referenceType: "TRANSFER",
				referenceNumber: created.transferNumber,
				sign: 1,
			});
		}
		transfers++;
	};
	for (let daysAgo = WEEKS * 7 - 10; daysAgo > 14; daysAgo -= 28)
		await transfer(daysAgo, rand() < 0.3 ? 0.005 : 0);
	// Planted: this week's transfer arrives with 12% missing.
	await transfer(2, 0.12);

	// Opening stock that reconciles the ledger to the target on-hand figures.
	const inventoryRows = [];
	for (const { product, spec } of products) {
		for (const [siteIndex, site] of sites.entries()) {
			const key = `${site.warehouse.id}:${product.id}`;
			const target = spec.stock[siteIndex];
			const opening = target - (onHand.get(key) ?? 0);
			if (opening > 0) {
				move({
					type: MovementType.RECEIPT,
					productId: product.id,
					site,
					quantity: opening,
					createdAt: at(WEEKS * 7 + 5, 10),
					createdById: admin.id,
					referenceType: "OPENING",
					reason: "Opening stock (demo)",
					sign: 1,
				});
			} else if (opening < 0) {
				move({
					type: MovementType.ADJUSTMENT,
					productId: product.id,
					site,
					quantity: -opening,
					createdAt: at(WEEKS * 7 + 5, 10),
					createdById: admin.id,
					referenceType: "ADJUSTMENT_DECREASE",
					reason: "Opening balance (demo)",
					sign: -1,
				});
			}
			inventoryRows.push({
				warehouseId: site.warehouse.id,
				locationId: site.binFor(product.id),
				productId: product.id,
				batchId: batchOf.get(key) ?? null,
				quantityOnHand: target,
			});
		}
	}
	await prisma.inventory.createMany({ data: inventoryRows });
	// Bins from a third full to nearly full, so the floor view has variety.
	const FILL = [0.35, 0.55, 0.72, 0.88, 0.96];
	const inBin = new Map<string, number>();
	for (const row of inventoryRows) {
		inBin.set(
			row.locationId,
			(inBin.get(row.locationId) ?? 0) + (row.quantityOnHand ?? 0),
		);
	}
	for (const [index, [id, units]] of [...inBin].entries()) {
		await prisma.location.update({
			where: { id },
			data: {
				// 30 more for the short-dated tea added below.
				capacity: Math.max(100, Math.ceil(units / FILL[index % 5]) + 30),
			},
		});
	}

	// A short-dated tea batch in Dhaka, for expiry questions.
	const tea = products.find(({ spec }) => spec.sku === "TEA-BLK-1K")?.product;
	if (tea) {
		const shortBatch = await prisma.batch.create({
			data: {
				productId: tea.id,
				batchNumber: "TEA-BLK-1K-DHK-OLD",
				manufactureDate: dateOnly(330),
				expiryDate: dateOnly(-18),
			},
		});
		await prisma.inventory.create({
			data: {
				warehouseId: dhk.warehouse.id,
				locationId: dhk.binFor(tea.id),
				productId: tea.id,
				batchId: shortBatch.id,
				quantityOnHand: 24,
			},
		});
		move({
			type: MovementType.RECEIPT,
			productId: tea.id,
			site: dhk,
			quantity: 24,
			createdAt: at(WEEKS * 7 + 5, 10),
			createdById: admin.id,
			referenceType: "OPENING",
			reason: "Opening stock (demo)",
			sign: 1,
		});
		movements[movements.length - 1].batchId = shortBatch.id;
	}

	for (let index = 0; index < movements.length; index += 1000) {
		await prisma.stockMovement.createMany({
			data: movements.slice(index, index + 1000),
		});
	}

	// Open work, so each role has something on its task list. Made with the real
	// services, so stock is reserved the way the app does it.
	const seller = { ...sales, userId: sales.id } as unknown as RequestUser;
	const mover = { ...rahim, userId: rahim.id } as unknown as RequestUser;
	const bySku = (sku: string) => {
		const found = products.find(({ spec }) => spec.sku === sku);
		if (!found) throw new Error(`Demo product ${sku} is missing`);
		return found.product.id;
	};
	const baskets = [
		{
			confirm: true,
			lines: {
				"WTR-500-24": 12,
				"SOAP-LUX-100": 48,
				"ATTA-50": 4,
				"TEA-BLK-1K": 6,
			},
		},
		{
			confirm: true,
			lines: { "SOAP-LUX-100": 60, "WTR-500-24": 10, "SUG-WHT-50": 2 },
		},
		{ confirm: false, lines: { "WTR-500-24": 20 } },
		{ confirm: false, lines: { "SOAP-LUX-100": 24, "TEA-BLK-1K": 4 } },
		{ confirm: false, lines: { "ATTA-50": 3 } },
	];
	for (const [index, basket] of baskets.entries()) {
		const order = await salesOrderService.createSalesOrder(
			{
				customerId: customers[index % customers.length].id,
				warehouseId: dhk.warehouse.id,
				items: Object.entries(basket.lines).map(([sku, quantity]) => ({
					productId: bySku(sku),
					quantity,
				})),
			},
			seller,
		);
		if (basket.confirm) {
			await salesOrderService.confirmSalesOrder(order.id, undefined, seller);
		}
	}
	await transferService.createTransfer(
		{
			sourceWarehouseId: dhk.warehouse.id,
			destinationWarehouseId: ctg.warehouse.id,
			items: [
				{
					productId: bySku("WTR-500-24"),
					quantity: 15,
					batchId: batchOf.get(`${dhk.warehouse.id}:${bySku("WTR-500-24")}`),
				},
			],
		},
		mover,
	);

	// Mark what is already below its reorder level, without sending alerts.
	const levels = await prisma.reorderLevel.findMany();
	for (const level of levels) {
		const stock = await prisma.inventory.aggregate({
			where: { productId: level.productId, warehouseId: level.warehouseId },
			_sum: { quantityOnHand: true, quantityReserved: true },
		});
		const free =
			(stock._sum.quantityOnHand ?? 0) - (stock._sum.quantityReserved ?? 0);
		if (free < level.reorderLevel) {
			await prisma.reorderLevel.update({
				where: { id: level.id },
				data: { lowStockAlertActive: true },
			});
		}
	}

	console.log(
		`Demo data seeded: ${products.length} products, ${orders} sales orders, ${purchaseOrders} purchase orders, ${transfers} transfers, ${movements.length} stock movements.`,
	);
	console.log(
		`Demo users (password ${PASSWORD}): purchase@, manager.dhaka@, manager.ctg@, rahim@, karim@, sales@, driver@ stockflow.local`,
	);
};

main()
	.catch((error) => {
		console.error("Failed to seed demo data:", error);
		process.exitCode = 1;
	})
	.finally(async () => {
		await prisma.$disconnect();
	});
