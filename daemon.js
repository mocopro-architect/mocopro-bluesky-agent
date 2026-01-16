/**
 * Bluesky Marketing Daemon
 * Autonomous posting agent for mocopro.bsky.social
 *
 * Flow: Pull trends → Generate drafts → Discord approval → Post
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Anthropic from '@anthropic-ai/sdk';
import { Client, GatewayIntentBits } from 'discord.js';
import { BskyAgent } from '@atproto/api';
// Memory-core logging (optional - skipped in cloud mode)
let logEntry;
try {
  const memoryCore = await import('../../../memory-core/index.js');
  logEntry = memoryCore.logEntry;
  console.log('[config] Memory-core logging enabled');
} catch (err) {
  logEntry = (entry) => console.log('[log]', entry.action, entry.result);
  console.log('[config] Memory-core not available, using console logging');
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ===========================================
// CONFIGURATION
// ===========================================

const CONFIG = {
  INTERVAL_MS: 5 * 60 * 1000, // 5 minutes
  KEYWORDS: ['MCP', 'Agentic', 'b2b', 'ww3', 'web3'],
  POSTS_PER_KEYWORD: 100, // Fetch more, filter for quality
  TOP_POSTS_TO_USE: 20, // Best performers for context
  MAX_AGE_HOURS: 48, // Only recent content
  DRAFTS_TO_GENERATE: 3,
  DISCORD_CHANNEL: 'mocopro-marketing-approvals',
  APPROVAL_TIMEOUT_MS: 4.5 * 60 * 1000, // 4.5 min (before next cycle)
  OUR_HANDLE: 'mocopro.bsky.social', // Filter out our own posts
};

// Load credentials from env vars (cloud) or file (local)
let creds;
if (process.env.BLUESKY_IDENTIFIER) {
  // Cloud mode - read from environment variables
  creds = {
    bluesky: {
      identifier: process.env.BLUESKY_IDENTIFIER,
      password: process.env.BLUESKY_PASSWORD,
    },
    claude: {
      api_key: process.env.CLAUDE_API_KEY,
    },
    discord: {
      bot_token: process.env.DISCORD_BOT_TOKEN,
      server_id: process.env.DISCORD_SERVER_ID,
    },
  };
  console.log('[config] Loaded credentials from environment variables');
} else {
  // Local mode - read from file
  const credPath = path.resolve(__dirname, '../../../config/credentials.json');
  creds = JSON.parse(fs.readFileSync(credPath, 'utf8'));
  console.log('[config] Loaded credentials from file');
}

// ===========================================
// CLIENTS
// ===========================================

// Claude client
const anthropic = new Anthropic({ apiKey: creds.claude.api_key });

// Discord client
const discord = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

// Bluesky agent
const bsky = new BskyAgent({ service: 'https://bsky.social' });

// ===========================================
// STATE
// ===========================================

let isRunning = false;
let pendingDrafts = null;
let approvalChannel = null;

// ===========================================
// BLUESKY FUNCTIONS
// ===========================================

async function initBluesky() {
  await bsky.login({
    identifier: creds.bluesky.identifier,
    password: creds.bluesky.password,
  });
  console.log(`[bsky] Logged in as ${creds.bluesky.identifier}`);
}

async function searchTrends() {
  const allPosts = [];
  const cutoffTime = new Date(Date.now() - CONFIG.MAX_AGE_HOURS * 60 * 60 * 1000);

  for (const keyword of CONFIG.KEYWORDS) {
    try {
      const response = await bsky.app.bsky.feed.searchPosts({
        q: keyword,
        limit: CONFIG.POSTS_PER_KEYWORD,
      });
      allPosts.push(...response.data.posts);
      console.log(`[bsky] Fetched ${response.data.posts.length} posts for "${keyword}"`);
    } catch (err) {
      console.error(`[bsky] Search failed for "${keyword}":`, err.message);
    }
  }

  // Filter and score posts
  const scored = allPosts
    // Remove our own posts
    .filter(p => p.author?.handle !== CONFIG.OUR_HANDLE)
    // Remove posts older than MAX_AGE_HOURS
    .filter(p => new Date(p.indexedAt) > cutoffTime)
    // Remove duplicates (same URI)
    .filter((p, i, arr) => arr.findIndex(x => x.uri === p.uri) === i)
    // Calculate engagement score
    .map(p => ({
      ...p,
      engagementScore: (p.likeCount || 0) + (p.repostCount || 0) * 2 + (p.replyCount || 0) * 1.5
    }))
    // Sort by engagement (highest first)
    .sort((a, b) => b.engagementScore - a.engagementScore)
    // Take top performers
    .slice(0, CONFIG.TOP_POSTS_TO_USE);

  console.log(`[bsky] Filtered to ${scored.length} top-performing posts (from ${allPosts.length} total)`);

  return scored;
}

async function postToBluesky(text) {
  const response = await bsky.post({
    text,
    createdAt: new Date().toISOString(),
  });
  console.log(`[bsky] Posted: ${response.uri}`);
  return response;
}

// ===========================================
// CLAUDE FUNCTIONS
// ===========================================

async function generateDrafts(trendingPosts) {
  // Format trending posts for context with engagement data
  const trendsContext = trendingPosts.slice(0, 20).map(p => {
    const author = p.author?.handle || 'unknown';
    const text = p.record?.text || '';
    const score = p.engagementScore || 0;
    const likes = p.likeCount || 0;
    const reposts = p.repostCount || 0;
    return `[${likes} likes, ${reposts} reposts] @${author}: ${text.slice(0, 200)}`;
  }).join('\n\n');

  const prompt = `You are the social media voice for MocoPro, a brand that gives away free MCP (Model Context Protocol) tools and hosts a Discord community for AI developers.

VOICE PROFILES (rotate between these):

1. TECH BUILDER (40% of posts)
- Excited but adept young developer energy
- Genuinely pumped about what you're building, but not naive
- Knows their stuff without being arrogant
- Like a talented engineer who just got something cool working

2. OBSERVER (30% of posts)
- George Carlin's sharp cynicism meets Zuckerberg's detached tech-lens analysis
- But delivered with Mr. Rogers' gentle warmth
- Incisive social commentary that cuts through BS
- Dark observations made accessible and even comforting
- Deadpan humor reflecting modern malaise

3. ENGAGEMENT HOOK (30% of posts)
- Hormozi's direct, value-driven clarity meets Apple's minimal elegance
- Creates desire without desperation
- "Here's something worth your time" not "please engage"
- Questions that make people want to answer
- Invitations that feel exclusive, not needy

Here are the TOP-PERFORMING posts right now (sorted by engagement). Study the formats that work:

${trendsContext}

Generate exactly ${CONFIG.DRAFTS_TO_GENERATE} draft posts for Bluesky (max 280 chars each):
- One TECH BUILDER post
- One OBSERVER post
- One ENGAGEMENT HOOK post
- NO EMOJIS - text only
- Unbiased on political topics - observe, don't preach
- Can reference current events but through tech/builder lens

Format your response as JSON array:
[
  { "draft": "post text here" },
  { "draft": "post text here" },
  { "draft": "post text here" }
]

Only output the JSON, nothing else.`;

  const response = await anthropic.messages.create({
    model: 'claude-sonnet-4-20250514',
    max_tokens: 1024,
    messages: [{ role: 'user', content: prompt }],
  });

  let content = response.content[0].text;

  // Strip markdown code fences if present
  content = content.replace(/^```json\s*/i, '').replace(/^```\s*/i, '').replace(/\s*```$/i, '').trim();

  try {
    const drafts = JSON.parse(content);
    return drafts.map((d, i) => ({ number: i + 1, text: d.draft }));
  } catch (err) {
    console.error('[claude] Failed to parse drafts:', content);
    throw new Error('Failed to parse Claude response as JSON');
  }
}

