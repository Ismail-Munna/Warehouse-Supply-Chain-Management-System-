/** Characters of tool output sent back to the model per call. */
export const MAX_TOOL_RESULT_CHARS = 12000;

type Json = unknown;

const largestArray = (value: Json): { items: Json[]; size: number } | null => {
	let best: { items: Json[]; size: number } | null = null;
	const visit = (node: Json) => {
		if (Array.isArray(node)) {
			if (node.length > 1) {
				const size = JSON.stringify(node).length;
				if (!best || size > best.size) best = { items: node, size };
			}
			for (const child of node) visit(child);
		} else if (node && typeof node === "object") {
			for (const child of Object.values(node)) visit(child);
		}
	};
	visit(value);
	return best;
};

/**
 * Turns a tool result into JSON that fits the limit. Long lists are shortened
 * and the model is told how many rows were left out, so it never sees half a
 * record or believes it saw everything.
 */
export const fitResult = (value: Json, limit = MAX_TOOL_RESULT_CHARS) => {
	const text = JSON.stringify(value ?? null);
	if (text.length <= limit) return text;

	const copy: Json = JSON.parse(text);
	let omitted = 0;
	const wrap = () =>
		JSON.stringify({
			result: copy,
			omittedRows: omitted,
			note: "Only part of the list is shown. Say so, or narrow the filters and ask again.",
		});

	while (wrap().length > limit) {
		const target = largestArray(copy);
		if (!target) {
			return JSON.stringify({
				error: "The result is too large to read. Narrow the filters.",
			});
		}
		const keep = Math.max(1, Math.floor(target.items.length / 2));
		omitted += target.items.length - keep;
		target.items.length = keep;
	}
	return wrap();
};
