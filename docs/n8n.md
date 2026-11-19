# Chief and n8n

## 1. Let Chief run your workflows

1. **Turn on n8n's MCP server.** In n8n, open **Settings › Instance-level MCP**, turn it on, and copy the access token.
2. **Connect Chief.** In Chief, open **Settings › n8n**. Keep the address `http://localhost:5678`, paste the token, and press **Connect**.
3. **Pick the workflows.** In n8n, on each workflow Chief may use, turn on **Available in MCP** and **publish** it. Back in Chief, press **Refresh**, then choose a mode for each one:
   - **Asks first** (default): every run waits for your OK.
   - **Runs without asking**: for lookups that don't change anything.
   - **Off**: Chief doesn't see the workflow.

### Making a workflow easy for Chief to use
- **Description:** give the workflow a description that says what it does and what it needs, e.g. "Posts `text` to #general in Slack". Chief reads it to decide when to use the workflow.
- **Trigger:** start the workflow with a **Webhook**, **Chat** or **Form** trigger. A **Schedule** trigger also works when the workflow needs no input. Chief can run only the published version.
- **Inputs:** name the inputs clearly (`text`, `email`, `amount`). For a Webhook trigger, Chief sends them as the JSON body.
- **Output:** end with a node whose output is the answer (a Set node with `ok`, `url`, `summary`…). Chief reads the last node's items, up to 8,000 characters.

### Asking Chief
Just say it: "Post the trip summary to Slack" or "Add Dana to the CRM". Chief picks the workflow, says which one it's running, and, for **Asks first** workflows, waits for your OK in the approvals inbox. Its answer then tells you what the workflow returned.

## 2. Send Chief's events to n8n

1. **Add a Webhook node** to a new workflow in n8n:
   - **HTTP Method:** POST
   - **Authentication:** Header Auth. Create the credential after step 2.
   - Copy the node's **Production URL**.
2. **Point Chief at it.** In Chief › Settings › n8n › *Send Chief's events to n8n*, paste the URL, tick the events you want, and press **Save**. Chief shows a secret once.
3. **Create the credential.** In n8n, make a **Header Auth** credential with:
   - **Name:** `X-Chief-Secret`
   - **Value:** the secret Chief showed you

   Select it on the Webhook node.
4. **Publish** the workflow and press **Send test** in Chief. A new execution should appear in n8n.

### What Chief sends
```json
{
  "event": "approval.waiting",
  "id": "evt_1a2b3c4d5e",
  "at": "2026-11-19T14:05:00.000Z",
  "title": "Chief needs your OK",
  "text": "Run: git push origin main (Builder, Website). Pushes code to a remote repository.",
  "link": "https://your-mac.tailnet.ts.net/?approvals",
  "agent": { "id": "ag_…", "name": "Builder", "status": "running", "provider": "claude", "project": "Website" },
  "approval": { "id": "ap_…", "summary": "Run: git push origin main" }
}
```

| `event` | When | Extra fields |
| --- | --- | --- |
| `agent.finished` | A worker agent finished. Off by default. | `agent`; `text` is its report (first 2,000 characters) |
| `agent.failed` | A worker agent failed. | `agent`; `text` is the error |
| `approval.waiting` | A step waits for your OK. | `approval`, and `agent` when a worker asked |
| `checkin` | A check-in ran. | `text` is what it found |
| `limit` | Claude, Codex or the local model hit its usage limit. | |
| `reminder` | A reminder came due. | |
| `bot.failed` | A bot's message couldn't be finished. | |
| `test` | You pressed **Send test**. | |

- **What's not included:** transcripts, file contents and keys are never sent.
- **The link:** it opens Chief at the right place. It uses the Tailscale address when the phone address is on, so it also works from your phone.
- **Retries:** if n8n is down or answers 5xx, Chief tries again after 30 s, 2 min and 10 min. A 4xx (wrong secret, unpublished workflow) isn't retried, and Settings shows how many events failed.

### A sample workflow: alerts to Telegram
1. **Webhook** (POST, Header Auth `X-Chief-Secret`).
2. **Switch** on `{{$json.body.event}}`:
   - `approval.waiting` and `agent.failed` → **Telegram** › *Send message*: `{{$json.body.title}}\n{{$json.body.text}}\n{{$json.body.link}}`
   - `checkin` → **Gmail** › *Send* to yourself, or a daily digest using a **Wait** and **Aggregate** node.
   - everything else → do nothing.

n8n can't use these events to approve or change anything: approving stays in Chief (the app, your phone, or the Mac notification).
