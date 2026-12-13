# mare-web

Official browser UI workbench plugin and Panel SDK for [mare](https://github.com/signalridge/mare) (`1.0.0`, requires Mare `>= 1.1.0`).

`mare-web` provides the browser workbench served at `/ui` by `mare --web` / `mare --web-listen`, along with the shared wire-node renderer (`@mare-web/node-renderer`) and sandboxed plugin panel SDK (`@mare-web/panel-sdk`).

## Quick start

Add `signalridge/mare-web` to `~/.config/mare/init.lua`:

```lua
mare.plugins.add {
  { "signalridge/mare-web" },
}
```

Sync plugins and start Mare with the web listener enabled:

```sh
mare plugin sync
mare --web
```

`mare` prints the local web URL (with its session auth token) and serves the built UI from the `web-ui` plugin package.

## Workspace layout

| Path | Description |
| --- | --- |
| [`app/`](app/) | SolidJS + Tailwind CSS v4 browser workbench communicating with Mare over WebSocket JSON-RPC 3.2. |
| [`packages/node-renderer/`](packages/node-renderer/) | `@mare-web/node-renderer` — wire-node, Markdown, Shiki syntax highlighting, and unified diff renderer. |
| [`packages/panel-sdk/`](packages/panel-sdk/) | `@mare-web/panel-sdk` — sandboxed iframe `PanelHost` / `PanelClient` protocol (`mare.panel/1`), theme sync, and build provenance verification. |
| [`plugins/web-ui/`](plugins/web-ui/) | Mare plugin manifest and Lua entry point serving the built static UI bundle. |

## Development

Requires [Bun](https://bun.sh/).

```sh
bun install --frozen-lockfile
bun run check                 # TypeScript checks across app, packages, and e2e
bun run test                  # Unit tests (node-renderer, panel-sdk, app, scripts)
bun run build                 # Production Vite build into plugins/web-ui/dist
bun run build:manifest        # Generate plugins/web-ui/web-build.json
bun run verify:manifest       # Verify plugins/web-ui/dist against web-build.json
bun run verify:rpc-types      # Check app/src/rpc/generated.ts matches schema.json
bun run verify:panel-sdk-parity
```

### Browser E2E

```sh
bun run e2e:panels            # Sandboxed PanelHost Playwright tests
```

To run the full real-Mare Playwright suite, build a `faux`-enabled `mare` binary (`cargo build --features faux -p mare-cli --bin mare`) and point `MARE_BIN` at it:

```sh
MARE_BIN=/path/to/mare bun run verify:rpc-schema
MARE_BIN=/path/to/mare bun run e2e:real
```

## License

[MIT](LICENSE). Bundled Nerd Font symbol glyphs retain their upstream [font license](app/src/assets/fonts/LICENSE).
