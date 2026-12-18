# Expose the preview server only within the tailnet

## 1. Start the preview server with the tailnet origin allowed

The preview server only accepts saves and live updates (WebSocket) from origins it knows. By default that is
`http://localhost:<port>` and the other loopback names. Opened through `tailscale serve`, the page origin is
`https://<マシン名>.<tailnet 名>.ts.net`, so the server must be told about it **when it starts**. Without this,
the page still displays, but every save and live update is refused (HTTP 403).

- Read `tailscale.dnsName` from doctor (for example `box.example-tailnet.ts.net`; drop a trailing `.`).
  The allowed origin is `https://<dnsName>`. If `dnsName` is null, finish login first (doctor-and-install.md).
- Start the server with that origin (default port: 4567). Set `dns_name` to the value from doctor and run the command that matches your launcher.
  ```
  dns_name=box.example-tailnet.ts.net
  AKARI_PREVIEW_ALLOWED_ORIGINS="https://$dns_name" ./akari.sh --preview
  akari preview --port 4567 --allow-origin "https://$dns_name"
  ```
  `AKARI_PREVIEW_ALLOWED_ORIGINS` takes a comma-separated list and works with every launcher.
  `--allow-origin` can be repeated. Give `scheme://host[:port]` only: no path, no `*`.
  An origin in the wrong form stops the server at startup with a message.
- If a server is already running without the origin (doctor's `preview.listening` is true), stop it and start
  it again as above. The origin cannot be added to a running server.
- Do not use `--host 0.0.0.0` for this. `tailscale serve` forwards to `localhost`, so the default bind is enough.
- Rerun doctor and verify `preview.listening: true`.

What the server accepts with the origin allowed (both `tailscale serve` behaviours work):

- Host: the loopback names, plus the host name of each allowed origin (when the relay keeps the original
  `Host: <dnsName>`)
- Origin on writes and WebSocket: no Origin (CLI, agents), an allowed origin (also when the relay rewrites
  `Host` to `localhost`), or the same HTTP origin as a directly accessed preview
- Anything else gets 403, as before

## 2. Configure serve (approval required — hard rule 4)

Before execution, present all 3 items — command, effect, and how to undo it — and obtain approval:

```
tailscale serve --bg 4567
```

- Effect: `https://<マシン名>.<tailnet 名>.ts.net` → `localhost:4567` forwarding
  (the existing placeholders mean machine name and tailnet name).
  **Only devices within the tailnet can reach it**; it is not exposed to the public internet.
  This differs from funnel, which hard rule 1 excludes.
- Undo: `tailscale serve reset` (remove all serve settings).
- Older CLIs may use different `serve` syntax. If it errors, check `tailscale version` and use the syntax
  for that version in the official serve documentation. The target is still only the preview server — hard rule 2.

## 3. Establish the URL and check viewing

- Rerun doctor → verify `serve.configured: true` and `serveUrl`.
- Ask the user to open `serveUrl` on the phone (Tailscale on) and verify that the preview appears.
  Also ask for one small edit (for example move a caption) and confirm on the Mac that `edit.json` or
  `captions.json` changed. Displaying alone does not prove that saves pass.
- If the preview shows but saves fail (403, or the page keeps reconnecting), the server was started without
  the origin, or with a different one. `serveUrl` and the allowed origin must match exactly. Restart as in step 1.
- If it cannot open, troubleshoot in this order:
  1. Is phone-side Tailscale on? (Most frequent cause.)
  2. **If it stalls at the TLS handshake, check certificates.** Verify HTTPS Certificates is enabled in the admin console.
     If enabled but still failing, run `tailscale cert <dnsName>` on its own and read the ACME error body.
     An invalid issuance is a tailnet issue, not a serve configuration mistake.
  3. Is the machine asleep? (Sleeping removes it from the tailnet.)

## 4. Serve approval reports (when needed)

If approval gates will run on the phone, also serve the decision-cards report helper.
**The allowlist contains only these 2 services: the preview server and this helper** (hard rule 2).

1. Start the helper (`<port>` is an available port; stdout prints `HELPER: http://localhost:<port>/`):
   ```
   node packages/decision-cards/report-helper.mjs <report.html のパス> --port <port>
   ```
2. Configure serve (approval required — hard rule 4). Present the command, effect, and undo method; obtain approval:
   ```
   tailscale serve --bg --https=8443 <port>
   ```
   - Effect: `https://<マシン名>.<tailnet 名>.ts.net:8443` → `localhost:<port>`, tailnet-only
     (the existing placeholders mean machine name and tailnet name).
   - Fixing the external port at 8443 means **the URL pasted in chat remains valid** even if the helper's internal
     port changes between launches.
   - Undo: `tailscale serve --https=8443 off` (leaves the preview service running).
3. Open it on the phone and operate 1 card → verify on the Mac that `<report.html>.decisions.json` actually updates.
   **Do not claim completion just because it displays** (hard rule 6).
