import {
	AIMessage,
	type BaseMessage,
	HumanMessage,
	SystemMessage,
	ToolMessage,
} from "@langchain/core/messages";
import { ChatOpenAI } from "@langchain/openai";
import httpStatus from "http-status";
import type * as z from "zod";
import config from "../config/index.js";
import { AppError } from "../errors/AppError.js";

/**
 * Thin wrapper around any OpenAI-compatible chat completions API. All numbers
 * the AI reports come from tools implemented in our own code; the LLM only
 * decides which tools to call and how to phrase the answer.
 */

export const isLlmConfigured = () =>
	Boolean(config.llm_model && (config.llm_api_key || config.llm_base_url));

export const llmInfo = () => ({
	configured: isLlmConfigured(),
	model: config.llm_model || null,
	baseUrl: config.llm_base_url || "https://api.openai.com/v1",
});

export const assertLlmConfigured = () => {
	if (!isLlmConfigured()) {
		throw new AppError(
			httpStatus.SERVICE_UNAVAILABLE,
			"AI service is not configured. Set LLM_API_KEY, LLM_BASE_URL and LLM_MODEL.",
		);
	}
};

export const createChatModel = (options: { temperature?: number } = {}) =>
	new ChatOpenAI({
		model: config.llm_model,
		apiKey: config.llm_api_key || "not-needed",
		temperature: options.temperature ?? 0.1,
		timeout: config.llm_timeout_ms,
		maxRetries: 2,
		configuration: config.llm_base_url
			? { baseURL: config.llm_base_url }
			: undefined,
	});

export type AiTool<TArgs = unknown> = {
	name: string;
	description: string;
	/** JSON schema for the arguments, sent to the model. */
	parameters: Record<string, unknown>;
	/** Zod schema that validates the model's arguments before running. */
	schema: z.ZodType<TArgs>;
	run: (args: TArgs) => Promise<unknown>;
};

export const defineTool = <TArgs>(tool: AiTool<TArgs>) =>
	tool as unknown as AiTool<unknown>;

export type ToolTraceEntry = {
	tool: string;
	args: unknown;
	ok: boolean;
	result?: unknown;
	error?: string;
};

export type ToolLoopResult = {
	finalText: string;
	trace: ToolTraceEntry[];
	toolCalls: number;
	stoppedByLimit: boolean;
};

const MAX_TOOL_RESULT_CHARS = 12000;

const serialiseResult = (value: unknown) => {
	const text = JSON.stringify(value ?? null);
	if (text.length <= MAX_TOOL_RESULT_CHARS) return text;
	return `${text.slice(0, MAX_TOOL_RESULT_CHARS)}... [truncated]`;
};

/**
 * Runs a tool-calling conversation until the model answers in plain text or
 * the tool-call budget is used up. Tool arguments are validated with zod and
 * errors are returned to the model as tool output, never thrown to the user.
 */
export const runToolLoop = async (options: {
	system: string;
	history?: BaseMessage[];
	userMessage: string;
	tools: AiTool<unknown>[];
	maxToolCalls: number;
	onToolCall?: (entry: ToolTraceEntry) => Promise<void> | void;
	onThought?: (text: string) => Promise<void> | void;
}): Promise<ToolLoopResult> => {
	const model = createChatModel();
	const toolMap = new Map(options.tools.map((tool) => [tool.name, tool]));
	const bound = model.bindTools(
		options.tools.map((tool) => ({
			type: "function" as const,
			function: {
				name: tool.name,
				description: tool.description,
				parameters: tool.parameters,
			},
		})),
	);

	const messages: BaseMessage[] = [
		new SystemMessage(options.system),
		...(options.history ?? []),
		new HumanMessage(options.userMessage),
	];

	const trace: ToolTraceEntry[] = [];
	let toolCalls = 0;

	// Hard upper bound on model turns as a second safety net.
	for (let turn = 0; turn < options.maxToolCalls + 3; turn++) {
		const budgetLeft = options.maxToolCalls - toolCalls;
		const response = (await (budgetLeft > 0
			? bound.invoke(messages)
			: model.invoke(messages))) as AIMessage;

		const text = contentToText(response.content);
		const calls = response.tool_calls ?? [];

		if (calls.length === 0) {
			return { finalText: text, trace, toolCalls, stoppedByLimit: false };
		}

		if (text && options.onThought) await options.onThought(text);
		messages.push(response);

		for (const call of calls) {
			const callId = call.id ?? `call_${toolCalls}`;
			if (toolCalls >= options.maxToolCalls) {
				messages.push(
					new ToolMessage({
						tool_call_id: callId,
						content:
							"Tool budget exhausted. Answer now with the information you already have.",
					}),
				);
				continue;
			}

			toolCalls++;
			const entry = await executeTool(toolMap, call.name, call.args);
			trace.push(entry);
			if (options.onToolCall) await options.onToolCall(entry);

			messages.push(
				new ToolMessage({
					tool_call_id: callId,
					content: entry.ok
						? serialiseResult(entry.result)
						: serialiseResult({ error: entry.error }),
				}),
			);
		}

		if (toolCalls >= options.maxToolCalls) {
			messages.push(
				new HumanMessage(
					"You have used all available tool calls. Give your final answer now without calling tools.",
				),
			);
		}
	}

	const final = (await model.invoke(messages)) as AIMessage;
	return {
		finalText: contentToText(final.content),
		trace,
		toolCalls,
		stoppedByLimit: true,
	};
};

const executeTool = async (
	toolMap: Map<string, AiTool<unknown>>,
	name: string,
	rawArgs: unknown,
): Promise<ToolTraceEntry> => {
	const tool = toolMap.get(name);
	if (!tool) {
		return { tool: name, args: rawArgs, ok: false, error: "Unknown tool" };
	}

	const parsed = tool.schema.safeParse(rawArgs ?? {});
	if (!parsed.success) {
		return {
			tool: name,
			args: rawArgs,
			ok: false,
			error: `Invalid arguments: ${parsed.error.issues
				.map((issue) => `${issue.path.join(".") || "args"}: ${issue.message}`)
				.join("; ")}`,
		};
	}

	try {
		const result = await tool.run(parsed.data);
		return { tool: name, args: parsed.data, ok: true, result };
	} catch (error) {
		return {
			tool: name,
			args: parsed.data,
			ok: false,
			error: error instanceof Error ? error.message : "Tool failed",
		};
	}
};

export const contentToText = (content: AIMessage["content"]) => {
	if (typeof content === "string") return content.trim();
	if (!Array.isArray(content)) return "";
	return content
		.map((part) =>
			typeof part === "string"
				? part
				: "text" in part && typeof part.text === "string"
					? part.text
					: "",
		)
		.join("")
		.trim();
};

export { AIMessage, HumanMessage };
