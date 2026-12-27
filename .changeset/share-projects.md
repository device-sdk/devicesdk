---
"@devicesdk/server": minor
"@devicesdk/dashboard": minor
"@devicesdk/cli": patch
"@devicesdk/docs": patch
---

Share a project with other accounts of the server. With view access a person sees the devices, values, logs and scripts; with edit access they also deploy, control the devices and change the settings. Only the owner deletes, shares and manages webhooks and device tokens. The dashboard, the API (`/v1/projects/:projectId/members`) and the MCP tools (`devicesdk_share_project`, `devicesdk_list_members`, `devicesdk_remove_member`) all do it.
