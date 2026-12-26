type Node = {
	id: string;
	code: string;
	type: string;
	parentId: string | null;
};

export type BinPath = {
	zone: string;
	rack: string;
	shelf: string;
	bin: string;
};

/** Names of the zone, rack and shelf above each bin. */
export const binPaths = (locations: Node[]) => {
	const byId = new Map(locations.map((location) => [location.id, location]));
	const paths = new Map<string, BinPath>();
	for (const bin of locations) {
		if (bin.type !== "BIN") continue;
		const shelf = bin.parentId ? byId.get(bin.parentId) : undefined;
		const rack = shelf?.parentId ? byId.get(shelf.parentId) : undefined;
		const zone = rack?.parentId ? byId.get(rack.parentId) : undefined;
		paths.set(bin.id, {
			zone: zone?.code ?? "",
			rack: rack?.code ?? "",
			shelf: shelf?.code ?? "",
			bin: bin.code,
		});
	}
	return paths;
};

// "R2" comes before "R10".
const natural = new Intl.Collator("en", { numeric: true });
const rackKey = (path: BinPath) => `${path.zone}\u0000${path.rack}`;

/**
 * Orders stops so a picker walks up one rack and back down the next, instead
 * of returning to the start of every aisle. `racks` is every rack in the
 * warehouse, so the direction of a rack stays the same for every order.
 */
export const walkingOrder = <T extends { path: BinPath }>(
	stops: T[],
	racks: BinPath[] = stops.map((stop) => stop.path),
): T[] => {
	const compareRacks = (left: BinPath, right: BinPath) =>
		natural.compare(left.zone, right.zone) ||
		natural.compare(left.rack, right.rack);
	const position = new Map<string, number>();
	for (const rack of [...racks].sort(compareRacks)) {
		if (!position.has(rackKey(rack)))
			position.set(rackKey(rack), position.size);
	}
	return [...stops].sort((left, right) => {
		const leftRack = position.get(rackKey(left.path)) ?? 0;
		const rightRack = position.get(rackKey(right.path)) ?? 0;
		if (leftRack !== rightRack) return leftRack - rightRack;
		const direction = leftRack % 2 ? -1 : 1;
		return (
			direction *
			(natural.compare(left.path.shelf, right.path.shelf) ||
				natural.compare(left.path.bin, right.path.bin))
		);
	});
};
