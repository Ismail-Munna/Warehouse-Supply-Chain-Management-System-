const UNIT_SECONDS: Record<string, number> = {
	s: 1,
	m: 60,
	h: 60 * 60,
	d: 24 * 60 * 60,
	w: 7 * 24 * 60 * 60,
};

export const parseDurationToSeconds = (
	value: string | undefined,
	fallbackSeconds: number,
): number => {
	if (!value) return fallbackSeconds;

	const trimmed = value.trim().toLowerCase();

	if (/^\d+$/.test(trimmed)) {
		return Number(trimmed);
	}

	const match = /^(\d+)\s*([smhdw])$/.exec(trimmed);
	if (!match) return fallbackSeconds;

	const amount = Number(match[1]);
	const unit = match[2];
	const multiplier = UNIT_SECONDS[unit];

	if (!Number.isFinite(amount) || !multiplier) return fallbackSeconds;

	return amount * multiplier;
};
