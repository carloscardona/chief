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
Just say it: "Post the trip summary to Slack" or "Add Alex to the CRM". Chief picks the workflow, says which one it's running, and, for **Asks first** workflows, waits for your OK in the approvals inbox. Its answer then tells you what the workflow returned.

## 2. Let Chief build and fix workflows

Turn on **Let Chief build and fix workflows** in Settings › n8n. It needs approvals on, which is the default. Then just ask:

- *"Build an n8n workflow that every Monday at 8am posts my open GitHub issues to Slack #dev."*
- *"My Daily AI headline digest failed this morning. Find out why and fix it."*

Chief gives the job to a Claude agent with n8n's building tools. The agent:
1. Reads n8n's workflow SDK reference and best practices, and looks up the nodes it needs.
2. Checks which credentials you have. It sees names and types only, never secrets, and it can't create credentials. If one is missing, it tells you to add it in n8n.
3. Writes the workflow, validates it, and creates it as an **unpublished draft**. It shows up in n8n and in Settings with a *built by Chief* tag.
4. Tests or publishes it only if you asked. **Each test run and each publish waits for your OK**, because test runs really execute the nodes.

To fix a workflow, the agent:
1. Reads the failed executions and finds the failing node and its error.
2. Explains the cause.
3. Proposes one change. **Changing your workflow waits for your OK**, and the approval's Details show the exact edits.
4. If you asked, tests it, which also asks first.

n8n keeps every version, so you can roll a change back in n8n (or ask Chief, which asks first).

Check-ins mention n8n workflows that failed since the last check-in, so Chief can offer to fix them.

Once a new workflow is published, turn on **Available in MCP** on it if you want Chief to be able to run it.

## Local and cloud

Chief can use two n8n instances at once: **n8n on this Mac** (`http://localhost:5678`) and **n8n Cloud** (for example `https://yourname.app.n8n.cloud`). Settings › n8n has a card for each one.

1. **Connect the cloud one.** In your cloud n8n, open **Settings › Instance-level MCP**, turn it on and copy its access token. In Chief's **n8n Cloud** card, paste the address and the token, then press **Connect**. The cloud address must use `https://`.
2. **Pick its workflows.** In the cloud n8n, turn on **Available in MCP** on each workflow Chief may use, and publish it. Then press **Refresh** on the Cloud card and choose a mode for each one.

How the two work together:
- **They're separate.** Each instance has its own workflows, modes, credentials and *Let Chief build and fix workflows here* switch. A Slack or Gmail credential you set up locally isn't available in the cloud until you add it there too.
- **Names.** When both are connected, Chief sees each workflow with its instance, e.g. "Daily AI headline digest (local)" and "Lead intake (cloud)". If a name exists on both, say which one you mean.
- **Building and fixing.** Chief gives the agent one instance: the one the workflow is on, the one you name, or otherwise local. The agent can't see or change the other instance, and its approvals say which instance they're for.
- **Privacy.** Cloud workflows run on n8n's servers, so their inputs and outputs leave this Mac.
- **Check-ins** say which instance a failed run was on.
- **Events** don't change: the Webhook address in step 3 can be on either instance.

## 3. Send Chief's events to n8n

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
