/**
 * Loopback, and the bridges of Docker and virtual machines: other computers
 * cannot reach the server at an address of these.
 */
export function isVirtualInterface(name: string): boolean {
	return /^(lo|docker|br-|veth|virbr)/.test(name);
}
