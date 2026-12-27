/** Function names and addresses of a 32-bit little endian ELF file. */
export function symbols(file) {
	const result = new Map();
	const sections = file.readUInt32LE(32);
	const section = (index) => {
		const at = sections + index * file.readUInt16LE(46);
		return {
			type: file.readUInt32LE(at + 4),
			offset: file.readUInt32LE(at + 16),
			size: file.readUInt32LE(at + 20),
			link: file.readUInt32LE(at + 24),
		};
	};
	for (let i = 0; i < file.readUInt16LE(48); i++) {
		const { type, offset, size, link } = section(i);
		if (type !== 2) continue; // SHT_SYMTAB
		const names = section(link).offset;
		for (let at = offset; at < offset + size; at += 16) {
			if ((file[at + 12] & 0xf) !== 2) continue; // STT_FUNC
			const start = names + file.readUInt32LE(at);
			const name = file.toString("latin1", start, file.indexOf(0, start));
			result.set(name, (file.readUInt32LE(at + 4) & ~1) >>> 0);
		}
	}
	return result;
}
