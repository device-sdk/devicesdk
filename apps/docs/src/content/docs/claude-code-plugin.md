---
title: Claude Code plugin
description: Install the DeviceSDK plugin for Claude Code - connects /mcp on your server and adds seven skills and the read-only device-doctor agent
sidebar:
  order: 29
---

The DeviceSDK plugin connects Claude Code to your own server and teaches it how
to set up, deploy and debug devices. Without the plugin you can still
[connect the MCP server alone](/agent-setup/#claude-code).

## Install

In Claude Code, add the DeviceSDK repository as a marketplace and install the
plugin:

```text
/plugin marketplace add device-sdk/devicesdk
/plugin install devicesdk@devicesdk
```

Or from a terminal:

```bash
claude plugin marketplace add device-sdk/devicesdk
claude plugin install devicesdk@devicesdk
```

The plugin is not in the official Anthropic directory, so the marketplace step is
necessary.

## Configure your server

Claude Code asks for three values. Most people fill in only the first:

| Value | When | Example |
| --- | --- | --- |
| **DeviceSDK MCP URL** | Required. HTTPS or `localhost`. | `https://devicesdk.local:8080/mcp` |
| **Plain-HTTP LAN MCP URL** | Only for a development server on plain HTTP. | `http://192.168.1.50:8080/mcp` |
| **Static API token** | Only together with the LAN URL. | From the **API Tokens** page of the dashboard |

With an HTTPS URL, Claude Code opens the browser so you can sign in. Your
computer must [trust the certificate](/agent-setup/#trust-the-certificate) of the
server first.

Fill in both the LAN URL and the token, or neither. The scopes that a token can
have are in [Use an API token](/agent-setup/#use-an-api-token). To change the
values later:

```text
/plugin configure devicesdk@devicesdk
```

To check the connection, ask Claude to call `devicesdk_whoami`.

## Skills

Claude picks a skill by itself. You can also call one as a command, for example
`/devicesdk:devicesdk-deploy`.

| Skill | Use it to |
| --- | --- |
| `devicesdk-onboard` | Create a project and a device, flash it and deploy a first script |
| `devicesdk-deploy` | Build, test, plan, deploy and verify, or roll back |
| `devicesdk-debug` | Find out why a device or script fails |
| `devicesdk-api` | Work with the REST API |
| `devicesdk-cli` | Look up CLI commands and the project layout |
| `devicesdk-firmware` | Choose a board, flash it and update its firmware |
| `devicesdk-overview` | Understand how the parts fit together |

The skills ask for your approval before a deploy, a hardware command or a
delete.

## The device-doctor agent

`device-doctor` is a subagent that finds out why a device is offline or fails.
It can only read: it has no tools that change something. Ask, for example: "Use
device-doctor to check why `lamp` is offline".

## Work on the plugin

The source is in `plugins/devicesdk/` in the
[repository](https://github.com/device-sdk/devicesdk). Try and check a local copy
with:

```bash
claude --plugin-dir ./plugins/devicesdk
claude plugin validate ./plugins/devicesdk
```

## Next steps

- [MCP server](/mcp/) - all tools and how confirmations work.
- [Agent setup](/agent-setup/) - OpenCode, Cursor and VS Code.
