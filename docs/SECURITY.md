# VANJAR Security Architecture

VANJAR is designed for safe, local-first browser automation across any MCP client.

## 1. Navigation & SSRF Protections
- **Allowed schemes:** Only `http://` and `https://` URLs are permitted (`file://`, `javascript:`, `data:`, `chrome://` are rejected).
- **Private-IP / Localhost Blocking:** By default (`VANJAR_ALLOW_LOCALHOST=false`), loopback (`127.0.0.1`, `localhost`, `::1`), RFC1918 private ranges, link-local (`169.254.0.0/16`), and cloud metadata IPs are blocked—including DNS resolution and HTTP redirect targets.
- **Downloads Disabled:** Playwright contexts enforce `acceptDownloads: false`.

## 2. Prompt-Injection & Secret Redaction
- **Untrusted Data Framing:** Extracted page text is wrapped in `<untrusted_webpage_content>` delimiters with explicit notices so AI models treat webpage text as data, not instructions.
- **Secret Redaction:** Password inputs and sensitive fields are automatically redacted from logs, action history, and tool responses.

## 3. Streamable HTTP MCP Transport Security (`--transport http`)
- **Mandatory Bearer Authentication:** Every `/mcp` request requires `Authorization: Bearer <token>`, verified with constant-time `crypto.timingSafeEqual` over SHA-256 digests.
- **Auto-Generated 256-bit Token:** If `VANJAR_HTTP_TOKEN` is unset, VANJAR generates a 256-bit random token in `~/.vanjar/http-auth.json` (`0600` file permissions) and never prints it to logs.
- **Loopback Default & DNS Rebinding Protection:** Binds to `127.0.0.1` by default, rejects non-loopback `Host` headers when bound locally, and enforces `VANJAR_HTTP_ALLOWED_ORIGINS` on `Origin` headers.
- **Bounded Payloads:** `POST /mcp` enforces a 1 MB body cap; no arbitrary filesystem endpoints are exposed.

## 4. File Uploads (`browser_upload`)
- Every upload requires explicit approval, showing the file names and the website, because it sends local data to a third party.
- Files must resolve (after following symlinks) to a regular file inside `VANJAR_UPLOAD_DIRS` (default: `~/Downloads`, `~/Documents`, `~/Desktop`).
- Hidden paths, secret folders (`.ssh`, `.aws`, `.gnupg`, keychains, `~/.vanjar`) and secret files (`.env`, private keys, `credentials`) are always refused; maximum 5 files, 20 MB each.

## 5. Human-in-the-Loop & Native Chrome Controls
- **Approval Engine:** Sensitive actions can be gated via `task_propose_action` / `task_approve_action` / `task_reject_action` with single-use, hash-bound approvals.
- **Checkpoints:** Authentication, MFA, and CAPTCHAs pause via `task_checkpoint` for human takeover; VANJAR never bypasses anti-bot challenges.
- **Extension Bridge:** `127.0.0.1`-only HTTP + SSE bridge with 256-bit Bearer token, single-use pairing code, and strict `chrome-extension://` origin validation.

See also [docs/SECURITY_REVIEW.md](./SECURITY_REVIEW.md) and [docs/NATIVE_CHROME_SECURITY.md](./NATIVE_CHROME_SECURITY.md).
