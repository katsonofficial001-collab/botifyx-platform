# Botifyx

A coding platform where **Agent 1** (Gemini) runs real commands, writes files and checks its own work with a fast **sub-agent** (Groq). Includes accounts, a Claude-style chat, file uploads and downloads, a terminal, an admin page, and a landing page with legal pages.

## Deploy on Railway

1. Put these files at the root of a GitHub repo. Railway > New Project > Deploy from GitHub repo (the Dockerfile is detected automatically).
2. Settings > Networking > Generate Domain.
3. Open `https://your-domain/admin`, log in, paste your Gemini and Groq keys, click **Load models**, pick one for each, **Save selection**.
4. Open the site, sign up, and chat with Agent 1.

No environment variables are required. Optional: `SUPPORT_EMAIL` (shown on legal pages), `APP_SECRET` (encrypts stored keys; generated automatically if unset).

## Admin

`/admin` is protected by a password. The starting password is `katson`. Change it on the admin page before opening Botifyx to other people.

## Data

Everything lives in `/data` (database and user files). Without a Railway volume it is erased on every redeploy, which is fine for testing. Add a volume mounted at `/data` to keep it.

## Git and tokens

Agent 1 and the terminal use plain `git`. Public repos work out of the box. For private repos put `GITHUB_TOKEN=...` in `~/.agent_env` (from the terminal), or set `GITHUB_TOKEN` as a Railway variable.

## Before real users

- Users share one container. Give each user an isolated sandbox before opening signups.
- Switch the database to Postgres and add a volume.
- Have the legal pages reviewed. They are drafts.
