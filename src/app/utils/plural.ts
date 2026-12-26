/** plural(2, "unit") → "2 units" */
export const plural = (value: number, one: string, many = `${one}s`): string =>
	`${value} ${value === 1 ? one : many}`;
