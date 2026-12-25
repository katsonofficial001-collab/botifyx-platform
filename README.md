# Botifyx

A coding platform where **Google Antigravity** (Gemini managed agent) runs real commands, writes files, and works inside a Google-hosted Linux sandbox. Includes accounts, a modern streaming chat, file uploads and downloads, a terminal, an admin page, and a landing page with legal pages.

## Deploy on Railway

1. Put these files at the root of a GitHub repo. Railway > New Project > Deploy from GitHub repo (the Dockerfile is detected automatically).
2. Settings > Networking > Generate Domain.
3. Open `https://your-domain/admin`, log in, paste your **Gemini** API key, optionally set model / token budget, then **Test Antigravity**.
4. Open the site, sign up, and chat. The agent plans and works in Google's sandbox.

No environment variables are required. Optional: `SUPPORT_EMAIL` (shown on legal pages), `APP_SECRET` (encrypts stored keys; generated automatically if unset), `GITHUB_TOKEN` (so the agent can push to private GitHub repos via Google's egress proxy).

## Admin

`/admin` is protected by a password. The starting password is `katson`. Change it on the admin page before opening Botifyx to other people.

## Data

Everything lives in `/data` (database and user files). Without a Railway volume it is erased on every redeploy, which is fine for testing. Add a volume mounted at `/data` to keep it.

## Terminal

The in-app terminal is a real shell in the container (Node, git, and common tools are pre-installed in the image). Nothing extra is installed until the user runs a command. Use `pkg install <name>` to add software.

## Antigravity notes

- Preview API. Sandboxes sleep after inactivity and are deleted after ~7 days without use.
- Commands run automatically inside Google's sandbox (no per-command approval).
- Set `GITHUB_TOKEN` as a Railway variable and Google's proxy injects it for github.com requests without exposing it to the agent.

## Before real users

- Users share one container. Give each user an isolated sandbox before opening signups.
- Switch the database to Postgres and add a volume.
- Have the legal pages reviewed. They are drafts.
