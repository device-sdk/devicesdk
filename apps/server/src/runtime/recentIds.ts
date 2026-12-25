/** The last `limit` ids added: a response that never comes is forgotten. */
export class RecentIds {
	private readonly ids = new Set<string>();

	constructor(private readonly limit: number) {}

	add(id: string): void {
		this.ids.add(id);
		if (this.ids.size > this.limit) {
			// A Set iterates in insertion order.
			for (const oldest of this.ids) {
				this.ids.delete(oldest);
				break;
			}
		}
	}

	/** Removes an id. False when it is not there. */
	delete(id: string): boolean {
		return this.ids.delete(id);
	}

	clear(): void {
		this.ids.clear();
	}
}
