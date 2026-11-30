# VANJAR Demo Workflow

Run the built-in zero-network self-test demo to verify Playwright Chromium, SQLite persistence, and the `Observe → Plan → Act → Verify → Report` loop:

```bash
node dist/index.js demo
```

Expected output:
```json
{
  "demo": "passed",
  "taskId": "task_...",
  "outcome": "Completed",
  "verified": "verified",
  "stepsExecuted": 5
}
```
