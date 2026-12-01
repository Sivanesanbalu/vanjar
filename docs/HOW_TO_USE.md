# How to use VANJAR

VANJAR lets your AI assistant (Claude, Cursor, Antigravity and other MCP apps) use a real web browser: open pages, read them, click, type, fill forms, and check that each step worked. Risky clicks such as pay, delete, send or submit **wait for your approval** first.

It runs on your own computer. Your browser, logins and data stay with you.

---

## 1. Install (one time)

You need **Node.js 22.5 or newer**.

```bash
npm install -g @sivanesan90007/vanjar
npx playwright install chromium
vanjar doctor
```

`vanjar doctor` should show 8 `[PASS]` lines.

## 2. Connect it to your AI app

| App | Command |
|---|---|
| Claude Desktop | `vanjar setup --client claude-desktop`, then quit and reopen Claude |
| Claude Code | `/plugin marketplace add Sivanesanbalu/vanjar` then `/plugin install vanjar@vanjar` |
| Antigravity | `vanjar setup --client antigravity`, then reload Antigravity |
| Cursor | `vanjar setup --client cursor` |
| Other MCP apps | `vanjar setup --client generic` prints a config to copy |

## 3. Try it: three test messages

Type these to your AI app.

**A. Read a page**
> Use vanjar to open https://example.com and tell me the page heading.

**B. Pull data from a page**
> Use vanjar to open https://news.ycombinator.com and list the top 3 story titles.

![VANJAR extracting Hacker News titles](screenshots/extract-hacker-news.png)

**C. Safety check (the approval gate)**
> Use vanjar: create a task, open https://the-internet.herokuapp.com/add_remove_elements/, click "Add Element", then click "Delete".

VANJAR clicks "Add Element", but **holds "Delete"** and asks for approval:

```
browser_click "Delete" -> status=waiting_for_approval, executed=false
reason: High-risk destructive action detected. Explicit user approval is required.
```

| Held, waiting for you | After you approve |
|---|---|
| ![Delete button still there](screenshots/approval-gate-1-held.png) | ![Delete button gone](screenshots/approval-gate-2-after-approval.png) |

## 4. A real task: applying for a job on LinkedIn

We tested VANJAR on a real LinkedIn Easy Apply application:

1. VANJAR opened a **visible** browser window. The person signed in themselves; VANJAR never types passwords.
2. The AI searched jobs matching the resume, skipped roles already applied to, and checked each job's experience requirement.
3. It went through the 6-page Easy Apply form: contact details, resume choice, work history, screening questions (notice period, CTC, experience) and education.
4. It **asked the person** for anything not in the resume (internship dates, expected salary) instead of guessing, and fixed a wrong "Master's Degree" entry rather than sending it.
5. It **stopped before Submit**, showed every answer, and submitted only after a "yes".

![Choosing the resume inside LinkedIn Easy Apply](screenshots/linkedin-resume-step.png)

![LinkedIn confirms the application was sent](screenshots/linkedin-application-sent.png)

> LinkedIn's User Agreement does not allow bots or automated activity. If you try this on your own account, keep it to a few applications, stay in control of every Submit, and understand the risk to your account.

## 5. Uploading a file (for example your resume)

`browser_upload` attaches local files to a page, and **always asks for your approval first**, showing the file names and the website.

- Files must be inside your Downloads, Documents or Desktop folder (change with `VANJAR_UPLOAD_DIRS`).
- Hidden and secret files (`.ssh`, `.env`, private keys) and files over 20 MB are refused.
- It only attaches the file; the form is not submitted.

> Use vanjar: create a task, then upload ~/Desktop/resume.pdf into the resume field.

## 6. Good to know (honest limits)

- Risky-click detection is keyword based. Common harmless buttons ("Apply filters", "Order history") no longer ask, but some others still may.
- `browser_extract` needs a selector that matches the page; if it doesn't, the result lists the field under `notFound`. Use `browser_observe` first to see the real elements.
- Tasks get 30 minutes by default (`maxDurationMinutes` on `task_create`, up to 60).
- ChatGPT needs a public HTTPS server, so it is not supported yet.

## Help

- Problems: `vanjar doctor`, then [TROUBLESHOOTING.md](TROUBLESHOOTING.md)
- Bugs and ideas: https://github.com/Sivanesanbalu/vanjar/issues
