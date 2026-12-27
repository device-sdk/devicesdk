---
title: Sharing a project
description: Let another account of your DeviceSDK server view or edit one of your projects - what each role can do, how to add and remove people, and what sharing does not protect.
sidebar:
  order: 5
---

A project belongs to the account that created it. The owner can share it with other accounts of the same server, for example with your family or a colleague.

## Share a project

1. The other person needs an account on your server. If you [closed the sign-ups](/guides/security/#closing-sign-ups), open them for that moment.
2. Open the project in the dashboard, then **Settings**.
3. Under **People**, type the email of the person, choose the access and select **Share**.

The project is now in the project list of that person. The change works at once, also when you change the access or remove the person.

## What each role can do

| | Can view | Can edit | Owner |
| --- | --- | --- | --- |
| See the devices, values, charts, logs, scripts and storage | Yes | Yes | Yes |
| Use the controls of the [Panel](/guides/panels/), run methods, send commands | No | Yes | Yes |
| Deploy scripts, change variables, alerts and settings, add devices | No | Yes | Yes |
| Flash boards and update their firmware | No | Yes | Yes |
| Delete the project or a device | No | No | Yes |
| Manage webhooks and device tokens | No | No | Yes |
| Share the project | No | No | Yes |

Nobody can read the values of environment variables, not even the owner. The scripts and their storage are visible to everybody in the project, so do not put passwords there.

The roles are the same in the API, the CLI, Home Assistant and [MCP](/mcp/). A token has the access of the account that created it, and its [scopes](/concepts/auth/#scope-reference) can only make that smaller.

## Good to know

- **Sharing does not protect you from a person with bad intentions.** Every account can run scripts on the server, and a script can read all its files. See [Security](/guides/security/#account-model).
- A person cannot have two projects with the same slug. If they already have a project with that slug, you cannot share yours with them.
- To leave a project that is shared with you, open its **Settings** and select **Leave**.
- When the owner deletes the account, its projects are deleted for everybody.
- The device keeps working when you remove the person who flashed it.

## With the API

```bash
# Share, or change the access
curl -X PUT "$DEVICESDK_API_URL/v1/projects/home/members" \
  -H "Authorization: Bearer $DEVICESDK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"email": "ana@example.com", "role": "view"}'

# The people, with their user_id
curl "$DEVICESDK_API_URL/v1/projects/home/members" \
  -H "Authorization: Bearer $DEVICESDK_TOKEN"
```

To share or remove, the token needs the `admin` scope. `DELETE /v1/projects/home/members/<user_id>` removes a person. An agent uses `devicesdk_share_project`, `devicesdk_list_members` and `devicesdk_remove_member`.
