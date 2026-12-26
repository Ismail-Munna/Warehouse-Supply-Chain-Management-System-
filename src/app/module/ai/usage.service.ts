import { CopilotRole } from "../../../generated/prisma/enums.js";
import config from "../../config/index.js";
import { prisma } from "../../lib/prisma.js";

const DAY_MS = 24 * 60 * 60 * 1000;

const cost = (promptTokens: number, completionTokens: number) =>
	config.llm_input_price || config.llm_output_price
		? Number(
				(
					(promptTokens * config.llm_input_price +
						completionTokens * config.llm_output_price) /
					1_000_000
				).toFixed(4),
			)
		: null;

/** Tokens and estimated spending for the last N days. */
const getUsage = async (days = 30) => {
	const since = new Date(Date.now() - days * DAY_MS);
	const answers = {
		role: CopilotRole.ASSISTANT,
		createdAt: { gte: since },
	} as const;
	const [copilot, agent] = await Promise.all([
		prisma.copilotMessage.aggregate({
			where: answers,
			_count: { _all: true },
			_sum: { promptTokens: true, completionTokens: true },
			_avg: { latencyMs: true },
		}),
		prisma.agentRun.aggregate({
			where: { startedAt: { gte: since } },
			_count: { _all: true },
			_sum: { promptTokens: true, completionTokens: true },
		}),
	]);
	const line = (
		uses: number,
		sum: { promptTokens: number | null; completionTokens: number | null },
	) => {
		const promptTokens = sum.promptTokens ?? 0;
		const completionTokens = sum.completionTokens ?? 0;
		return {
			uses,
			promptTokens,
			completionTokens,
			estimatedCostUsd: cost(promptTokens, completionTokens),
		};
	};
	return {
		days,
		copilot: {
			...line(copilot._count._all, copilot._sum),
			averageSeconds: copilot._avg.latencyMs
				? Number((copilot._avg.latencyMs / 1000).toFixed(1))
				: null,
		},
		restockAgent: line(agent._count._all, agent._sum),
	};
};

export const usageService = { getUsage };
