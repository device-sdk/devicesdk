---
title: devicesdk init
description: Create a new DeviceSDK project
sidebar:
  order: 999
---


## Usage

```bash
devicesdk init [project-name] [flags]
```

## Arguments

- `project-name` - Name of the project directory to create

## Flags

- `--template <name>` - Use a specific template (basic, multi-device, empty)
- `--no-git` - Skip initializing a git repository in the new project
- `--no-install` - Skip installing dependencies after scaffolding (offline/CI)
- `-y, --yes` - Non-interactive; required with `--json`
- `--json` - Emit NDJSON events and a final `{ ok, command, data }` envelope (requires an explicit project id and `--yes`)

## Description

Creates a new project directory with:
- `devicesdk.ts` - project configuration
- `src/devices/` - device entrypoint directory
- Example device code that uses `DeviceResponse`-typed `onMessage`
- `tsconfig.json` (strict) and `package.json`
- `.gitignore`
- `AGENTS.md` - version-matched guidance for AI coding agents working in the project
- `.cursor/rules/devicesdk.mdc` - Cursor rules pointing at `AGENTS.md`
- `.mcp.json` - points MCP-aware agents at this server's bundled `/mcp` endpoint
- `opencode.json` - OpenCode V2 MCP server config
- `tests/<device>.scenario.json` - starter scenario for the first template device
- `README.md` - quick reference for humans

`init` also creates the project on the configured DeviceSDK server. After
scaffolding it runs `git init` and installs dependencies with the invoking
package manager unless `--no-git` or `--no-install` is passed.

## Non-interactive Mode

```bash
devicesdk init my-project --yes
```

In JSON mode (`--json`) `init` never guesses: pass the project id positionally
and `--yes`. Add `--no-git --no-install` for offline or CI scaffolding; the
final envelope then reports `gitInitialized: false`, `dependenciesInstalled:
false` and `installSkipped: true`.

## Templates

### Basic (Default)
Single device with LED blink example:
```bash
devicesdk init my-project --template basic
```

### Multi-Device
Multiple device entrypoints:
```bash
devicesdk init my-project --template multi-device
```

### Empty
Minimal setup with no example code:
```bash
devicesdk init my-project --template empty
```

## Examples

Create with defaults:
```bash
devicesdk init my-iot-app
```

Create with specific template:
```bash
devicesdk init sensor-network --template multi-device
```

Create in current directory:
```bash
mkdir my-project && cd my-project
devicesdk init .
```

## Project Structure

After running `init`, your project will look like:

```
my-project/
├── devicesdk.ts          # Configuration
├── src/
│   └── devices/
│       └── my-device.ts  # Device entrypoint
├── AGENTS.md             # AI-agent guidance
├── .cursor/
│   └── rules/
│       └── devicesdk.mdc # Cursor rules
├── .mcp.json             # MCP config (points at this server's /mcp endpoint)
├── README.md             # Human-facing readme
├── .devicesdk/           # Build output (generated)
├── tsconfig.json
├── package.json
└── .gitignore
```

## Next Steps

After creating a project:

1. Navigate into the directory:
   ```bash
   cd my-project
   ```

2. Make changes and deploy:
   ```bash
   devicesdk deploy
   ```

## Related Commands

- [devicesdk deploy](/cli/deploy/) - Deploy your project
