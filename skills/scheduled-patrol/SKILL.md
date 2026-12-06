---
name: scheduled-patrol
description: Manage thread-bound recurring AI patrols via `rs-patrol` in Research Studio so long-running experiments, Slurm jobs, or builds are monitored periodically without blocking the active conversation turn.
---

# Scheduled Patrol Skill (`rs-patrol`)

Use this skill when the user asks you inside a Research Studio conversation to **periodically monitor a task, GPU training run, Slurm queue, or build and automatically report back in this thread**.

## Key Principles
- Do **NOT** run `sleep` loops in shell commands to wait for long jobs.
- Prefer `rs-patrol` (or, in Antigravity, the native `schedule` tool which Research Studio automatically intercepts and hands off to its persistent background scheduler so the turn exits cleanly once you finish replying).
- Every patrol is persisted on disk and survives server restarts.
- When the monitored task finishes completely, cancel the patrol using `rs-patrol stop` so it stops waking up the thread.

## `rs-patrol` Commands
All environment variables (`RS_INTERNAL_URL`, `RS_INTERNAL_TOKEN`, `RS_OWNER`, `RS_THREAD_ID`, `RS_ENGINE`, `RS_MODEL`) are injected automatically inside Research Studio sessions.

```bash
# Start or update a recurring patrol bound to the current conversation
rs-patrol add \
  --every 30 \
  --name "Experiment Progress Monitor" \
  --prompt "Check running training jobs, latest evaluation metrics, and disk space. Summarize changes concisely. If all jobs are finished, report final metrics and run rs-patrol stop."

# List active patrols for this thread
rs-patrol list

# Stop the patrol bound to this thread (or pass a specific patrol ID)
rs-patrol stop
```

## Good Patrol Prompts
- Always specify the exact host/command/log directory to inspect.
- Include a clear **stop condition** (e.g., *"If `squeue` shows no running/pending jobs, summarize final scores and run `rs-patrol stop`"*).
- Report deltas concisely rather than dumping raw logs.
