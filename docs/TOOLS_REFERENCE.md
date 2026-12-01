# VANJAR MCP Tools Reference (40 Tools)

## Browser Core (13 Tools — Isolated Playwright)
| Tool | Purpose | Key Parameters |
| --- | --- | --- |
| `browser_open` | Navigate to `http://` or `https://` URL | `url`, `waitUntil?`, `timeoutMs?`, `session_id?`, `task_id?` |
| `browser_read_page` | Read cleaned visible text (`<untrusted_webpage_content>`) | `session_id?`, `task_id?` |
| `browser_click` | Click element by selector or accessible locator | `selector?`, `role?`, `name?`, `label?`, `placeholder?`, `text?`, `session_id?`, `task_id?` |
| `browser_type` | Type into input (passwords redacted, never auto-submits) | `...target`, `text`, `clearFirst?`, `delayMs?` |
| `browser_fill` | Fill multiple form fields without submitting | `fields: [{ selector, value }]` |
| `browser_scroll` | Scroll page or bring selector into view | `direction?`, `amount?`, `selector?` |
| `browser_screenshot` | Capture PNG screenshot | `fullPage?`, `selector?` |
| `browser_get_tabs` | List open tabs in session | `session_id?` |
| `browser_switch_tab` | Switch active tab | `index?`, `urlContains?`, `titleContains?` |
| `browser_extract` | Extract structured JSON fields | `fields: [{ name, selector, attribute?, multiple? }]` |
| `browser_wait` | Bounded wait for selector, URL, or load state (`networkidle` on busy sites returns `networkIdle: false` once loaded) | `selector?`, `state?`, `urlContains?`, `loadState?`, `timeoutMs?` |
| `browser_upload` | Attach local files to a file input or file picker. **Always requires approval**; files must be inside `VANJAR_UPLOAD_DIRS` (default Downloads, Documents, Desktop); hidden/secret files and files over 20 MB are refused. Does not submit the form | `file_paths`, `selector?`/`role?`/`name?`/`label?`/`text?`, `task_id`, `timeoutMs?` |
| `browser_back` | Navigate back safely | `timeoutMs?` |
| `browser_stop` | Immediately cancel active operation | `session_id?`, `task_id?` |

## Session Management (4 Tools)
- `session_create` (`name?`, `headless?`, `persistent?`, `makeDefault?`)
- `session_list`
- `session_close` (`session_id`)
- `session_switch` (`session_id`)

## Observation, Indexed Action & Verification (3 Tools)
- `browser_observe` (`session_id?`, `task_id?`, `maxElements?`)
- `browser_action` (`action`, `element_index?`, `value?`, `direction?`, `amount?`, `observation_id?`)
- `browser_verify` (`expectedUrlContains?`, `expectedTitleContains?`, `expectedSelectorVisible?`, `expectedTextPresent?`, `inputCheck?`, `checkboxCheck?`, `selectCheck?`)

## Autonomous Task, Plan, Memory & Approval (12 Tools)
- `task_create`, `task_status`, `task_history`, `task_control`
- `task_plan` (`operation`: `set` | `get` | `add_steps` | `update_step` | `reorder_pending`)
- `task_next_step`, `task_checkpoint`, `task_resume`, `task_summary`
- `task_propose_action`, `task_approve_action`, `task_reject_action`

## Native Chrome Mode (7 Tools — Consented Chrome Tab)
- `native_chrome_tabs` — List eligible HTTP(S) tabs
- `native_chrome_select_tab` (`display_tab_id`, `task_id?`)
- `native_chrome_permissions` (`display_tab_id?`, `operation`: `get` | `revoke`)
- `native_chrome_observe` (`display_tab_id?`, `task_id?`)
- `native_chrome_action` (`action`, `element_index?`, `value?`, `observation_id?`, `isExternal?`) — High-risk actions require `ApprovalManager` approval
- `native_chrome_verify` (`display_tab_id?`, `task_id?`, `...checks`)
- `native_chrome_deselect` (`task_id?`)
