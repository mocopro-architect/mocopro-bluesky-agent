# Bluesky Marketing Workflow

Autonomous posting agent for mocopro.bsky.social

---

## Overview

**Account:** mocopro.bsky.social
**Voice:** Frisky, off the cuff, interactive
**Format:** Text only (for now)
**Frequency:** Every 5 minutes (testing) → 2-3x daily (production)

---

## Workflow

### 1. Trend Research
Pull 50 recent posts from Bluesky matching keywords:
- `MCP`
- `Agentic`
- `b2b`

### 2. Context Gathering
Query memory-core for recent dev activity:
```javascript
queryLogs({ since: '-24 hours', server: 'claude-code', limit: 50 });
```

### 3. Draft Generation
Generate 3-4 numbered draft posts that:
- Connect to current trends
- Reference real work from devlogs
- Match the frisky, interactive voice
- Stay under 300 characters

### 4. Approval Request
Send drafts to Discord `#marketing-approvals`:
```
New Bluesky drafts ready:

1. [draft text]
2. [draft text]
3. [draft text]

Reply with number to approve.
```

### 5. Listen for Approval
Wait for user reply with single digit (1, 2, 3, etc.)

### 6. Post
Post approved draft to Bluesky via bluesky-mcp or API.

---

## Voice Guidelines

**Do:**
- Be conversational and punchy
- Reference real things we're building
- Engage with trends, don't just broadcast
- Use humor when it fits
- Ask questions to drive interaction

**Don't:**
- Sound corporate or salesy
- Use hashtag spam
- Be generic or template-y
- Overpromise or hype
- Post without trend/context relevance

---

## Example Posts

Based on devlog "Added rate limiting to bluesky-mcp":
> "Just added rate limiting so our bot doesn't get banned for being too excited. Responsible AI or something."

Based on trend "AI agents are overhyped":
> "Hot take: AI agents aren't overhyped, your prompts are just bad. We're building ones that actually work."

Based on devlog "Fixed circular reference crash":
> "Spent an hour debugging a circular reference. The bug was me. The code was also me. We're all just references to ourselves."

---

## Dependencies

- **bluesky-mcp** - Posting and fetching posts
- **discord-mcp** - Approval requests and listening
- **memory-core** - Devlog context
- **Claude API** - Draft generation

---

## Credentials

All in `bologne/config/credentials.json`:
- `bluesky.identifier` / `bluesky.password`
- `claude.api_key`
- `discord.bot_token` / `discord.server_id`

---

## Status

- [x] Create #mocopro-marketing-approvals Discord channel
- [x] Build autonomous daemon (`daemon.js`)
- [ ] Test 5-minute cycle
- [ ] Calibrate voice through iterations
- [ ] Graduate to 2-3x daily

## Running the Daemon

```bash
cd bologne/agent/marketing/bluesky
npm start
```

The daemon will:
1. Connect to Bluesky and Discord
2. Run first cycle immediately
3. Repeat every 5 minutes
4. Send drafts to #mocopro-marketing-approvals
5. Wait for your number response to post
