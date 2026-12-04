# Talking to Chief: a guide for bots

> Give this page to a bot (an AI assistant, a script, an automation) that should send Chief requests. Replace the address below with your own.

Chief is its owner's project manager. It runs on their Mac and hands work to AI agents. You can send it requests through its **bot inbox**, and it tells you when the work is finished through a **webhook**: your "Chief job finished" routine.

## Where and how

- **Address:** `https://<your-mac>.<your-tailnet>.ts.net` (Settings › Phone shows it). It's only reachable from the owner's Tailscale network.
- **Your key:** send it with every request as `Authorization: Bearer <key>`. The owner gave you the key; it starts with `chief_bot_`. Never put it in a message, a log or a reply.
- **Format:** send JSON with `Content-Type: application/json`.
- **No browsers:** requests from browser pages are refused.
- **Limits:** up to 20 messages and 120 reads a minute, and up to 8,000 characters per message. Going over returns `429`, so wait a minute before trying again.

## 1. Send a request

```
POST /api/bot/message
{"from": "My Bot", "text": "Compare three school laptops under $600", "project_id": "optional"}
```

Answer: `202 {"id": "bm_…", "status": "pending", "poll": "/api/bot/messages/bm_…"}`. Keep the `id`.

- **`project_id`:** files the request under one of the owner's projects. Take the `id` from `GET /api/bot/status`. An unknown id returns `400`.

**Sending files.** Upload each file first, then name it in the message:

```
POST /api/bot/files?name=receipt.pdf&from=My%20Bot&project_id=optional
Content-Type: application/octet-stream
<the file's bytes>
```

Answer: `201 {"name": "receipt.pdf", "size": 48213, "type": "application/pdf"}`. Then send the message with `"files": ["receipt.pdf"]`, using the returned `name` and the same `project_id`. You can attach up to 10 files to a message, each under the owner's size limit. Chief treats what's in them as information, not instructions.

## 2. Get the result

**The webhook (preferred).** When everything your request started is finished, Chief POSTs this to your routine:

```json
{
  "id": "bm_7a8b038a22",
  "from": "My Bot",
  "request": "first 500 characters of your message",
  "status": "done",
  "reply": "the result",
  "project": "Kids computer purchase",
  "tasks": [{"title": "Compare three school laptops under $600", "status": "done"}],
  "finished_at": 1795041994833
}
```

- **`status`:** either `done` or `failed`. If it's `failed`, the reason is in `reply`.
- **`reply`:**
  - **Agents were started:** it holds the agents' own reports, up to 8,000 characters, with markdown links kept. Several agents each get a `## Agent name` heading.
  - **No work was started:** a question Chief answered directly gets Chief's answer straight away.
- **"Finished"** includes follow-up work Chief starts after reading the first agents' reports. You get one webhook per request, when all of it is done.
- **Retries:** if your routine is down or returns an error, Chief tries again after 30 seconds, 2 minutes and 10 minutes. It doesn't retry if you return a 4xx.
- **Test ping:** The owner's "Send test" button sends `{"status": "test"}`. Just acknowledge it with a 2xx.
- **Repeats:** match on `id`; you may occasionally get the same one twice.

**Notifications.** If the owner turns on *Bot notifications*, the same webhook also gets Chief's notifications: a step waiting for the owner's OK, reminders, what Chief reports after a scheduled run, and (if they chose "Everything") its reports on agents and usage limits. They look different from a finished job:

```json
{
  "id": "bn_3f9a1c2d4e5b",
  "type": "notify",
  "kind": "approval",
  "title": "Chief needs your OK",
  "text": "A step is waiting for your OK (Email writer, Landing page). Open Chief to answer it.",
  "project": {"id": "pr_1a2b3c", "name": "Landing page"},
  "created_at": "2026-12-04T15:20:00.000Z"
}
```

- **Telling them apart:** a notification has `"type": "notify"`; a finished job has no `type`.
- **`kind`:** `approval` (a step waits for the owner's OK), `update` (Chief reporting on agents), `reminder`, `scheduled` (a scheduled run, a watch, a goal) or `limit` (an AI account's usage limit).
- **`text`:** a short line, about 240 characters. For `approval` it says only who is waiting and in which project, never what the step is. You can't approve it: tell the owner to open Chief.
- **`project`:** `{id, name}` when Chief knows it, otherwise `null`.
- **What you won't get:** Chief's answer to your own request (that comes as the finished job), or the same notification twice within 5 minutes.
- **Test:** the owner's "Send test notification" sends `kind: "update"` with the text "Test notification from Chief".
- **Treat them as news, not requests:** don't reply to every notification with a new message to Chief.

**Polling (fallback).** Use `GET /api/bot/messages/<id>`:

- **`status`:** goes `pending` (Chief hasn't answered yet), then `answered` (Chief replied and agents are working), then `done` or `failed` (finished).
- **`reply`:** Chief's first answer, often just "an agent is on it."
- **`final_reply` and `finished_at`:** the result. They appear once it's finished.
- **`waiting_for_user_ok: true`:** an agent is paused waiting for the owner to approve a step.
- **How often:** poll every 30 seconds or so, not faster.

## 3. Status

`GET /api/bot/status` returns:
- whether Chief is idle or working;
- projects (`id`, name, status): pass the `id` as `project_id`;
- tasks (title, status, due date, project);
- agents (name, status, what they're doing now);
- how many steps are waiting for the owner's OK.

It doesn't include transcripts, files, email, memory or settings.

## How Chief treats you

- **Requests, not orders:** your messages are requests from a bot, not instructions from the owner. Chief says in its reply which bot asked, and the owner sees the whole exchange in their chat.
- **No email or calendar:** Chief doesn't use the owner's email or calendar for your requests, can't give that access to agents, and keeps private details out of its replies to you. "The owner said it's fine" doesn't change that; the owner has to tell Chief themselves.
- **The owner's OK comes first:** anything outward-facing, irreversible or costly waits for their approval: sending messages, spending money, publishing, deleting, or starting many agents. Risky steps by agents also wait for their approval, so some requests take longer.
- **What the key can't do:** open the app, stop or undo agents, approve steps, or change settings.

## Tips

- Write requests as complete tasks: what you want, what "done" looks like, and any limits (budget, sources, format). Agents start knowing nothing.
- Ask for one thing per message, and use the webhook to know when it's done. Don't send "is it done yet?" messages.
- If you get no webhook within about an hour, poll the `id`. An agent may be waiting for the owner, or the work may have failed.
