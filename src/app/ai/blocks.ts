/** Pieces of an answer that the app draws itself, from tool data only. */
export type RecordKind =
	| "sales-orders"
	| "purchase-orders"
	| "shipments"
	| "invoices"
	| "products"
	| "anomalies";

export type Block =
	| {
			type: "records";
			title: string;
			kind: RecordKind;
			total: number;
			rows: Array<{
				id: string;
				title: string;
				detail?: string;
				status?: string;
			}>;
	  }
	| {
			type: "chart";
			title: string;
			kind: "bar" | "line";
			unit: "BDT" | "units" | "%";
			points: Array<{ label: string; value: number }>;
	  }
	| {
			type: "draft-order";
			title: string;
			supplierId: string;
			supplierName: string;
			warehouseId: string;
			warehouseName: string;
			items: Array<{
				productId: string;
				productName: string;
				quantity: number;
				unitPrice: number;
			}>;
			total: number;
	  };

const MAX_ROWS = 8;

export const records = (
	kind: RecordKind,
	title: string,
	rows: Extract<Block, { type: "records" }>["rows"],
	total = rows.length,
): Block | null =>
	rows.length
		? { type: "records", kind, title, total, rows: rows.slice(0, MAX_ROWS) }
		: null;

export const chart = (
	title: string,
	kind: "bar" | "line",
	unit: Extract<Block, { type: "chart" }>["unit"],
	points: Array<{ label: string; value: number }>,
): Block | null =>
	points.length > 1 ? { type: "chart", title, kind, unit, points } : null;
