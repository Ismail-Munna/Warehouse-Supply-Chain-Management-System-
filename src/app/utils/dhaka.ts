const DAY_MS = 24 * 60 * 60 * 1000;
// Bangladesh is UTC+6 all year, with no daylight saving.
const OFFSET_MS = 6 * 60 * 60 * 1000;

/** The calendar date in Dhaka, as YYYY-MM-DD. */
export const dhakaDate = (date = new Date()) =>
	new Date(date.getTime() + OFFSET_MS).toISOString().slice(0, 10);

/** The moment a Dhaka calendar day starts. */
export const dhakaDayStart = (day: string) => new Date(`${day}T00:00:00+06:00`);

/** The moment a Dhaka calendar day ends. */
export const dhakaDayEnd = (day: string) =>
	new Date(dhakaDayStart(day).getTime() + DAY_MS - 1);