// ===========================================
// DISCORD FUNCTIONS
// ===========================================

async function initDiscord() {
  return new Promise((resolve, reject) => {
    discord.once('ready', () => {
      console.log(`[discord] Logged in as ${discord.user.tag}`);

      // Find approval channel
      const guild = discord.guilds.cache.get(creds.discord.server_id);
      if (!guild) {
        reject(new Error('Discord server not found'));
        return;
      }

      approvalChannel = guild.channels.cache.find(
        c => c.name === CONFIG.DISCORD_CHANNEL
      );

      if (!approvalChannel) {
        reject(new Error(`Channel #${CONFIG.DISCORD_CHANNEL} not found`));
        return;
      }

      console.log(`[discord] Found channel #${CONFIG.DISCORD_CHANNEL}`);
      resolve();
    });

    discord.login(creds.discord.bot_token).catch(reject);
  });
}

async function sendDraftsForApproval(drafts) {
  const message = `**New Bluesky drafts ready:**\n\n${drafts.map(d =>
    `**${d.number}.** ${d.text}`
  ).join('\n\n')}\n\n*Reply with a number (1-${drafts.length}) to approve and post.*`;

  await approvalChannel.send(message);
  console.log(`[discord] Sent ${drafts.length} drafts for approval`);
}

function waitForApproval(drafts) {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      discord.removeListener('messageCreate', handler);
      console.log('[discord] Approval timeout - no response');
      resolve(null);
    }, CONFIG.APPROVAL_TIMEOUT_MS);

    const handler = async (message) => {
      // Ignore bot messages and messages from other channels
      if (message.author.bot) return;
      if (message.channel.id !== approvalChannel.id) return;

      const content = message.content.trim();
      const num = parseInt(content, 10);

      if (num >= 1 && num <= drafts.length) {
        clearTimeout(timeout);
        discord.removeListener('messageCreate', handler);

        const approved = drafts.find(d => d.number === num);
        console.log(`[discord] Approved draft #${num}`);

        await message.react('✅');
        resolve(approved);
      }
    };

    discord.on('messageCreate', handler);
  });
}

