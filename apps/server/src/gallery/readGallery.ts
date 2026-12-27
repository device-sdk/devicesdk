import { readFileSync } from "node:fs";
import type { Gallery } from "./gallery";

const DIR = `${import.meta.dir}/../../../../examples/gallery`;

/**
 * Reads the gallery from `examples/gallery`. Imported as a Bun macro, so the
 * result is part of the bundle and the Docker image does not need the files.
 */
export function readGallery(): Gallery {
	const gallery = JSON.parse(
		readFileSync(`${DIR}/gallery.json`, "utf8"),
	) as Gallery;
	for (const example of gallery.examples) {
		example.script = readFileSync(
			`${DIR}/src/devices/${example.id}.ts`,
			"utf8",
		);
	}
	return gallery;
}
