---
"@devicesdk/dashboard": patch
---

Dashboard robustness fixes:

- The device log/metrics stream follows a device switch: ids are passed as
  refs, buffered logs and status reset, and the socket reopens for the new
  device. Duplicate log ids within one connection are dropped (reconnect
  backfill still replays), and a failed watch upgrade without a close code
  (HTTP 401 before the handshake) probes the session once and redirects to
  login instead of reconnecting in a loop.
- Every API call has a timeout (60s, 300s for script uploads/deploys) merged
  with the caller's abort signal, kept armed while the response body is read so
  a stalled or cancelled body cannot land in the new view; metrics panels and
  the script editor abort stale requests and ignore responses for the device
  the user already left.
- The script tab state (editor, versions, dialogs) is extracted into
  `useScriptEditor` and fully reset on device switch, so the editor can no
  longer show - or deploy - the previous device's code.
- Router: a 401 on a stale bookmark preserves the redirect target for
  authenticated users; an unreachable server no longer presents as bad
  credentials (the guard re-probes on the next navigation and offers a Retry),
  login redirects respect `VUE_ROUTER_BASE`, and `redirect_uri` targets must be
  `http(s)` URLs.
- Token pages surface load failures with a retry banner, and token/snippet
  copy only reports success after the clipboard write resolves.
