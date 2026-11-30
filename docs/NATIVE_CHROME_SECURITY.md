# Native Chrome Security Model (`v0.6.0`)

## Threat Model & Controls
| Threat | Mitigation |
| --- | --- |
| **Unauthorized / Unselected Tab Access** | `NativeChromeManager.assertAuthorizedFor` requires `extensionConnected`, `selected === true`, `consentGranted === true`, and matching `displayTabId`. |
| **Cross-Tab Access / Tab Confusion** | `displayTabId` is a SHA-256-derived handle; `assertAuthorizedFor(..., expectedDisplayTabId)` rejects mismatches (`PERMISSION_DENIED`). |
| **Permission Escalation** | Extension uses `optional_host_permissions: ["http://*/*", "https://*/*"]` instead of permanent `<all_urls>`; `observe_only` blocks interactions; `restricted` blocks all access. |
| **Stale Observations / Navigation** | `syncTabs` invalidates `latestObservation` on URL change or tab closure; `domExecutor` verifies `[data-vanjar-obs]` token before acting. |
| **Sensitive DOM Extraction** | `observeNativeDom` and `verifyNativeDom` never read `document.cookie`, `localStorage`, `sessionStorage`, or `input[type="password"]`; `NativeChromeManager` flags OTP/MFA/payment/password fields as `isSensitive`. |
| **Prompt Injection** | Webpage text is wrapped in `<untrusted_webpage_content>` delimiters and scrubbed by `redactSecrets`. |
| **Unapproved External Actions** | `native_chrome_action` runs `classifyActionRisk` and routes high-risk/external actions through `ApprovalManager` (single-use, proposal-hash-bound). |
| **Arbitrary JS / Navigation / Shell** | Only fixed functions (`observeNativeDom`, `executeNativeAction`, `verifyNativeDom`) run via `chrome.scripting.executeScript`; no `eval`, no arbitrary URL navigation, no shell/FS access. |
| **Human Takeover Bypass** | `setManualTakeover(true)` invalidates observations and blocks all `observe`/`interact` calls until explicitly resumed. |
