# runway

Mini TUI (built with [OpenTUI](https://opentui.com/)) that shows live usage for your
**Claude Max** and **Codex (ChatGPT)** subscriptions — weekly limits, extra usage
credits — plus your **Ollama Cloud** usage limits.

The interface follows your terminal's light/dark theme, including terminals set to
"system auto" that track the OS appearance (and it re-themes live when it changes).

## Requirements

- [Bun](https://bun.sh)
- A **Claude Code** session on this machine (the token is read from the macOS Keychain,
  entry `Claude Code-credentials`; fallback: `~/.claude/.credentials.json` or
  `CLAUDE_CODE_OAUTH_TOKEN`)
- A **Codex CLI** session (`codex login` creates `~/.codex/auth.json`)
- An **Ollama Cloud** session in Microsoft Edge, Chrome, or Brave on macOS.
  Runway automatically reads the Ollama session cookie using macOS Keychain.
  API-only mode is available with `OLLAMA_SOURCE=api` and `OLLAMA_API_KEY`.

## Usage

```bash
bun start            # or: bun src/index.ts
```

Keys: `r` refreshes (with a 10 s throttle), `q` or `Ctrl+C` quits.
Auto-refresh every 3 minutes; countdowns tick every second without refetching.

Optional global command: `make install` compiles and installs `runway` into
`~/.local/bin` (or elsewhere with `make install INSTALL_DIR=/usr/local/bin`).
You can also use `bun link`, which makes `runway` available on Bun's PATH.

## Where the data comes from

| Service | Endpoint | Auth |
|---|---|---|
| Claude Max | `GET https://api.anthropic.com/api/oauth/usage` | Bearer from the Keychain + `anthropic-beta: oauth-2025-04-20` + `User-Agent: claude-code/<v>` |
| Codex | `GET https://chatgpt.com/backend-api/wham/usage` | Bearer from `~/.codex/auth.json` + `chatgpt-account-id` header |
| Codex reset expiries | `GET https://chatgpt.com/backend-api/wham/rate-limit-reset-credits` | Same as Codex usage |
| Ollama Cloud (default) | `GET https://ollama.com/dashboard` (legacy fallback: `/settings`) | Ollama browser session, decrypted with macOS Keychain |
| Ollama Cloud (API-only) | `GET https://ollama.com/api/usage` | Bearer from `OLLAMA_API_KEY` when `OLLAMA_SOURCE=api` |

If the Codex token expires, it's refreshed against `https://auth.openai.com/oauth/token`
(same flow and client id as the official CLI) and persisted to `auth.json`.

### Ollama browser session

Sign in at https://ollama.com/settings in Edge, Chrome, or Brave. Runway checks those
browsers in that order, including their Default and numbered profiles. It recognizes
`wos-session` (including split cookies) and legacy names such as `__Secure-session`.
macOS may prompt for access to the browser's Safe Storage Keychain item.

Only Ollama session cookies are read and decrypted; cookie databases are opened
read-only. Cookies stay in memory and are sent only to `https://ollama.com/dashboard` and `https://ollama.com/settings`,
without following redirects. Runway does not save them or require copying them into
`.env`. It rereads the browser session on refresh and tries another session if one has
expired. If none works, sign in again in your browser and refresh Runway.

Monthly plans show dollars used, included credits, and the refill date (or reset countdown when available); legacy
plans show session and weekly percentages. Monthly pace is omitted because a plan
migration can create a partial billing period with an unknown start date.

To disable all browser-cookie access, set `OLLAMA_SOURCE=api` and `OLLAMA_API_KEY`
in your shell or local `.env`. API-only mode works without a browser session.
Automatic cookie import currently supports macOS Chromium browsers only.

## Caveats

- **Internal/undocumented endpoints**: they're the same ones used by Claude Code's
  `/usage` and Codex's `/status`, but they can change without notice. They're read-only:
  the worst that can happen is the CLI shows an error.
- **Don't lower the 180 s polling** for Claude or drop the `User-Agent: claude-code/...`:
  without it, the endpoint returns 429 persistently.
- The Claude token expires every ~60 min and Claude Code refreshes it on use; if you see
  "Token expired", open Claude Code.
- The Codex refresh token **rotates** on every refresh: don't share `auth.json` across
  machines at the same time.
- ChatGPT no longer has a 5h session window: the primary window **is** the weekly one
  (`limit_window_seconds: 604800`, `secondary_window: null`). Row labels follow
  `limit_window_seconds`, so the panel stays correct if the 5h window ever comes back,
  and all banked reset credits remain visible even when none applies to the current
  window. When available, the panel also counts down to the next credit expiration.
- Claude's extra usage arrives in cents of a dollar; it's shown as `$used / $limit`.
- On ChatGPT Team/Business plans, Codex credits are a shared workspace pool and the API
  returns `balance: null` — the balance is only visible on the admin's billing page at
  chatgpt.com. The panel shows the pool status and today's activity
  (from `wham/profiles/me`).
- Ollama's portal markup and usage endpoint are undocumented and can change.
  In API-only mode, its usage endpoint may return
  request history instead of quota windows. In that case Runway shows the request
  count for the returned range and “Quota: Not provided by API”. Request counts
  cannot determine quota percentages. Session, weekly, and monthly limits are shown
  when the API supplies them.
- Keys and tokens are only sent to `api.anthropic.com`, `chatgpt.com`,
  `auth.openai.com`, and `ollama.com`. No telemetry, no third parties.
