import "dotenv/config";
import * as z from "zod";
import {
	defineTool,
	isLlmConfigured,
	llmInfo,
	runToolLoop,
} from "../app/ai/llm.js";

/**
 * Checks that the configured LLM (LLM_API_KEY, LLM_BASE_URL, LLM_MODEL) is
 * reachable and supports tool calling, which the Restock Agent and Copilot need.
 *   npm run test:llm
 */
const main = async () => {
	const info = llmInfo();
	console.log(`Model: ${info.model ?? "(not set)"}  Base URL: ${info.baseUrl}`);
	if (!isLlmConfigured()) {
		console.error(
			"LLM is not configured. Set LLM_API_KEY, LLM_BASE_URL and LLM_MODEL in .env.",
		);
		process.exitCode = 1;
		return;
	}

	const started = Date.now();
	const result = await runToolLoop({
		system:
			"You are a test assistant. Use the tool to answer. Reply with the number only.",
		userMessage: "What is the stock of product TEST-1?",
		maxToolCalls: 2,
		tools: [
			defineTool({
				name: "get_stock",
				description: "Returns the stock quantity of a product by SKU.",
				parameters: {
					type: "object",
					properties: { sku: { type: "string" } },
					required: ["sku"],
				},
				schema: z.object({ sku: z.string() }),
				run: async () => ({ quantity: 42 }),
			}),
		],
	});

	const usedTool = result.trace.some(
		(entry) => entry.tool === "get_stock" && entry.ok,
	);
	console.log(
		`Answer: ${result.finalText}  (${Date.now() - started} ms, ${result.toolCalls} tool call(s))`,
	);
	if (!usedTool || !result.finalText.includes("42")) {
		console.error(
			"The model did not use the tool correctly. Pick a model that supports tool calling.",
		);
		process.exitCode = 1;
		return;
	}
	console.log("OK: the model supports tool calling.");
};

main().catch((error) => {
	console.error(
		"LLM check failed:",
		error instanceof Error ? error.message : error,
	);
	process.exitCode = 1;
});
