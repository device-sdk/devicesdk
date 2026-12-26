---
title: Concepts
description: How DeviceSDK works - device scripts, the Device API, schedules, state, variables, versions, tokens and limits. A list of all the concept pages.
sidebar:
  order: 0
---

These pages explain the parts of DeviceSDK. To get a board running first, start with the [Quickstart](/quickstart/).

## Write scripts

- **[Device entrypoints](/concepts/entrypoints/)** The class of a script: its hooks, `this.env`, your own methods and errors.
- **[Device API reference](/concepts/device-api/)** Every method of `this.env.DEVICE`, with its arguments, limits and boards.
- **[Cron scheduling](/concepts/cron-scheduling/)** Run code at fixed times, in your time zone.
- **[Emit state](/concepts/emit-state/)** Publish values for the dashboard, Home Assistant and alerts.
- **[Environment variables](/concepts/env-vars/)** Keep API keys and settings out of your code.

## Manage devices

- **[Script versioning](/concepts/versioning/)** What a deploy creates, how to go back, and automatic rollback.
- **[Device KV from outside](/concepts/kv-inspector/)** Read and change the saved data of a script without a deploy.
- **[Project and device identifiers](/concepts/identifiers/)** Slugs, their rules and where they are used.

## Understand the server

- **[Platform architecture](/concepts/architecture/)** What runs where, and what happens when something fails.
- **[Authentication and token scopes](/concepts/auth/)** Accounts, tokens and what each scope allows.
- **[Rate limits](/concepts/rate-limits/)** Limits on logins and MCP tools, and how to handle a 429.
