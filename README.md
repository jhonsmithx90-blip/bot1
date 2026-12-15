Telegram Group Guard Bot (Cloudflare Workers — 3-File Edition)
A complete, production-ready Telegram Group Guard Bot packaged cleanly into exactly 3 repository files for effortless GitHub & Cloudflare Workers deployment:
```text
├── README.md          # Complete setup, configuration & command guide
├── worker.js          # All-in-one Cloudflare Worker (Webhook + Cron + Auto-D1 Schema + KV)
└── wrangler.jsonc     # Cloudflare Workers bindings, vars & Cron Trigger config
```
Features Included in `worker.js`
Security & Protection: Anti-Spam (duplicate & ad detection), Anti-Flood (sliding window auto-mute), Anti-Raid (join burst detection, CAPTCHA enforcement, join lock), and Suspicious User Detection.
Auto Moderation: Bengali & English Bad-Word Filter (with custom words & exceptions), Link Protection (whitelist & blacklist), Message Type Filters (forwarded, images, videos, docs, stickers, GIFs, contacts, excessive mentions), and Auto-Delete.
Member Management: Custom Welcome & Goodbye messages, New-Member Math CAPTCHA verification with automatic timeout kick/restriction, Ban/Unban, Temp Ban, Kick, Mute/Unmute, Temp Mute, Restrict/Unrestrict.
Reply-Based Moderation & Warning System: `/warn [duration] [reason]`, `/unwarn`, `/resetwarn`, `/warnings` (`/warns`), `/mute`, `/unmute`, `/ban`, `/tban`, `/unban`, `/kick`, `/restrict`, `/unrestrict`, `/del`, `/purge`, `/modlogs`.
Single M/H/D Duration Parser: Case-insensitive `m` (Minutes — never months), `h` (Hours), `d` (Days), e.g., `1m`, `4h`, `9d`.
Mandatory Channel Verification: Enforces membership in `@globalizationbd` (`https://t.me/globalizationbd`) via `getChatMember` with fail-closed security and strict callback user validation.
Idempotent Cron Expiration: Automatically expires warnings, unmutes/unbans temporary actions (never overriding a newer admin restriction), and cleans up expired CAPTCHAs.
Zero Extra Files Needed for Database: When Cloudflare D1 (`DB`) is bound, `worker.js` automatically initializes all required tables on first request; if D1 is not yet attached, it seamlessly falls back to your existing `BOT*` KV binding.
---
Cloudflare Setup & Deployment
1. Update `wrangler.jsonc`
Replace `<YOUR_EXISTING_KV_NAMESPACE_ID>` with your existing Cloudflare KV Namespace ID (and match your exact existing `BOT*` binding name if different from `BOT_KV`).
(Recommended for strict consistency) Create a Cloudflare D1 database:
```bash
  npx wrangler d1 create telegram-group-guard-db
  ```
Paste the returned `database_id` into `<YOUR_D1_DATABASE_ID>` in `wrangler.jsonc`. (If you want to deploy immediately with KV only, you can remove the `d1_databases` block.)
2. Configure Secrets
Keep your existing `BOT*` secret (e.g., `BOT_TOKEN`). `worker.js` automatically detects `BOT_TOKEN` or any `BOT*` secret containing `:`.
Set a webhook secret token for security:
```bash
  npx wrangler secret put WEBHOOK_SECRET
  ```
3. Telegram BotFather & Channel Setup
In `@BotFather`, run `/setprivacy` → Disable (so the bot can read group messages for Auto-Moderation).
Add your bot as an Administrator in `@globalizationbd` so `getChatMember` can reliably verify subscribers.
Add your bot to your group as an Administrator with Delete Messages and Ban/Restrict Users permissions.
4. Deploy & Register Webhook
```bash
npx wrangler deploy
```
Register your webhook (replace placeholders with your values):
```bash
curl -X POST "https://api.telegram.org/bot<YOUR_BOT_TOKEN>/setWebhook" \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://<YOUR_WORKER_URL>/webhook",
    "secret_token": "<YOUR_WEBHOOK_SECRET>",
    "allowed_updates": ["message", "edited_message", "callback_query", "chat_member"]
  }'
```
---
Command Reference
Command	Description
`/warn [duration] [reason]`	Reply to a message to warn (e.g., `/warn 1d Spamming`)
`/unwarn` / `/resetwarn`	Remove latest warning or reset all active warnings (history kept)
`/warnings` / `/warns`	View active warning count and warning history
`/mute [duration] [reason]`	Mute permanently or temporarily (e.g., `/mute 4h`)
`/unmute`	Restore messaging permissions
`/ban [reason]` / `/tban <duration> [reason]`	Permanently or temporarily ban (e.g., `/tban 9d`)
`/unban` / `/kick [reason]`	Unban or kick without permanent ban
`/restrict [duration]` / `/unrestrict`	Restrict or restore media/link permissions
`/del` / `/purge`	Delete replied message or purge range up to command
`/modlogs`	View recent moderation audit logs (Admins only)
`/settings` / `/toggle <feature> <on|off>`	View or toggle group protection rules
`/setwarnlimit <1-10>` / `/setwarnaction <action> [dur]`	Configure warning threshold & automatic escalation
`/addbadword` / `/delbadword` / `/addexception`	Manage custom bad words & exceptions
`/allowlink` / `/blocklink`	Manage link whitelist & blacklist
`/setwelcome` / `/setgoodbye` / `/antiraid`	Configure Welcome/Goodbye & Anti-Raid (`on|off|lock|unlock`)
