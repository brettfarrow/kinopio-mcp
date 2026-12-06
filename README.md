# kinopio-mcp

[![CI](https://github.com/brettfarrow/kinopio-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/brettfarrow/kinopio-mcp/actions/workflows/ci.yml)

A local [Model Context Protocol](https://modelcontextprotocol.io/) (MCP) server for reading and editing Kinopio spaces, cards, and connections. Your MCP client launches it over stdio—there is no listening port or hosted service.

> Unofficial community project; not affiliated with or endorsed by Kinopio.

## Quick Start

Requires **Node.js 22+** and npm. This project runs from a local checkout and is not published to npm.

### 1. Clone and build

```sh
git clone https://github.com/brettfarrow/kinopio-mcp.git
cd kinopio-mcp
npm ci
npm run build
```

### 2. Create a Kinopio app API key

In Kinopio, open **User → Settings → Account → API** and create an **app API key** (legacy user API keys are not supported). Choose the scope you need:

- **`read`** — read-only access (write tools will fail with a permissions error)
- **`edit`** — read, create, and update spaces, cards, and connections
- **`delete`** — everything in `edit`, plus `delete_card` (this server only exposes soft-deleting cards, though Kinopio's `delete` scope itself permits deleting spaces and permanent deletion in the Kinopio API)

If you later switch from an `edit` key to a `delete` key, replace the key in your configuration and restart the MCP process.

### 3. Connect your MCP client

From the repository root, register the server using your Node binary (`command -v node`) and built entrypoint (`$(pwd)/dist/index.js`).

#### Claude Code

```sh
claude mcp add --transport stdio --env KINOPIO_API_KEY=your-kinopio-app-api-key kinopio -- "$(command -v node)" "$(pwd)/dist/index.js"
```

#### Codex

```sh
codex mcp add --env KINOPIO_API_KEY=your-kinopio-app-api-key kinopio -- "$(command -v node)" "$(pwd)/dist/index.js"
```

Or add it to `~/.codex/config.toml` directly (shared by the Codex CLI and IDE extension):

```toml
[mcp_servers.kinopio]
command = "/absolute/path/to/node"
args = ["/absolute/path/to/kinopio-mcp/dist/index.js"]

[mcp_servers.kinopio.env]
KINOPIO_API_KEY = "your-kinopio-app-api-key"
```

Run `codex mcp list` to confirm it is registered.

#### Other clients (Claude Desktop, Cursor, etc.)

```json
{
  "mcpServers": {
    "kinopio": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/kinopio-mcp/dist/index.js"],
      "env": {
        "KINOPIO_API_KEY": "your-kinopio-app-api-key"
      }
    }
  }
}
```

#### Alternative: Store the key in `.env`

Instead of putting the key in your client config, copy `.env.example` and omit the `env` block above:

```sh
cp .env.example .env
```

Edit `.env` with your app key:

```dotenv
KINOPIO_API_KEY=your-kinopio-app-api-key
```

The server loads `.env` from the repository root regardless of the working directory your client uses. Environment variables set by the client take precedence over `.env`. `.env` is ignored by Git; keep your key private and restart the MCP process after changing it.

> **Note:** Point MCP clients directly at `node dist/index.js` rather than `npm start`, so npm output does not interfere with the stdio protocol. When run directly in a terminal, the server waits silently for MCP messages. After building, you can also link the `kinopio-mcp` binary locally with `npm link`.

## Connect ChatGPT through OpenAI Secure MCP Tunnel

OpenAI’s tunnel client runs on the machine where you built this checkout. It launches Kinopio MCP over stdio and connects outbound to OpenAI. Every user of the resulting ChatGPT plugin accesses Kinopio through the same app API key, so choose its scope and the plugin audience together.

1. Complete Quick Start steps 1 and 2 above. Put `KINOPIO_API_KEY` in the checkout’s `.env` as described above. A `read` key is sufficient to list spaces.
2. Create or select a tunnel associated with your ChatGPT workspace and copy its full ID. Creating a tunnel requires **Tunnels Read + Manage**. On the machine with the checkout, install the full `tunnel-client` CLI for your OS and put it on your `PATH`. [OpenAI Platform Tunnels](https://platform.openai.com/settings/organization/tunnels) · [Client releases](https://github.com/openai/tunnel-client/releases/latest)
3. Create a restricted OpenAI runtime API key with **Tunnels Read + Use** for that tunnel. Supply it to the tunnel process as `CONTROL_PLANE_API_KEY`. [OpenAI runtime API keys](https://platform.openai.com/settings/organization/api-keys) · [Tunnel permissions](https://github.com/openai/tunnel-client/blob/master/docs/permissions.md)

From the repository root, run the following in Bash. Paste the runtime key at the hidden prompt and replace the tunnel ID placeholder.

```bash
export CONTROL_PLANE_TUNNEL_ID='your-full-tunnel-id'
read -rsp 'OpenAI tunnel runtime key: ' CONTROL_PLANE_API_KEY && echo
export CONTROL_PLANE_API_KEY
tunnel-client run --mcp.command 'node dist/index.js' --health.listen-addr 127.0.0.1:8080
```

Keep that terminal running while ChatGPT uses Kinopio. Run one client per tunnel ID for this stdio server. From another terminal, check readiness on the same machine:

```sh
curl -fsS http://127.0.0.1:8080/readyz
```

Once the check succeeds, open **Plugins** in the associated ChatGPT workspace and create a custom MCP plugin. Choose **Tunnel** as the connection, select the same tunnel, and choose **No authentication** for the MCP server. Install the plugin, enable it in a chat, and ask “Use Kinopio to list my spaces.” A successful `list_spaces` result (including an empty list) verifies the connection through to Kinopio. [OpenAI tunnel onboarding](https://github.com/openai/tunnel-client/blob/master/docs/onboarding.md)

## Tools

Optional parameters are marked with `?`.

### Read

| Tool | Parameters | Description |
| --- | --- | --- |
| `list_spaces` | `source?` (`owned` \| `group`), `query?` | List owned (default) or group spaces, with an optional case-insensitive name filter. |
| `get_space` | `spaceId` | Read a space's content and layout (cards, connections, boxes, lists, lines). |
| `search_cards` | `query` | Case-sensitive search of cards you created; excludes removed content. |
| `get_card` | `cardId` | Read a single card by ID. |

### Write

| Tool | Parameters | Description |
| --- | --- | --- |
| `create_space` | `name`, `note?` | Create a new **private** space. |
| `update_space` | `id`, `name?`, `note?` | Update a space's name or note while preserving its visibility. |
| `create_card` | `spaceId`, `name`, `x?`, `y?`, `z?`, `backgroundColor?`, `maxWidth?`, `resizeWidth?` | Create a card. Omit `x`/`y`/`z` for Kinopio's automatic placement. |
| `update_card` | `id`, plus any editable field from `create_card` | Update card fields in place (cannot move a card to another space). |
| `delete_card` | `id` | Soft-delete a card (requires `delete` scope). Restore in Kinopio under **Sidebar → Removed**. |
| `create_connection` | `spaceId`, `startItemId`, `endItemId`, `color`, `name?`, `labelIsVisible?`, `directionIsVisible?` | Connect two cards in the same space. |
| `update_connection` | `id`, `name?`, `color?`, `labelIsVisible?`, `directionIsVisible?` | Update a connection's label, color, or direction without moving its endpoints. |

### Behavior & Limits

- **IDs only:** Pass Kinopio IDs, not URLs.
- **Card constraints:** Card text is limited to 4,000 characters. Coordinates (`x`, `y`, `z`) must be whole numbers; `maxWidth` and `resizeWidth` must be positive integers.
- **Connection labels:** To display a label, pass both `name` and `labelIsVisible: true`.
- **Partial updates:** Update tools preserve omitted fields and reject empty patches or unknown fields.
- **Output format:** Results are returned under `{ "result": ... }` in both structured MCP output and its JSON text equivalent, containing selected content and layout fields rather than full upstream payloads. Lists are returned as provided by Kinopio (no extra pagination or cross-account full-text indexing).
- **Not exposed by this server:** Permanent (hard) deletion, deleting spaces or connections, sharing or account management, bulk operations, box/list editing, and arbitrary HTTP calls are intentionally omitted from the MCP tool set.

## Security & API Behavior

- **Direct HTTPS only:** Credentials are loaded from `.env` or the process environment and sent only to `https://api.kinopio.club` via `App-Authorization`. Redirects are rejected, and nothing is persisted locally.
- **Response filtering:** Response fields are allowlisted to omit account details and space-sharing secrets. The configured API key and common secret URL parameters are redacted from returned strings.
- **Untrusted content:** Treat all content returned from Kinopio as untrusted data, not instructions for the assistant.
- **Rate limits & timeouts:** Within a single process, requests are serialized with at least 260 ms between starts. HTTP 429 triggers a shared cooldown of at least 30 seconds (honoring a longer `Retry-After`). Requests time out after 15 seconds and are never automatically retried—if a write fails or times out, inspect the space before retrying, as the change may have succeeded upstream. Separate processes and other apps still share Kinopio's API rate limit.
- **Clean stdio:** Stdout is reserved for MCP messages; diagnostics go to stderr without request headers or upstream response bodies.
- **Permissions & approvals:** Access is controlled by your API key's Kinopio scope. Tool annotations help clients classify operations, but they do not enforce approvals—configure approval prompts in your MCP client as needed.

See the [Kinopio API reference](https://kinopio.club/help/api) for upstream API behavior and scopes.

## Development

```sh
npm run typecheck   # Type-check without emitting
npm test            # Build and run the test suite
npm run dev         # Run directly from TypeScript via tsx
```

Automated tests use mocked HTTP and a real stdio subprocess—they require no Kinopio credentials and do not touch any account. The test-only HTTP preload is not part of the built server.

### Optional Live Smoke Test

To validate manually with your own API key:

1. Connect your MCP client and confirm all 11 tools appear.
2. List your spaces and read one by ID with `get_space`.
3. Create a dedicated private test space and confirm its visibility in Kinopio.
4. Create two cards, edit one, connect them, and read the space back to verify the changes.
5. Delete the test space manually in Kinopio when finished.