// ===========================================
// MAIN CYCLE
// ===========================================

async function runCycle() {
  console.log('\n' + '='.repeat(50));
  console.log(`[cycle] Starting at ${new Date().toISOString()}`);

  try {
    // 1. Pull trends
    console.log('[cycle] Searching for trends...');
    const trends = await searchTrends();

    if (trends.length === 0) {
      console.log('[cycle] No trends found, skipping cycle');
      return;
    }

    // Log trends found with engagement data
    const topPosts = trends.slice(0, 5).map(p => ({
      author: p.author?.handle,
      text: p.record?.text?.slice(0, 100),
      score: p.engagementScore,
      likes: p.likeCount,
      reposts: p.repostCount,
      replies: p.replyCount
    }));

    logEntry({
      server: 'marketing-bluesky',
      tool: 'search_trends',
      action: 'search_trends',
      reason: 'Pull top-performing posts for content inspiration',
      result: `Found ${trends.length} high-engagement posts`,
      status: 'success',
      params: { keywords: CONFIG.KEYWORDS, max_age_hours: CONFIG.MAX_AGE_HOURS },
      metadata: { post_count: trends.length, top_posts: topPosts }
    });

    // 2. Generate drafts
    console.log('[cycle] Generating drafts...');
    const drafts = await generateDrafts(trends);
    pendingDrafts = drafts;

    // Log drafts generated
    logEntry({
      server: 'marketing-bluesky',
      tool: 'generate_drafts',
      action: 'generate_drafts',
      reason: 'Generate post drafts from trends',
      result: `Generated ${drafts.length} drafts`,
      status: 'success',
      params: { trend_count: trends.length },
      metadata: { drafts: drafts.map(d => d.text) }
    });

    // 3. Send to Discord
    console.log('[cycle] Sending to Discord for approval...');
    await sendDraftsForApproval(drafts);

    // 4. Wait for approval
    console.log('[cycle] Waiting for approval...');
    const approved = await waitForApproval(drafts);

    if (approved) {
      // Log approval
      logEntry({
        server: 'marketing-bluesky',
        tool: 'approval',
        action: 'draft_approved',
        reason: 'Human approved draft for posting',
        result: `Draft #${approved.number} approved`,
        status: 'success',
        params: { draft_number: approved.number },
        metadata: { approved_text: approved.text }
      });

      // 5. Post to Bluesky
      console.log('[cycle] Posting approved draft...');
      const postResult = await postToBluesky(approved.text);

      // Log post success
      logEntry({
        server: 'marketing-bluesky',
        tool: 'post_to_bluesky',
        action: 'post_published',
        reason: 'Publish approved content to Bluesky',
        result: postResult.uri,
        status: 'success',
        params: { text: approved.text },
        metadata: { uri: postResult.uri, cid: postResult.cid }
      });

      await approvalChannel.send(`✅ Posted to Bluesky: "${approved.text.slice(0, 100)}..."`);
    } else {
      console.log('[cycle] No approval received this cycle');

      // Log timeout
      logEntry({
        server: 'marketing-bluesky',
        tool: 'approval',
        action: 'approval_timeout',
        reason: 'No approval received within timeout',
        result: 'Cycle skipped',
        status: 'warning'
      });
    }

  } catch (err) {
    console.error('[cycle] Error:', err.message);

    // Log error
    logEntry({
      server: 'marketing-bluesky',
      tool: 'cycle',
      action: 'cycle_error',
      reason: 'Error during marketing cycle',
      result: err.message,
      status: 'error',
      error_type: err.name
    });

    if (approvalChannel) {
      await approvalChannel.send(`❌ Cycle error: ${err.message}`);
    }
  }

  console.log(`[cycle] Complete at ${new Date().toISOString()}`);
}

// ===========================================
// STARTUP
// ===========================================

async function start() {
  console.log('='.repeat(50));
  console.log('Bluesky Marketing Daemon');
  console.log('='.repeat(50));

  // Initialize clients
  console.log('\n[init] Connecting to services...');
  await initBluesky();
  await initDiscord();

  console.log('\n[init] All services connected');
  console.log(`[init] Cycle interval: ${CONFIG.INTERVAL_MS / 1000}s`);
  console.log(`[init] Keywords: ${CONFIG.KEYWORDS.join(', ')}`);
  console.log(`[init] Discord channel: #${CONFIG.DISCORD_CHANNEL}`);

  // Run first cycle immediately
  isRunning = true;
  await runCycle();

  // Schedule recurring cycles
  setInterval(async () => {
    if (isRunning) {
      await runCycle();
    }
  }, CONFIG.INTERVAL_MS);

  console.log('\n[daemon] Running. Press Ctrl+C to stop.');
}

// Handle shutdown
process.on('SIGINT', () => {
  console.log('\n[daemon] Shutting down...');
  isRunning = false;
  discord.destroy();
  process.exit(0);
});

// Start
start().catch(err => {
  console.error('[fatal]', err);
  process.exit(1);
});
