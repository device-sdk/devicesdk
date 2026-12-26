---
title: devicesdk build
description: "Typecheck and bundle device scripts with devicesdk build, and regenerate the devicesdk-env.d.ts types: flags, output, common errors"
sidebar:
  order: 999
---

`devicesdk build` typechecks and bundles your device scripts without sending them anywhere. You rarely need it: [`deploy`](/cli/deploy/), [`test`](/cli/test/) and [`dev`](/cli/dev/) bundle the scripts themselves. Use it in CI, to look at the bundle, or to refresh the types after you add a device.

## Usage

```bash
devicesdk build
devicesdk build --device thermostat --minify
```

## Flags

| Flag | Description | Default |
|---|---|---|
| `-d, --device <id>` | Build one device | all devices |
| `-o, --outdir <path>` | Output directory | `.devicesdk/build` |
| `--minify` | Make the output smaller | off |
| `--sourcemap` | Create source maps | off |
| `-c, --config <path>` | Path of `devicesdk.ts` | [searched](/cli/#which-project-and-device-a-command-uses) |
| `--skip-typecheck` | Don't check the types | off |
| `--json` | Print a [JSON document](/cli/#machine-readable-output) | off |

## What it does

1. Writes `devicesdk-env.d.ts` next to `devicesdk.ts`. It has the types of your devices, so your editor completes `this.env.DEVICES["sensor-1"].method()`.
2. Checks the types with the `typescript` package of your project. If the package is missing, the check is skipped with a warning.
3. Bundles the `main` file of each device into `<outdir>/<device-id>.js`, as an ES module.

A bundle can have up to 1 MB. The command exits with code `5` when the typecheck or a bundle fails.

## Common errors

| Error | Fix |
|---|---|
| `Class "X" must be exported as a named export` | Write `export class X`, not `export default class X` |
| `Main file not found` | Correct `main` in `devicesdk.ts`. The path is relative to that file |
| `Script exceeds maximum size of 1MB` | Remove dependencies you don't need, or use `--minify` |
| `Typecheck failed` | Fix the lines it lists. With `--json` they are in `error.details.diagnostics` |

## Related

- [Device entrypoints](/concepts/entrypoints/) - what a device script looks like
- [The devicesdk.ts file](/cli/init/#the-devicesdkts-file) - `main`, `className` and the other fields
