/**
 * ============================================================================
 * TELEGRAM GROUP GUARD BOT — COMPLETE SINGLE-FILE CLOUDFLARE WORKER
 * ============================================================================
 * Repository files: README.md, worker.js, wrangler.jsonc
 *
 * Includes all features in one self-contained ES module:
 *  1. Configuration, Bengali & English Bad-Word Lists, Env Resolvers (BOT* safe)
 *  2. Single Reusable M/H/D Duration Parser & Formatter
 *  3. Telegram Bot API Client & Permission Checks
 *  4. Storage Layer (Cloudflare D1 auto-schema + KV cache & seamless KV fallback)
 *  5. Mandatory @globalizationbd Channel Subscription Verification & Callback Guard
 *  6. Reply-Based Moderation Engine, Warning System & Automatic Escalation
 *  7. Security & Auto-Moderation (Anti-Spam, Anti-Flood, Suspicious User, Bad Words, Links, Filters)
 *  8. Member Management (Anti-Raid, Welcome/Goodbye, CAPTCHA Verification)
 *  9. Idempotent Scheduled Expiration Processor (Cloudflare Cron Trigger)
 * 10. Main Webhook & Scheduled Event Entry Point
 */

// ============================================================================
// 1. CONFIGURATION, BAD-WORD LISTS & ENV RESOLVERS
// ============================================================================

const DEFAULT_MANDATORY_CHANNEL = '@globalizationbd';
const DEFAULT_MANDATORY_CHANNEL_URL = 'https://t.me/globalizationbd';

const DEFAULT_ENGLISH_BAD_WORDS = [
  'fuck', 'shit', 'bitch', 'asshole', 'bastard', 'dick',
  'pussy', 'motherfucker', 'cunt', 'slut', 'whore', 'scam',
];

const DEFAULT_BENGALI_BAD_WORDS = [
  'বাল', 'চুদ', 'মাগী', 'খানকি', 'হারামজাদা', 'কুত্তার বাচ্চা',
  'শুয়োরের বাচ্চা', 'বোকাচোদা', 'মাদারচোদ', 'বাইঞ্চোদ', 'চোদা', 'নটি',
  'khanki', 'magi', 'madarchod', 'bokachoda', 'bainchod', 'haramjada',
];

const DEFAULT_GROUP_SETTINGS = {
  antiSpam: {
    enabled: true,
    duplicateWindowSeconds: 60,
    duplicateThreshold: 3,
    adKeywords: ['earn money fast', 'guaranteed profit', 'dm for promo', 'join my channel', 'crypto signal', 'free bitcoin'],
    deleteMessage: true,
    warnUser: true,
    autoMuteAfterRepeats: true,
    autoMuteDuration: '30m',
  },
  antiFlood: {
    enabled: true,
    maxMessages: 6,
    windowSeconds: 10,
    muteDuration: '10m',
    deleteExcess: true,
  },
  antiRaid: {
    enabled: true,
    joinThreshold: 8,
    windowSeconds: 30,
    requireCaptchaOnRaid: true,
    lockJoins: false,
    raidActiveUntil: 0,
    raidDurationSeconds: 600,
  },
  suspiciousUser: {
    enabled: true,
    violationWindowSeconds: 3600,
    violationThreshold: 5,
    action: 'mute', // warn | mute | temp_ban
    actionDuration: '1h',
  },
  badWords: {
    enabled: true,
    useDefaultEnglish: true,
    useDefaultBengali: true,
    customWords: [],
    exceptions: [],
    deleteMessage: true,
    warnUser: true,
  },
  links: {
    enabled: true,
    blockAllLinks: false,
    whitelist: ['t.me/globalizationbd', 'telegram.org'],
    blacklist: ['bit.ly', 'tinyurl.com', 't.me/+'],
    deleteMessage: true,
    warnUser: true,
  },
  filters: {
    text: false,
    links: false,
    forwarded: false,
    images: false,
    videos: false,
    documents: false,
    stickers: false,
    gifs: false,
    contacts: true,
    maxMentions: 5,
    deleteViolating: true,
  },
  warnings: {
    maxWarnings: 3,
    defaultExpiration: null,
    escalationAction: 'temp_mute', // temp_mute | mute | temp_ban | ban | kick
    escalationDuration: '4h',
    repeatEscalationAction: 'temp_ban',
    repeatEscalationDuration: '1d',
  },
  welcome: {
    enabled: true,
    message: '👋 Welcome {mention} to {group}! Please follow the group rules.',
    goodbyeEnabled: true,
    goodbyeMessage: '👋 {name} has left {group}.',
  },
  captcha: {
    enabled: true,
    timeoutSeconds: 180,
    actionOnExpire: 'kick', // kick | mute
  },
};

function mergeGroupSettings(stored = {}) {
  const result = {};
  for (const [section, defaults] of Object.entries(DEFAULT_GROUP_SETTINGS)) {
    const incoming = stored && typeof stored[section] === 'object' && stored[section] !== null
      ? stored[section]
      : {};
    result[section] = { ...defaults, ...incoming };
    for (const [k, v] of Object.entries(result[section])) {
      if (Array.isArray(v)) result[section][k] = [...v];
    }
  }
  return result;
}

/**
 * Resolves existing BOT* secret (e.g., BOT_TOKEN or any BOT* secret containing ':').
 */
export function getBotToken(env) {
  if (env?.BOT_TOKEN) return env.BOT_TOKEN;
  for (const [key, value] of Object.entries(env || {})) {
    if (key.startsWith('BOT') && typeof value === 'string' && value.includes(':')) {
      return value;
    }
  }
  return null;
}

/**
 * Resolves existing BOT* KV binding (e.g., BOT_KV or any BOT* KV namespace).
 */
export function getKvNamespace(env) {
  if (env?.BOT_KV && typeof env.BOT_KV.get === 'function') return env.BOT_KV;
  for (const [key, value] of Object.entries(env || {})) {
    if (key.startsWith('BOT') && value && typeof value.get === 'function' && typeof value.put === 'function') {
      return value;
    }
  }
  return null;
}

function getMandatoryChannel(env) {
  return {
    username: env?.MANDATORY_CHANNEL_USERNAME || DEFAULT_MANDATORY_CHANNEL,
    url: env?.MANDATORY_CHANNEL_URL || DEFAULT_MANDATORY_CHANNEL_URL,
    cacheTtlSeconds: Math.max(30, Number(env?.CHANNEL_CACHE_TTL_SECONDS || 120)),
  };
}

// ============================================================================
// 2. SINGLE REUSABLE M/H/D DURATION PARSER & FORMATTER
// ============================================================================

const UNIT_SECONDS = { m: 60, h: 3600, d: 86400 };
const UNIT_LABELS = {
  m: ['Minute', 'Minutes'],
  h: ['Hour', 'Hours'],
  d: ['Day', 'Days'],
};
const DURATION_REGEX = /^([+-]?\d+)([a-zA-Z]+)$/;

export function parseDuration(input, options = {}) {
  const maxDays = Number(options.maxDays ?? 365);
  const maxSeconds = maxDays * 86400;
  const nowSeconds = Number.isFinite(options.nowSeconds)
    ? Math.floor(options.nowSeconds)
    : Math.floor(Date.now() / 1000);

  if (typeof input !== 'string' || input.trim() === '') {
    return {
      ok: false,
      error: 'Invalid duration. Use a positive number with m (minutes), h (hours), or d (days), such as 1m, 4h, or 9d.',
    };
  }

  const trimmed = input.trim();
  const match = DURATION_REGEX.exec(trimmed);
  if (!match) {
    return {
      ok: false,
      error: `Invalid duration "${trimmed}". Use whole numbers with m (minutes), h (hours), or d (days), e.g., 5m, 4h, 9d.`,
    };
  }

  const rawUnit = match[2].toLowerCase();
  if (!(rawUnit in UNIT_SECONDS)) {
    return {
      ok: false,
      error: `Unsupported duration unit "${match[2]}". Only m (minutes), h (hours), and d (days) are allowed.`,
    };
  }

  const numericValue = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(numericValue) || numericValue <= 0) {
    return {
      ok: false,
      error: 'Duration must be a positive number greater than zero (e.g., 1m, 4h, 9d).',
    };
  }

  const seconds = numericValue * UNIT_SECONDS[rawUnit];
  if (seconds > maxSeconds) {
    return {
      ok: false,
      error: `Duration exceeds the maximum allowed limit of ${maxDays} days.`,
    };
  }

  const expiresAt = nowSeconds + seconds;
  const [singular, plural] = UNIT_LABELS[rawUnit];
  return {
    ok: true,
    value: numericValue,
    unit: rawUnit,
    seconds,
    expiresAt,
    expiresAtIso: new Date(expiresAt * 1000).toISOString(),
    label: `${numericValue} ${numericValue === 1 ? singular : plural}`,
  };
}

function isDurationCandidate(token) {
  return typeof token === 'string' && /^[+-]?\d+[a-zA-Z]+$/.test(token.trim());
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'Permanent';
  if (seconds % 86400 === 0) {
    const d = seconds / 86400;
    return `${d} ${d === 1 ? 'Day' : 'Days'}`;
  }
  if (seconds % 3600 === 0) {
    const h = seconds / 3600;
    return `${h} ${h === 1 ? 'Hour' : 'Hours'}`;
  }
  const m = Math.max(1, Math.round(seconds / 60));
  return `${m} ${m === 1 ? 'Minute' : 'Minutes'}`;
}

// ============================================================================
// 3. TELEGRAM BOT API CLIENT & PERMISSION HELPERS
// ============================================================================

const MUTED_PERMISSIONS = {
  can_send_messages: false,
  can_send_audios: false,
  can_send_documents: false,
  can_send_photos: false,
  can_send_videos: false,
  can_send_video_notes: false,
  can_send_voice_notes: false,
  can_send_polls: false,
  can_send_other_messages: false,
  can_add_web_page_previews: false,
  can_change_info: false,
  can_invite_users: false,
  can_pin_messages: false,
  can_manage_topics: false,
};

const RESTRICTED_MEDIA_PERMISSIONS = {
  ...MUTED_PERMISSIONS,
  can_send_messages: true,
};

const FULL_MEMBER_PERMISSIONS = {
  can_send_messages: true,
  can_send_audios: true,
  can_send_documents: true,
  can_send_photos: true,
  can_send_videos: true,
  can_send_video_notes: true,
  can_send_voice_notes: true,
  can_send_polls: true,
  can_send_other_messages: true,
  can_add_web_page_previews: true,
  can_change_info: false,
  can_invite_users: true,
  can_pin_messages: false,
  can_manage_topics: false,
};

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatUserDisplay(user) {
  if (!user) return 'Unknown User';
  const name = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
  if (name && user.username) return `${name} (@${user.username})`;
  if (name) return name;
  if (user.username) return `@${user.username}`;
  return `User ${user.id}`;
}

function formatUserMention(user) {
  if (!user) return 'Unknown User';
  const label = escapeHtml([user.first_name, user.last_name].filter(Boolean).join(' ').trim() || user.username || String(user.id));
  return `<a href="tg://user?id=${encodeURIComponent(String(user.id))}">${label}</a>`;
}

export class TelegramClient {
  constructor(token, fetchFn = fetch) {
    if (!token) throw new Error('Telegram bot token is not configured.');
    this.token = token;
    this.baseUrl = `https://api.telegram.org/bot${token}`;
    this.fetchFn = fetchFn;
    this._meCache = null;
  }

  async call(method, payload = {}) {
    try {
      const response = await this.fetchFn(`${this.baseUrl}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data || !data.ok) {
        return {
          ok: false,
          errorCode: data?.error_code || response.status,
          description: data?.description || `Telegram API error (${response.status})`,
        };
      }
      return { ok: true, result: data.result };
    } catch (err) {
      return { ok: false, errorCode: 0, description: err?.message || 'Network error contacting Telegram API' };
    }
  }

  async getMe() {
    if (this._meCache) return { ok: true, result: this._meCache };
    const res = await this.call('getMe');
    if (res.ok) this._meCache = res.result;
    return res;
  }

  sendMessage(chatId, text, extra = {}) {
    return this.call('sendMessage', {
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...extra,
    });
  }

  editMessageText(chatId, messageId, text, extra = {}) {
    return this.call('editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...extra,
    });
  }

  deleteMessage(chatId, messageId) {
    return this.call('deleteMessage', { chat_id: chatId, message_id: messageId });
  }

  async deleteMessages(chatId, messageIds) {
    if (!Array.isArray(messageIds) || messageIds.length === 0) return { ok: true, deletedCount: 0 };
    let deletedCount = 0;
    for (let i = 0; i < messageIds.length; i += 100) {
      const chunk = messageIds.slice(i, i + 100);
      const batchRes = await this.call('deleteMessages', { chat_id: chatId, message_ids: chunk });
      if (batchRes.ok) {
        deletedCount += chunk.length;
      } else {
        for (const msgId of chunk) {
          const singleRes = await this.deleteMessage(chatId, msgId);
          if (singleRes.ok) deletedCount += 1;
        }
      }
    }
    return { ok: true, deletedCount };
  }

  answerCallbackQuery(callbackQueryId, text = '', showAlert = false) {
    return this.call('answerCallbackQuery', {
      callback_query_id: callbackQueryId,
      text,
      show_alert: showAlert,
    });
  }

  getChatMember(chatId, userId) {
    return this.call('getChatMember', { chat_id: chatId, user_id: userId });
  }

  getChat(chatId) {
    return this.call('getChat', { chat_id: chatId });
  }

  banChatMember(chatId, userId, options = {}) {
    const payload = { chat_id: chatId, user_id: userId };
    if (options.untilDate) payload.until_date = options.untilDate;
    if (options.revokeMessages) payload.revoke_messages = true;
    return this.call('banChatMember', payload);
  }

  unbanChatMember(chatId, userId, onlyIfBanned = true) {
    return this.call('unbanChatMember', { chat_id: chatId, user_id: userId, only_if_banned: onlyIfBanned });
  }

  restrictChatMember(chatId, userId, permissions, options = {}) {
    const payload = { chat_id: chatId, user_id: userId, permissions };
    if (options.untilDate) payload.until_date = options.untilDate;
    return this.call('restrictChatMember', payload);
  }

  async checkAdminPermission(chatId, userId, requiredPermission = null) {
    const res = await this.getChatMember(chatId, userId);
    if (!res.ok) return { ok: false, isAdmin: false, error: 'Unable to verify administrator status.' };
    const member = res.result;
    if (member.status === 'creator') return { ok: true, isAdmin: true, isCreator: true, member };
    if (member.status !== 'administrator') {
      return { ok: false, isAdmin: false, member, error: 'Permission denied. Only group administrators can use this command.' };
    }
    if (requiredPermission && !member[requiredPermission]) {
      return {
        ok: false,
        isAdmin: true,
        member,
        error: `Permission denied. You need the "${requiredPermission}" administrator permission to perform this action.`,
      };
    }
    return { ok: true, isAdmin: true, isCreator: false, member };
  }

  async checkBotPermissions(chatId, requiredPermissions = []) {
    const me = await this.getMe();
    if (!me.ok) return { ok: false, error: 'Could not verify bot identity.' };
    const res = await this.getChatMember(chatId, me.result.id);
    if (!res.ok) return { ok: false, error: 'Could not verify bot permissions in this group.' };
    const member = res.result;
    if (member.status !== 'administrator' && member.status !== 'creator') {
      return { ok: false, error: 'Bot must be promoted to an administrator in this group to perform moderation actions.' };
    }
    const missing = requiredPermissions.filter((perm) => !member[perm]);
    if (missing.length > 0) {
      return { ok: false, error: `Insufficient bot permissions. Please grant the bot: ${missing.join(', ')}.` };
    }
    return { ok: true, botId: me.result.id, member };
  }

  async restoreMemberPermissions(chatId, userId) {
    const chatRes = await this.getChat(chatId);
    const permissions = (chatRes.ok && chatRes.result?.permissions)
      ? { ...FULL_MEMBER_PERMISSIONS, ...chatRes.result.permissions }
      : FULL_MEMBER_PERMISSIONS;
    return this.restrictChatMember(chatId, userId, permissions);
  }
}

// ============================================================================
// 4. STORAGE LAYER (CLOUDFLARE D1 AUTO-SCHEMA + KV CACHE & KV FALLBACK)
// ============================================================================

const D1_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS group_settings (
    group_id TEXT PRIMARY KEY,
    settings_json TEXT NOT NULL,
    updated_by TEXT,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS warnings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    username TEXT,
    admin_id TEXT NOT NULL,
    admin_name TEXT,
    reason TEXT NOT NULL DEFAULT 'No reason provided',
    status TEXT NOT NULL DEFAULT 'active',
    created_at INTEGER NOT NULL,
    expires_at INTEGER,
    resolved_at INTEGER,
    resolved_by TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS idx_warnings_group_user_status ON warnings (group_id, user_id, status)`,
  `CREATE TABLE IF NOT EXISTS moderation_actions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    username TEXT,
    admin_id TEXT NOT NULL,
    action_type TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT 'No reason provided',
    duration_seconds INTEGER,
    created_at INTEGER NOT NULL,
    expires_at INTEGER,
    status TEXT NOT NULL DEFAULT 'active',
    superseded_by INTEGER,
    resolved_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS idx_mod_actions_group_user ON moderation_actions (group_id, user_id, action_type, status)`,
  `CREATE TABLE IF NOT EXISTS moderation_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id TEXT NOT NULL,
    target_user_id TEXT NOT NULL,
    target_username TEXT,
    admin_id TEXT NOT NULL,
    action_type TEXT NOT NULL,
    reason TEXT,
    duration_seconds INTEGER,
    created_at INTEGER NOT NULL,
    expires_at INTEGER,
    status TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS pending_verifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    username TEXT,
    message_id INTEGER,
    expected_answer TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    resolved_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS suspicious_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    details TEXT,
    created_at INTEGER NOT NULL
  )`,
];

let d1SchemaInitialized = false;

export class BotStorage {
  constructor(env) {
    this.db = env?.DB || null;
    this.kv = getKvNamespace(env);
  }

  async ensureD1Schema() {
    if (!this.db || d1SchemaInitialized) return;
    for (const stmt of D1_SCHEMA_STATEMENTS) {
      await this.db.prepare(stmt).run();
    }
    d1SchemaInitialized = true;
  }

  _actionCategory(actionType) {
    if (actionType === 'ban' || actionType === 'temp_ban') return ['ban', 'temp_ban'];
    if (actionType === 'mute' || actionType === 'temp_mute' || actionType === 'restrict') {
      return ['mute', 'temp_mute', 'restrict'];
    }
    return [];
  }

  // --- KV Fallback State Helpers (used only if D1 DB binding is not yet attached) ---
  async _kvStateGet(key, fallback) {
    if (!this.kv) return fallback;
    try {
      const val = await this.kv.get(key, 'json');
      return val ?? fallback;
    } catch {
      return fallback;
    }
  }

  async _kvStatePut(key, value) {
    if (!this.kv) return;
    await this.kv.put(key, JSON.stringify(value));
  }

  // --- Group Settings ---
  async getGroupSettings(groupId) {
    const gid = String(groupId);
    const cacheKey = `settings:${gid}`;
    if (this.kv) {
      const cached = await this.kvGetJson(cacheKey);
      if (cached) return mergeGroupSettings(cached);
    }
    if (this.db) {
      await this.ensureD1Schema();
      const row = await this.db.prepare('SELECT settings_json FROM group_settings WHERE group_id = ?').bind(gid).first();
      const merged = mergeGroupSettings(row?.settings_json ? JSON.parse(row.settings_json) : {});
      if (this.kv) await this.kvPutJson(cacheKey, merged, 300);
      return merged;
    }
    return mergeGroupSettings({});
  }

  async saveGroupSettings(groupId, settings, updatedBy = 'system', nowSeconds = Math.floor(Date.now() / 1000)) {
    const gid = String(groupId);
    const merged = mergeGroupSettings(settings);
    if (this.db) {
      await this.ensureD1Schema();
      await this.db
        .prepare(
          `INSERT INTO group_settings (group_id, settings_json, updated_by, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(group_id) DO UPDATE SET
             settings_json = excluded.settings_json,
             updated_by = excluded.updated_by,
             updated_at = excluded.updated_at`
        )
        .bind(gid, JSON.stringify(merged), String(updatedBy), nowSeconds)
        .run();
      if (this.kv) await this.kvPutJson(`settings:${gid}`, merged, 300);
    } else if (this.kv) {
      await this._kvStatePut(`settings:${gid}`, merged);
    }
    return merged;
  }

  // --- Warnings (Persistent history, never silently deleted) ---
  async expireUserWarnings(groupId, userId, nowSeconds = Math.floor(Date.now() / 1000)) {
    const gid = String(groupId);
    const uid = String(userId);
    if (this.db) {
      await this.ensureD1Schema();
      await this.db
        .prepare(
          `UPDATE warnings SET status = 'expired', resolved_at = ?
           WHERE group_id = ? AND user_id = ? AND status = 'active'
             AND expires_at IS NOT NULL AND expires_at <= ?`
        )
        .bind(nowSeconds, gid, uid, nowSeconds)
        .run();
      return;
    }
    const list = await this._kvStateGet(`warns:${gid}:${uid}`, []);
    let changed = false;
    for (const w of list) {
      if (w.status === 'active' && w.expires_at !== null && w.expires_at <= nowSeconds) {
        w.status = 'expired';
        w.resolved_at = nowSeconds;
        changed = true;
      }
    }
    if (changed) await this._kvStatePut(`warns:${gid}:${uid}`, list);
  }

  async addWarning({ groupId, userId, username = null, adminId, adminName = null, reason = 'No reason provided', expiresAt = null, nowSeconds = Math.floor(Date.now() / 1000) }) {
    const gid = String(groupId);
    const uid = String(userId);
    await this.expireUserWarnings(gid, uid, nowSeconds);

    if (this.db) {
      await this.ensureD1Schema();
      const insertRes = await this.db
        .prepare(
          `INSERT INTO warnings (group_id, user_id, username, admin_id, admin_name, reason, status, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`
        )
        .bind(gid, uid, username || null, String(adminId), adminName || null, reason || 'No reason provided', nowSeconds, expiresAt)
        .run();
      const activeWarnings = await this.getActiveWarnings(gid, uid, nowSeconds);
      return { warningId: insertRes?.meta?.last_row_id ?? null, activeCount: activeWarnings.length, activeWarnings };
    }

    const list = await this._kvStateGet(`warns:${gid}:${uid}`, []);
    const warningId = list.length + 1;
    list.push({
      id: warningId, group_id: gid, user_id: uid, username, admin_id: String(adminId),
      admin_name: adminName, reason: reason || 'No reason provided', status: 'active',
      created_at: nowSeconds, expires_at: expiresAt, resolved_at: null, resolved_by: null,
    });
    await this._kvStatePut(`warns:${gid}:${uid}`, list);
    const activeWarnings = list.filter((w) => w.status === 'active');
    return { warningId, activeCount: activeWarnings.length, activeWarnings };
  }

  async getActiveWarnings(groupId, userId, nowSeconds = Math.floor(Date.now() / 1000)) {
    const gid = String(groupId);
    const uid = String(userId);
    await this.expireUserWarnings(gid, uid, nowSeconds);
    if (this.db) {
      const res = await this.db
        .prepare(`SELECT * FROM warnings WHERE group_id = ? AND user_id = ? AND status = 'active' ORDER BY created_at ASC, id ASC`)
        .bind(gid, uid)
        .all();
      return res.results || [];
    }
    const list = await this._kvStateGet(`warns:${gid}:${uid}`, []);
    return list.filter((w) => w.status === 'active');
  }

  async getWarningHistory(groupId, userId, limit = 25, nowSeconds = Math.floor(Date.now() / 1000)) {
    const gid = String(groupId);
    const uid = String(userId);
    await this.expireUserWarnings(gid, uid, nowSeconds);
    if (this.db) {
      const res = await this.db
        .prepare(`SELECT * FROM warnings WHERE group_id = ? AND user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`)
        .bind(gid, uid, limit)
        .all();
      return res.results || [];
    }
    const list = await this._kvStateGet(`warns:${gid}:${uid}`, []);
    return [...list].reverse().slice(0, limit);
  }

  async revokeLatestWarning(groupId, userId, adminId, nowSeconds = Math.floor(Date.now() / 1000)) {
    const gid = String(groupId);
    const uid = String(userId);
    await this.expireUserWarnings(gid, uid, nowSeconds);

    if (this.db) {
      const latest = await this.db
        .prepare(`SELECT * FROM warnings WHERE group_id = ? AND user_id = ? AND status = 'active' ORDER BY created_at DESC, id DESC LIMIT 1`)
        .bind(gid, uid)
        .first();
      if (!latest) return { removed: false, remainingCount: 0, warning: null };
      await this.db
        .prepare(`UPDATE warnings SET status = 'revoked', resolved_at = ?, resolved_by = ? WHERE id = ?`)
        .bind(nowSeconds, String(adminId), latest.id)
        .run();
      const remaining = await this.getActiveWarnings(gid, uid, nowSeconds);
      return { removed: true, remainingCount: remaining.length, warning: latest };
    }

    const list = await this._kvStateGet(`warns:${gid}:${uid}`, []);
    const active = list.filter((w) => w.status === 'active');
    if (active.length === 0) return { removed: false, remainingCount: 0, warning: null };
    const latest = active[active.length - 1];
    latest.status = 'revoked';
    latest.resolved_at = nowSeconds;
    latest.resolved_by = String(adminId);
    await this._kvStatePut(`warns:${gid}:${uid}`, list);
    return { removed: true, remainingCount: active.length - 1, warning: latest };
  }

  async resetAllWarnings(groupId, userId, adminId, nowSeconds = Math.floor(Date.now() / 1000)) {
    const gid = String(groupId);
    const uid = String(userId);
    await this.expireUserWarnings(gid, uid, nowSeconds);

    if (this.db) {
      const active = await this.getActiveWarnings(gid, uid, nowSeconds);
      if (active.length === 0) return { resetCount: 0 };
      await this.db
        .prepare(`UPDATE warnings SET status = 'reset', resolved_at = ?, resolved_by = ? WHERE group_id = ? AND user_id = ? AND status = 'active'`)
        .bind(nowSeconds, String(adminId), gid, uid)
        .run();
      return { resetCount: active.length };
    }

    const list = await this._kvStateGet(`warns:${gid}:${uid}`, []);
    let resetCount = 0;
    for (const w of list) {
      if (w.status === 'active') {
        w.status = 'reset';
        w.resolved_at = nowSeconds;
        w.resolved_by = String(adminId);
        resetCount++;
      }
    }
    if (resetCount > 0) await this._kvStatePut(`warns:${gid}:${uid}`, list);
    return { resetCount };
  }

  async expireAllDueWarnings(nowSeconds = Math.floor(Date.now() / 1000)) {
    if (!this.db) return 0;
    await this.ensureD1Schema();
    const due = await this.db
      .prepare(`SELECT * FROM warnings WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= ? LIMIT 200`)
      .bind(nowSeconds)
      .all();
    const rows = due.results || [];
    for (const row of rows) {
      await this.db.prepare(`UPDATE warnings SET status = 'expired', resolved_at = ? WHERE id = ? AND status = 'active'`).bind(nowSeconds, row.id).run();
      await this.addModerationLog({
        groupId: row.group_id, targetUserId: row.user_id, targetUsername: row.username,
        adminId: 'system', actionType: 'warning_expired', reason: `Warning #${row.id} expired (${row.reason})`,
        createdAt: nowSeconds, expiresAt: row.expires_at, status: 'expired',
      });
    }
    return rows.length;
  }

  // --- Moderation Actions & Superseding ---
  async recordModerationAction({ groupId, userId, username = null, adminId, actionType, reason = 'No reason provided', durationSeconds = null, expiresAt = null, status = 'active', nowSeconds = Math.floor(Date.now() / 1000) }) {
    const gid = String(groupId);
    const uid = String(userId);
    const category = this._actionCategory(actionType);
    let newId = null;

    if (this.db) {
      await this.ensureD1Schema();
      const insertRes = await this.db
        .prepare(
          `INSERT INTO moderation_actions
           (group_id, user_id, username, admin_id, action_type, reason, duration_seconds, created_at, expires_at, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(gid, uid, username || null, String(adminId), actionType, reason || 'No reason provided', durationSeconds, nowSeconds, expiresAt, status)
        .run();
      newId = insertRes?.meta?.last_row_id ?? null;

      if (category.length > 0 && newId !== null) {
        const placeholders = category.map(() => '?').join(', ');
        await this.db
          .prepare(
            `UPDATE moderation_actions SET status = 'superseded', superseded_by = ?, resolved_at = ?
             WHERE group_id = ? AND user_id = ? AND id != ? AND status = 'active' AND action_type IN (${placeholders})`
          )
          .bind(newId, nowSeconds, gid, uid, newId, ...category)
          .run();
      }
    } else {
      const actions = await this._kvStateGet('active_actions_all', []);
      newId = actions.length + 1;
      for (const a of actions) {
        if (a.group_id === gid && a.user_id === uid && a.status === 'active' && category.includes(a.action_type)) {
          a.status = 'superseded';
          a.superseded_by = newId;
          a.resolved_at = nowSeconds;
        }
      }
      actions.push({
        id: newId, group_id: gid, user_id: uid, username, admin_id: String(adminId),
        action_type: actionType, reason, duration_seconds: durationSeconds,
        created_at: nowSeconds, expires_at: expiresAt, status,
      });
      await this._kvStatePut('active_actions_all', actions.slice(-500));
    }

    await this.addModerationLog({
      groupId: gid, targetUserId: uid, targetUsername: username, adminId: String(adminId),
      actionType, reason, durationSeconds, createdAt: nowSeconds, expiresAt, status,
    });
    return { id: newId };
  }

  async revokeActiveActionsByCategory(groupId, userId, actionTypes, nowSeconds = Math.floor(Date.now() / 1000)) {
    const gid = String(groupId);
    const uid = String(userId);
    if (!actionTypes.length) return;
    if (this.db) {
      await this.ensureD1Schema();
      const placeholders = actionTypes.map(() => '?').join(', ');
      await this.db
        .prepare(`UPDATE moderation_actions SET status = 'revoked', resolved_at = ? WHERE group_id = ? AND user_id = ? AND status = 'active' AND action_type IN (${placeholders})`)
        .bind(nowSeconds, gid, uid, ...actionTypes)
        .run();
      return;
    }
    const actions = await this._kvStateGet('active_actions_all', []);
    for (const a of actions) {
      if (a.group_id === gid && a.user_id === uid && a.status === 'active' && actionTypes.includes(a.action_type)) {
        a.status = 'revoked';
        a.resolved_at = nowSeconds;
      }
    }
    await this._kvStatePut('active_actions_all', actions);
  }

  async getActiveActionsForUser(groupId, userId, actionTypes) {
    const gid = String(groupId);
    const uid = String(userId);
    if (this.db) {
      await this.ensureD1Schema();
      const placeholders = actionTypes.map(() => '?').join(', ');
      const res = await this.db
        .prepare(`SELECT * FROM moderation_actions WHERE group_id = ? AND user_id = ? AND status = 'active' AND action_type IN (${placeholders}) ORDER BY created_at DESC, id DESC`)
        .bind(gid, uid, ...actionTypes)
        .all();
      return res.results || [];
    }
    const actions = await this._kvStateGet('active_actions_all', []);
    return actions.filter((a) => a.group_id === gid && a.user_id === uid && a.status === 'active' && actionTypes.includes(a.action_type)).reverse();
  }

  async getExpiredActiveActions(nowSeconds = Math.floor(Date.now() / 1000), limit = 100) {
    if (this.db) {
      await this.ensureD1Schema();
      const res = await this.db
        .prepare(`SELECT * FROM moderation_actions WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= ? ORDER BY expires_at ASC LIMIT ?`)
        .bind(nowSeconds, limit)
        .all();
      return res.results || [];
    }
    const actions = await this._kvStateGet('active_actions_all', []);
    return actions.filter((a) => a.status === 'active' && a.expires_at !== null && a.expires_at <= nowSeconds).slice(0, limit);
  }

  async hasNewerActiveAction(groupId, userId, actionType, afterId) {
    const gid = String(groupId);
    const uid = String(userId);
    const category = this._actionCategory(actionType);
    if (!category.length) return false;
    if (this.db) {
      await this.ensureD1Schema();
      const placeholders = category.map(() => '?').join(', ');
      const row = await this.db
        .prepare(`SELECT id FROM moderation_actions WHERE group_id = ? AND user_id = ? AND status = 'active' AND id > ? AND action_type IN (${placeholders}) LIMIT 1`)
        .bind(gid, uid, afterId, ...category)
        .first();
      return Boolean(row);
    }
    const actions = await this._kvStateGet('active_actions_all', []);
    return actions.some((a) => a.group_id === gid && a.user_id === uid && a.status === 'active' && a.id > afterId && category.includes(a.action_type));
  }

  async markActionExpired(actionId, nowSeconds = Math.floor(Date.now() / 1000)) {
    if (this.db) {
      await this.ensureD1Schema();
      const res = await this.db
        .prepare(`UPDATE moderation_actions SET status = 'expired', resolved_at = ? WHERE id = ? AND status = 'active'`)
        .bind(nowSeconds, actionId)
        .run();
      return (res?.meta?.changes ?? 0) > 0;
    }
    const actions = await this._kvStateGet('active_actions_all', []);
    const item = actions.find((a) => a.id === actionId && a.status === 'active');
    if (!item) return false;
    item.status = 'expired';
    item.resolved_at = nowSeconds;
    await this._kvStatePut('active_actions_all', actions);
    return true;
  }

  // --- Moderation Logs ---
  async addModerationLog({ groupId, targetUserId, targetUsername = null, adminId, actionType, reason = null, durationSeconds = null, createdAt = Math.floor(Date.now() / 1000), expiresAt = null, status = 'completed' }) {
    const gid = String(groupId);
    if (this.db) {
      await this.ensureD1Schema();
      await this.db
        .prepare(
          `INSERT INTO moderation_logs
           (group_id, target_user_id, target_username, admin_id, action_type, reason, duration_seconds, created_at, expires_at, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .bind(gid, String(targetUserId), targetUsername || null, String(adminId), actionType, reason, durationSeconds, createdAt, expiresAt, status)
        .run();
      return;
    }
    const logs = await this._kvStateGet(`logs:${gid}`, []);
    logs.unshift({
      group_id: gid, target_user_id: String(targetUserId), target_username: targetUsername,
      admin_id: String(adminId), action_type: actionType, reason, duration_seconds: durationSeconds,
      created_at: createdAt, expires_at: expiresAt, status,
    });
    await this._kvStatePut(`logs:${gid}`, logs.slice(0, 100));
  }

  async getModerationLogs(groupId, limit = 15) {
    const gid = String(groupId);
    if (this.db) {
      await this.ensureD1Schema();
      const res = await this.db
        .prepare(`SELECT * FROM moderation_logs WHERE group_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`)
        .bind(gid, limit)
        .all();
      return res.results || [];
    }
    const logs = await this._kvStateGet(`logs:${gid}`, []);
    return logs.slice(0, limit);
  }

  // --- CAPTCHA Verifications ---
  async createPendingVerification({ groupId, userId, username = null, messageId = null, expectedAnswer, expiresAt, nowSeconds = Math.floor(Date.now() / 1000) }) {
    const gid = String(groupId);
    const uid = String(userId);
    if (this.db) {
      await this.ensureD1Schema();
      await this.db.prepare(`UPDATE pending_verifications SET status = 'expired', resolved_at = ? WHERE group_id = ? AND user_id = ? AND status = 'pending'`).bind(nowSeconds, gid, uid).run();
      const res = await this.db
        .prepare(`INSERT INTO pending_verifications (group_id, user_id, username, message_id, expected_answer, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`)
        .bind(gid, uid, username || null, messageId, String(expectedAnswer), nowSeconds, expiresAt)
        .run();
      return { id: res?.meta?.last_row_id ?? null };
    }
    const list = await this._kvStateGet('pending_verifications_all', []);
    for (const v of list) {
      if (v.group_id === gid && v.user_id === uid && v.status === 'pending') v.status = 'expired';
    }
    const id = list.length + 1;
    list.push({ id, group_id: gid, user_id: uid, username, message_id: messageId, expected_answer: String(expectedAnswer), status: 'pending', created_at: nowSeconds, expires_at: expiresAt });
    await this._kvStatePut('pending_verifications_all', list.slice(-200));
    return { id };
  }

  async getPendingVerification(groupId, userId) {
    const gid = String(groupId);
    const uid = String(userId);
    if (this.db) {
      await this.ensureD1Schema();
      return this.db.prepare(`SELECT * FROM pending_verifications WHERE group_id = ? AND user_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1`).bind(gid, uid).first();
    }
    const list = await this._kvStateGet('pending_verifications_all', []);
    return [...list].reverse().find((v) => v.group_id === gid && v.user_id === uid && v.status === 'pending') || null;
  }

  async updateVerificationStatus(id, status, nowSeconds = Math.floor(Date.now() / 1000)) {
    if (this.db) {
      await this.ensureD1Schema();
      await this.db.prepare(`UPDATE pending_verifications SET status = ?, resolved_at = ? WHERE id = ? AND status = 'pending'`).bind(status, nowSeconds, id).run();
      return;
    }
    const list = await this._kvStateGet('pending_verifications_all', []);
    const item = list.find((v) => v.id === id && v.status === 'pending');
    if (item) {
      item.status = status;
      item.resolved_at = nowSeconds;
      await this._kvStatePut('pending_verifications_all', list);
    }
  }

  async getExpiredVerifications(nowSeconds = Math.floor(Date.now() / 1000), limit = 100) {
    if (this.db) {
      await this.ensureD1Schema();
      const res = await this.db.prepare(`SELECT * FROM pending_verifications WHERE status = 'pending' AND expires_at <= ? ORDER BY expires_at ASC LIMIT ?`).bind(nowSeconds, limit).all();
      return res.results || [];
    }
    const list = await this._kvStateGet('pending_verifications_all', []);
    return list.filter((v) => v.status === 'pending' && v.expires_at <= nowSeconds).slice(0, limit);
  }

  // --- Suspicious Events ---
  async recordSuspiciousEvent(groupId, userId, eventType, details = '', nowSeconds = Math.floor(Date.now() / 1000)) {
    const gid = String(groupId);
    const uid = String(userId);
    if (this.db) {
      await this.ensureD1Schema();
      await this.db.prepare(`INSERT INTO suspicious_events (group_id, user_id, event_type, details, created_at) VALUES (?, ?, ?, ?, ?)`).bind(gid, uid, eventType, details, nowSeconds).run();
      return;
    }
    const events = await this._kvStateGet(`susp:${gid}:${uid}`, []);
    events.push({ event_type: eventType, details, created_at: nowSeconds });
    await this._kvStatePut(`susp:${gid}:${uid}`, events.slice(-50));
  }

  async countRecentSuspiciousEvents(groupId, userId, windowSeconds, nowSeconds = Math.floor(Date.now() / 1000)) {
    const gid = String(groupId);
    const uid = String(userId);
    const since = nowSeconds - windowSeconds;
    if (this.db) {
      await this.ensureD1Schema();
      const row = await this.db.prepare(`SELECT COUNT(*) AS cnt FROM suspicious_events WHERE group_id = ? AND user_id = ? AND created_at >= ?`).bind(gid, uid, since).first();
      return Number(row?.cnt || 0);
    }
    const events = await this._kvStateGet(`susp:${gid}:${uid}`, []);
    return events.filter((e) => e.created_at >= since).length;
  }

  // --- Ephemeral KV Helpers ---
  async kvGetJson(key) {
    if (!this.kv) return null;
    try { return await this.kv.get(key, 'json'); } catch { return null; }
  }

  async kvPutJson(key, value, ttlSeconds = 120) {
    if (!this.kv) return;
    await this.kv.put(key, JSON.stringify(value), { expirationTtl: Math.max(60, Math.floor(ttlSeconds)) }).catch(() => {});
  }

  async kvDelete(key) {
    if (!this.kv) return;
    await this.kv.delete(key).catch(() => {});
  }
}

// ============================================================================
// 5. MANDATORY CHANNEL SUBSCRIPTION VERIFICATION (@globalizationbd)
// ============================================================================

const VALID_CHANNEL_STATUSES = new Set(['creator', 'administrator', 'member']);

export function isValidChannelMember(member) {
  if (!member || typeof member !== 'object') return false;
  if (VALID_CHANNEL_STATUSES.has(member.status)) return true;
  if (member.status === 'restricted' && member.is_member === true) return true;
  return false;
}

function buildSubscriptionPrompt(env, userId) {
  const { username, url } = getMandatoryChannel(env);
  return {
    text: [
      '🔒 <b>ACCESS VERIFICATION REQUIRED</b>',
      '',
      'To use this bot, you must first join our official Telegram channel.',
      '',
      `📢 <b>Channel:</b> ${escapeHtml(username)}`,
      '',
      'Please join the channel and verify your subscription.',
    ].join('\n'),
    reply_markup: {
      inline_keyboard: [
        [{ text: '📢 Join Channel', url }],
        [{ text: '✅ Verify Subscription', callback_data: `verify_sub:${userId}` }],
      ],
    },
  };
}

async function checkChannelMembership({ telegram, storage, env, userId, bypassCache = false }) {
  if (!userId) return { ok: false, isMember: false };
  const { username, cacheTtlSeconds } = getMandatoryChannel(env);
  const cacheKey = `ch_verify:${username}:${userId}`;

  if (!bypassCache && storage) {
    const cached = await storage.kvGetJson(cacheKey);
    if (cached?.isMember && cached.expiresAt > Math.floor(Date.now() / 1000)) {
      return { ok: true, isMember: true, cached: true };
    }
  }

  const res = await telegram.getChatMember(username, userId);
  if (!res.ok) {
    // Fail closed if membership cannot be confirmed
    return { ok: false, isMember: false };
  }

  const isMember = isValidChannelMember(res.result);
  if (storage) {
    if (isMember) {
      await storage.kvPutJson(cacheKey, { isMember: true, expiresAt: Math.floor(Date.now() / 1000) + cacheTtlSeconds }, cacheTtlSeconds);
    } else {
      await storage.kvDelete(cacheKey);
    }
  }
  return { ok: true, isMember, status: res.result?.status || 'unknown', cached: false };
}

async function requireChannelSubscription({ telegram, storage, env, chatId, userId, replyToMessageId = null }) {
  const check = await checkChannelMembership({ telegram, storage, env, userId, bypassCache: false });
  if (check.ok && check.isMember) return true;
  const prompt = buildSubscriptionPrompt(env, userId);
  const extra = { reply_markup: prompt.reply_markup };
  if (replyToMessageId) extra.reply_to_message_id = replyToMessageId;
  await telegram.sendMessage(chatId, prompt.text, extra);
  return false;
}

async function handleVerifySubscriptionCallback({ telegram, storage, env, callbackQuery }) {
  const match = /^verify_sub:(\d+)$/.exec(callbackQuery.data || '');
  if (!match) {
    await telegram.answerCallbackQuery(callbackQuery.id, 'Invalid verification request.', true);
    return;
  }
  const expectedUserId = match[1];
  const actualUserId = String(callbackQuery.from?.id || '');
  if (!actualUserId || actualUserId !== expectedUserId) {
    await telegram.answerCallbackQuery(callbackQuery.id, '⛔ This verification button belongs to another user.', true);
    return;
  }

  const check = await checkChannelMembership({ telegram, storage, env, userId: actualUserId, bypassCache: true });
  if (!check.ok) {
    await telegram.answerCallbackQuery(callbackQuery.id, '⚠️ Verification failed right now. Ensure the bot is an admin in the channel.', true);
    return;
  }
  if (!check.isMember) {
    const { username } = getMandatoryChannel(env);
    await telegram.answerCallbackQuery(callbackQuery.id, `❌ You have not joined ${username} yet. Please join first, then tap Verify.`, true);
    return;
  }

  await telegram.answerCallbackQuery(callbackQuery.id, '✅ Subscription verified! Access granted.', false);
  if (callbackQuery.message?.chat?.id && callbackQuery.message?.message_id) {
    await telegram.editMessageText(
      callbackQuery.message.chat.id,
      callbackQuery.message.message_id,
      '✅ <b>SUBSCRIPTION VERIFIED</b>\n\nThank you for joining! You now have full access to bot commands. Send /help to view available commands.'
    );
  }
}

// ============================================================================
// 6. REPLY-BASED MODERATION ENGINE & WARNING ESCALATION
// ============================================================================

const MISSING_REPLY_MESSAGE = "Please reply to a user's message to use this command.";

async function tryPrivateNotify(telegram, userId, htmlText) {
  if (!userId) return false;
  try {
    const res = await telegram.sendMessage(userId, htmlText);
    return res.ok;
  } catch {
    return false;
  }
}

async function resolveModerationTarget({ telegram, message, explicitUserId = null, allowAdminTarget = false }) {
  const sender = message.from;
  let targetUser = message.reply_to_message?.from || null;

  if (!targetUser && explicitUserId && /^\d+$/.test(String(explicitUserId))) {
    const lookup = await telegram.getChatMember(message.chat.id, Number(explicitUserId));
    if (lookup.ok && lookup.result?.user) targetUser = lookup.result.user;
    else return { ok: false, error: 'User not found in this group.' };
  }

  if (!targetUser || !targetUser.id) return { ok: false, error: MISSING_REPLY_MESSAGE };
  if (sender && String(targetUser.id) === String(sender.id)) {
    return { ok: false, error: 'You cannot perform this moderation action on yourself.' };
  }
  const me = await telegram.getMe();
  if (me.ok && String(targetUser.id) === String(me.result.id)) {
    return { ok: false, error: 'I cannot perform moderation actions on myself.' };
  }

  if (!allowAdminTarget) {
    const memberRes = await telegram.getChatMember(message.chat.id, targetUser.id);
    if (memberRes.ok) {
      const status = memberRes.result?.status;
      if (status === 'administrator' || status === 'creator') {
        return { ok: false, error: 'Cannot perform this moderation action on a group administrator.' };
      }
      return { ok: true, target: targetUser, memberStatus: status, memberInfo: memberRes.result };
    }
  }
  return { ok: true, target: targetUser, memberStatus: 'unknown', memberInfo: null };
}

function parseDurationAndReason(argsText, { requireDuration = false, maxDays = 365, nowSeconds } = {}) {
  const trimmed = (argsText || '').trim();
  if (!trimmed) {
    if (requireDuration) {
      return { ok: false, error: 'Please specify a valid duration using m (minutes), h (hours), or d (days), e.g. 1m, 4h, or 9d.' };
    }
    return { ok: true, duration: null, reason: 'No reason provided' };
  }
  const parts = trimmed.split(/\s+/);
  if (requireDuration || isDurationCandidate(parts[0])) {
    const parsed = parseDuration(parts[0], { maxDays, nowSeconds });
    if (!parsed.ok) return { ok: false, error: parsed.error };
    return { ok: true, duration: parsed, reason: parts.slice(1).join(' ').trim() || 'No reason provided' };
  }
  return { ok: true, duration: null, reason: trimmed };
}

async function executeWarn({ telegram, storage, env, chatId, groupTitle, target, admin, argsText = '', settings, nowSeconds }) {
  const maxDays = Number(env?.MAX_DURATION_DAYS || 365);
  const parsedArgs = parseDurationAndReason(argsText, { requireDuration: false, maxDays, nowSeconds });
  if (!parsedArgs.ok) return { ok: false, error: parsedArgs.error };

  let duration = parsedArgs.duration;
  if (!duration && settings.warnings.defaultExpiration) {
    const defaultParsed = parseDuration(settings.warnings.defaultExpiration, { maxDays, nowSeconds });
    if (defaultParsed.ok) duration = defaultParsed;
  }

  const maxWarnings = Math.max(1, Number(settings.warnings.maxWarnings || 3));
  const warnResult = await storage.addWarning({
    groupId: chatId, userId: target.id, username: target.username || null,
    adminId: admin.id, adminName: formatUserDisplay(admin), reason: parsedArgs.reason,
    expiresAt: duration ? duration.expiresAt : null, nowSeconds,
  });

  await storage.addModerationLog({
    groupId: chatId, targetUserId: target.id, targetUsername: target.username || null,
    adminId: admin.id, actionType: 'warn', reason: parsedArgs.reason,
    durationSeconds: duration ? duration.seconds : null, createdAt: nowSeconds,
    expiresAt: duration ? duration.expiresAt : null, status: 'active',
  });

  const lines = [
    '⚠️ <b>WARNING ISSUED</b>',
    `<b>User:</b> ${escapeHtml(formatUserDisplay(target))}`,
    `<b>Reason:</b> ${escapeHtml(parsedArgs.reason)}`,
    `<b>Warnings:</b> ${warnResult.activeCount}/${maxWarnings}`,
  ];
  if (duration) lines.push(`<b>Expires In:</b> ${escapeHtml(duration.label)}`);
  lines.push(`<b>Issued By:</b> ${escapeHtml(formatUserDisplay(admin))}`);

  await telegram.sendMessage(chatId, lines.join('\n'));
  await tryPrivateNotify(
    telegram, target.id,
    `⚠️ You received a warning in <b>${escapeHtml(groupTitle || 'the group')}</b>.\n<b>Reason:</b> ${escapeHtml(parsedArgs.reason)}\n<b>Warnings:</b> ${warnResult.activeCount}/${maxWarnings}`
  );

  if (warnResult.activeCount >= maxWarnings) {
    const isRepeat = warnResult.activeCount > maxWarnings;
    const action = isRepeat ? settings.warnings.repeatEscalationAction : settings.warnings.escalationAction;
    const durToken = isRepeat ? settings.warnings.repeatEscalationDuration : settings.warnings.escalationDuration;
    const systemAdmin = { id: 'system', first_name: 'Auto-Moderation' };
    const escReason = `Automatic escalation: reached ${warnResult.activeCount}/${maxWarnings} active warnings`;

    if (action === 'temp_mute' || action === 'mute') {
      const activeMutes = await storage.getActiveActionsForUser(chatId, target.id, ['mute', 'temp_mute']);
      if (!(activeMutes.length > 0 && activeMutes[0].admin_id === 'system' && activeMutes[0].expires_at > nowSeconds)) {
        await executeMute({
          telegram, storage, env, chatId, groupTitle, target, admin: systemAdmin,
          argsText: action === 'temp_mute' ? `${durToken || '4h'} ${escReason}` : escReason,
          skipAlreadyMutedCheck: true, nowSeconds,
        });
      }
    } else if (action === 'temp_ban') {
      const activeBans = await storage.getActiveActionsForUser(chatId, target.id, ['ban', 'temp_ban']);
      if (!(activeBans.length > 0 && activeBans[0].admin_id === 'system')) {
        await executeTempBan({
          telegram, storage, env, chatId, groupTitle, target, admin: systemAdmin,
          argsText: `${durToken || '1d'} ${escReason}`, nowSeconds,
        });
      }
    } else if (action === 'ban') {
      await executeBan({ telegram, storage, chatId, groupTitle, target, admin: systemAdmin, reason: escReason, nowSeconds });
    } else if (action === 'kick') {
      await executeKick({ telegram, storage, chatId, groupTitle, target, admin: systemAdmin, reason: escReason, nowSeconds });
    }
  }
  return { ok: true, activeCount: warnResult.activeCount };
}

async function executeUnwarn({ telegram, storage, chatId, target, admin, settings, nowSeconds }) {
  const maxWarnings = Math.max(1, Number(settings.warnings.maxWarnings || 3));
  const res = await storage.revokeLatestWarning(chatId, target.id, admin.id, nowSeconds);
  if (!res.removed) return { ok: false, error: `${formatUserDisplay(target)} has no active warnings to remove.` };
  await storage.addModerationLog({
    groupId: chatId, targetUserId: target.id, targetUsername: target.username || null,
    adminId: admin.id, actionType: 'unwarn', reason: `Removed warning #${res.warning.id}`,
    createdAt: nowSeconds, status: 'revoked',
  });
  await telegram.sendMessage(
    chatId,
    `✅ <b>WARNING REMOVED</b>\n<b>User:</b> ${escapeHtml(formatUserDisplay(target))}\n<b>Remaining Warnings:</b> ${res.remainingCount}/${maxWarnings}\n<b>Removed By:</b> ${escapeHtml(formatUserDisplay(admin))}`
  );
  return { ok: true };
}

async function executeResetWarn({ telegram, storage, chatId, target, admin, nowSeconds }) {
  const res = await storage.resetAllWarnings(chatId, target.id, admin.id, nowSeconds);
  if (res.resetCount === 0) return { ok: false, error: `${formatUserDisplay(target)} has no active warnings to reset.` };
  await storage.addModerationLog({
    groupId: chatId, targetUserId: target.id, targetUsername: target.username || null,
    adminId: admin.id, actionType: 'resetwarn', reason: `Reset ${res.resetCount} active warning(s)`,
    createdAt: nowSeconds, status: 'reset',
  });
  await telegram.sendMessage(
    chatId,
    `🔄 <b>WARNINGS RESET</b>\n<b>User:</b> ${escapeHtml(formatUserDisplay(target))}\n<b>Cleared Warnings:</b> ${res.resetCount}\n<b>Reset By:</b> ${escapeHtml(formatUserDisplay(admin))}`
  );
  return { ok: true };
}

async function executeViewWarnings({ telegram, storage, chatId, target, settings, nowSeconds }) {
  const maxWarnings = Math.max(1, Number(settings.warnings.maxWarnings || 3));
  const active = await storage.getActiveWarnings(chatId, target.id, nowSeconds);
  const history = await storage.getWarningHistory(chatId, target.id, 10, nowSeconds);
  const lines = [
    '📋 <b>WARNING HISTORY</b>',
    `<b>User:</b> ${escapeHtml(formatUserDisplay(target))}`,
    `<b>Active Warning Count:</b> ${active.length}/${maxWarnings}`,
    '',
  ];
  if (history.length === 0) lines.push('No warning records found.');
  else {
    for (const w of history) {
      const dateStr = new Date(w.created_at * 1000).toISOString().slice(0, 10);
      const badge = w.status === 'active' ? '🔴 Active' : `⚪ ${w.status}`;
      lines.push(`• <b>#${w.id}</b> [${badge}] ${escapeHtml(w.reason)} (${dateStr})`);
    }
  }
  await telegram.sendMessage(chatId, lines.join('\n'));
  return { ok: true };
}

async function executeMute({ telegram, storage, env, chatId, groupTitle, target, admin, argsText = '', memberInfo = null, skipAlreadyMutedCheck = false, nowSeconds }) {
  const maxDays = Number(env?.MAX_DURATION_DAYS || 365);
  const parsedArgs = parseDurationAndReason(argsText, { requireDuration: false, maxDays, nowSeconds });
  if (!parsedArgs.ok) return { ok: false, error: parsedArgs.error };

  if (!skipAlreadyMutedCheck && memberInfo?.status === 'restricted' && memberInfo?.can_send_messages === false) {
    return { ok: false, error: `${formatUserDisplay(target)} is already muted.` };
  }

  const { duration, reason } = parsedArgs;
  const apiRes = await telegram.restrictChatMember(chatId, target.id, MUTED_PERMISSIONS, {
    untilDate: duration ? duration.expiresAt : undefined,
  });
  if (!apiRes.ok) return { ok: false, error: `Failed to mute user: ${apiRes.description}` };

  await storage.recordModerationAction({
    groupId: chatId, userId: target.id, username: target.username || null, adminId: admin.id,
    actionType: duration ? 'temp_mute' : 'mute', reason,
    durationSeconds: duration ? duration.seconds : null, expiresAt: duration ? duration.expiresAt : null,
    status: 'active', nowSeconds,
  });

  const durLabel = duration ? duration.label : 'Permanent';
  await telegram.sendMessage(
    chatId,
    `🔇 <b>USER MUTED</b>\n<b>User:</b> ${escapeHtml(formatUserDisplay(target))}\n<b>Duration:</b> ${escapeHtml(durLabel)}\n<b>Reason:</b> ${escapeHtml(reason)}\n<b>Issued By:</b> ${escapeHtml(formatUserDisplay(admin))}`
  );
  await tryPrivateNotify(telegram, target.id, `🔇 You have been muted in <b>${escapeHtml(groupTitle || 'the group')}</b>.\n<b>Duration:</b> ${escapeHtml(durLabel)}\n<b>Reason:</b> ${escapeHtml(reason)}`);
  return { ok: true };
}

async function executeUnmute({ telegram, storage, chatId, target, admin, memberInfo = null, nowSeconds }) {
  const activeMutes = await storage.getActiveActionsForUser(chatId, target.id, ['mute', 'temp_mute']);
  const isTelegramMuted = memberInfo?.status === 'restricted' && memberInfo?.can_send_messages === false;
  if (!isTelegramMuted && activeMutes.length === 0) return { ok: false, error: `${formatUserDisplay(target)} is not currently muted.` };

  const apiRes = await telegram.restoreMemberPermissions(chatId, target.id);
  if (!apiRes.ok) return { ok: false, error: `Failed to unmute user: ${apiRes.description}` };

  await storage.revokeActiveActionsByCategory(chatId, target.id, ['mute', 'temp_mute'], nowSeconds);
  await storage.addModerationLog({
    groupId: chatId, targetUserId: target.id, targetUsername: target.username || null,
    adminId: admin.id, actionType: 'unmute', reason: 'Manual unmute', createdAt: nowSeconds, status: 'completed',
  });
  await telegram.sendMessage(chatId, `🔊 <b>USER UNMUTED</b>\n<b>User:</b> ${escapeHtml(formatUserDisplay(target))}\n<b>Action By:</b> ${escapeHtml(formatUserDisplay(admin))}`);
  return { ok: true };
}

async function executeBan({ telegram, storage, chatId, groupTitle, target, admin, reason = 'No reason provided', memberStatus = 'unknown', nowSeconds }) {
  if (memberStatus === 'kicked') return { ok: false, error: `${formatUserDisplay(target)} is already banned.` };
  const apiRes = await telegram.banChatMember(chatId, target.id);
  if (!apiRes.ok) return { ok: false, error: `Failed to ban user: ${apiRes.description}` };

  await storage.recordModerationAction({
    groupId: chatId, userId: target.id, username: target.username || null, adminId: admin.id,
    actionType: 'ban', reason: reason || 'No reason provided', status: 'active', nowSeconds,
  });
  await telegram.sendMessage(
    chatId,
    `🚫 <b>USER BANNED</b>\n<b>User:</b> ${escapeHtml(formatUserDisplay(target))}\n<b>Duration:</b> Permanent\n<b>Reason:</b> ${escapeHtml(reason || 'No reason provided')}\n<b>Issued By:</b> ${escapeHtml(formatUserDisplay(admin))}`
  );
  await tryPrivateNotify(telegram, target.id, `🚫 You have been permanently banned from <b>${escapeHtml(groupTitle || 'the group')}</b>.\n<b>Reason:</b> ${escapeHtml(reason || 'No reason provided')}`);
  return { ok: true };
}

async function executeTempBan({ telegram, storage, env, chatId, groupTitle, target, admin, argsText = '', memberStatus = 'unknown', nowSeconds }) {
  if (memberStatus === 'kicked') return { ok: false, error: `${formatUserDisplay(target)} is already banned.` };
  const maxDays = Number(env?.MAX_DURATION_DAYS || 365);
  const parsedArgs = parseDurationAndReason(argsText, { requireDuration: true, maxDays, nowSeconds });
  if (!parsedArgs.ok) return { ok: false, error: parsedArgs.error };

  const { duration, reason } = parsedArgs;
  const apiRes = await telegram.banChatMember(chatId, target.id, { untilDate: duration.expiresAt });
  if (!apiRes.ok) return { ok: false, error: `Failed to temporarily ban user: ${apiRes.description}` };

  await storage.recordModerationAction({
    groupId: chatId, userId: target.id, username: target.username || null, adminId: admin.id,
    actionType: 'temp_ban', reason, durationSeconds: duration.seconds, expiresAt: duration.expiresAt,
    status: 'active', nowSeconds,
  });
  await telegram.sendMessage(
    chatId,
    `🚫 <b>USER TEMPORARILY BANNED</b>\n<b>User:</b> ${escapeHtml(formatUserDisplay(target))}\n<b>Duration:</b> ${escapeHtml(duration.label)}\n<b>Reason:</b> ${escapeHtml(reason)}\n<b>Issued By:</b> ${escapeHtml(formatUserDisplay(admin))}`
  );
  await tryPrivateNotify(telegram, target.id, `🚫 You have been temporarily banned from <b>${escapeHtml(groupTitle || 'the group')}</b> for <b>${escapeHtml(duration.label)}</b>.\n<b>Reason:</b> ${escapeHtml(reason)}`);
  return { ok: true };
}

async function executeUnban({ telegram, storage, chatId, target, admin, memberStatus = 'unknown', nowSeconds }) {
  const activeBans = await storage.getActiveActionsForUser(chatId, target.id, ['ban', 'temp_ban']);
  if (memberStatus !== 'kicked' && activeBans.length === 0) return { ok: false, error: `${formatUserDisplay(target)} is not currently banned.` };

  const apiRes = await telegram.unbanChatMember(chatId, target.id, true);
  if (!apiRes.ok) return { ok: false, error: `Failed to unban user: ${apiRes.description}` };

  await storage.revokeActiveActionsByCategory(chatId, target.id, ['ban', 'temp_ban'], nowSeconds);
  await storage.addModerationLog({
    groupId: chatId, targetUserId: target.id, targetUsername: target.username || null,
    adminId: admin.id, actionType: 'unban', reason: 'Manual unban', createdAt: nowSeconds, status: 'completed',
  });
  await telegram.sendMessage(chatId, `✅ <b>USER UNBANNED</b>\n<b>User:</b> ${escapeHtml(formatUserDisplay(target))}\n<b>Action By:</b> ${escapeHtml(formatUserDisplay(admin))}`);
  return { ok: true };
}

async function executeKick({ telegram, storage, chatId, groupTitle, target, admin, reason = 'No reason provided', nowSeconds }) {
  const banRes = await telegram.banChatMember(chatId, target.id);
  if (!banRes.ok) return { ok: false, error: `Failed to kick user: ${banRes.description}` };
  await telegram.unbanChatMember(chatId, target.id, false);

  await storage.recordModerationAction({
    groupId: chatId, userId: target.id, username: target.username || null, adminId: admin.id,
    actionType: 'kick', reason: reason || 'No reason provided', status: 'completed', nowSeconds,
  });
  await telegram.sendMessage(
    chatId,
    `👢 <b>USER KICKED</b>\n<b>User:</b> ${escapeHtml(formatUserDisplay(target))}\n<b>Reason:</b> ${escapeHtml(reason || 'No reason provided')}\n<b>Issued By:</b> ${escapeHtml(formatUserDisplay(admin))}`
  );
  await tryPrivateNotify(telegram, target.id, `👢 You have been kicked from <b>${escapeHtml(groupTitle || 'the group')}</b>.\n<b>Reason:</b> ${escapeHtml(reason || 'No reason provided')}`);
  return { ok: true };
}

async function executeRestrict({ telegram, storage, env, chatId, target, admin, argsText = '', nowSeconds }) {
  const maxDays = Number(env?.MAX_DURATION_DAYS || 365);
  const parsedArgs = parseDurationAndReason(argsText, { requireDuration: false, maxDays, nowSeconds });
  if (!parsedArgs.ok) return { ok: false, error: parsedArgs.error };

  const { duration, reason } = parsedArgs;
  const apiRes = await telegram.restrictChatMember(chatId, target.id, RESTRICTED_MEDIA_PERMISSIONS, {
    untilDate: duration ? duration.expiresAt : undefined,
  });
  if (!apiRes.ok) return { ok: false, error: `Failed to restrict user: ${apiRes.description}` };

  await storage.recordModerationAction({
    groupId: chatId, userId: target.id, username: target.username || null, adminId: admin.id,
    actionType: 'restrict', reason, durationSeconds: duration ? duration.seconds : null,
    expiresAt: duration ? duration.expiresAt : null, status: 'active', nowSeconds,
  });
  await telegram.sendMessage(
    chatId,
    `🔒 <b>USER RESTRICTED</b>\n<b>User:</b> ${escapeHtml(formatUserDisplay(target))}\n<b>Duration:</b> ${escapeHtml(duration ? duration.label : 'Permanent')}\n<b>Reason:</b> ${escapeHtml(reason)}\n<b>Issued By:</b> ${escapeHtml(formatUserDisplay(admin))}`
  );
  return { ok: true };
}

async function executeUnrestrict({ telegram, storage, chatId, target, admin, nowSeconds }) {
  const apiRes = await telegram.restoreMemberPermissions(chatId, target.id);
  if (!apiRes.ok) return { ok: false, error: `Failed to unrestrict user: ${apiRes.description}` };
  await storage.revokeActiveActionsByCategory(chatId, target.id, ['mute', 'temp_mute', 'restrict'], nowSeconds);
  await storage.addModerationLog({
    groupId: chatId, targetUserId: target.id, targetUsername: target.username || null,
    adminId: admin.id, actionType: 'unrestrict', reason: 'Manual unrestrict', createdAt: nowSeconds, status: 'completed',
  });
  await telegram.sendMessage(chatId, `🔓 <b>USER UNRESTRICTED</b>\n<b>User:</b> ${escapeHtml(formatUserDisplay(target))}\n<b>Action By:</b> ${escapeHtml(formatUserDisplay(admin))}`);
  return { ok: true };
}

async function executePurge({ telegram, storage, message, admin, nowSeconds }) {
  if (!message.reply_to_message?.message_id) return { ok: false, error: MISSING_REPLY_MESSAGE };
  const startId = message.reply_to_message.message_id;
  const endId = message.message_id;
  if (endId < startId) return { ok: false, error: 'Cannot determine a valid message range to purge.' };

  const totalSpan = endId - startId + 1;
  const cappedEnd = totalSpan > 100 ? startId + 99 : endId;
  const ids = [];
  for (let id = startId; id <= cappedEnd; id++) ids.push(id);

  const delRes = await telegram.deleteMessages(message.chat.id, ids);
  await storage.addModerationLog({
    groupId: message.chat.id, targetUserId: String(message.reply_to_message.from?.id || 'range'),
    targetUsername: message.reply_to_message.from?.username || null, adminId: admin.id,
    actionType: 'purge', reason: `Purged ${delRes.deletedCount} message(s) (${startId}-${cappedEnd})`,
    createdAt: nowSeconds, status: 'completed',
  });
  await telegram.sendMessage(
    message.chat.id,
    `🧹 <b>PURGE COMPLETE</b>\nDeleted ${delRes.deletedCount} eligible message(s)${totalSpan > 100 ? ' (capped at 100 per command)' : ''}.`
  );
  return { ok: true };
}

function formatModerationLogs(logs) {
  if (!logs || logs.length === 0) return '📜 <b>MODERATION LOGS</b>\n\nNo moderation events recorded yet.';
  const lines = ['📜 <b>RECENT MODERATION LOGS</b>', ''];
  for (const log of logs) {
    const time = new Date(log.created_at * 1000).toISOString().replace('T', ' ').slice(0, 16);
    const dur = log.duration_seconds ? ` (${formatDuration(log.duration_seconds)})` : '';
    const target = log.target_username ? `@${log.target_username}` : log.target_user_id;
    lines.push(`• <b>${escapeHtml(log.action_type.toUpperCase())}</b>${escapeHtml(dur)} | Target: <code>${escapeHtml(target)}</code> | By: <code>${escapeHtml(log.admin_id)}</code> | ${escapeHtml(log.status)} | ${time} UTC`);
  }
  return lines.join('\n');
}

// ============================================================================
// 7. SECURITY & AUTO-MODERATION ENGINE
// ============================================================================

const URL_REGEX = /(?:https?:\/\/|www\.|t\.me\/|telegram\.me\/)[^\s<>]+|(?:^|\s)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:com|net|org|io|me|bd|xyz|info|biz|co|app|dev|gg|ly|tk|ml|ga|cf)(?:\/[^\s]*)?)/gi;

function extractMessageText(message) {
  return (message?.text || message?.caption || '').trim();
}

function extractUrls(message) {
  const urls = new Set();
  const text = extractMessageText(message);
  const entities = [...(message?.entities || []), ...(message?.caption_entities || [])];
  for (const e of entities) {
    if (e.type === 'text_link' && e.url) urls.add(e.url.toLowerCase());
    else if (e.type === 'url' && text) urls.add(text.slice(e.offset, e.offset + e.length).toLowerCase());
  }
  if (text) {
    let m;
    URL_REGEX.lastIndex = 0;
    while ((m = URL_REGEX.exec(text)) !== null) {
      const candidate = (m[1] || m[0]).trim().toLowerCase();
      if (candidate) urls.add(candidate);
    }
  }
  return [...urls];
}

function extractHost(rawUrl) {
  try {
    const u = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
    return u.hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return rawUrl.toLowerCase();
  }
}

export function checkBadWords(text, badWordsConfig) {
  if (!badWordsConfig?.enabled || !text) return { matched: false };
  const normalized = text.toLowerCase().normalize('NFKC');
  const exceptions = (badWordsConfig.exceptions || []).map((w) => w.toLowerCase().normalize('NFKC'));
  const wordList = [];
  if (badWordsConfig.useDefaultEnglish) wordList.push(...DEFAULT_ENGLISH_BAD_WORDS);
  if (badWordsConfig.useDefaultBengali) wordList.push(...DEFAULT_BENGALI_BAD_WORDS);
  if (Array.isArray(badWordsConfig.customWords)) wordList.push(...badWordsConfig.customWords);

  for (const rawWord of wordList) {
    const word = String(rawWord || '').trim().toLowerCase().normalize('NFKC');
    if (!word || exceptions.includes(word)) continue;
    if (/^[a-z0-9_\s]+$/i.test(word)) {
      const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i').test(normalized)) return { matched: true, word };
    } else if (normalized.includes(word)) {
      return { matched: true, word };
    }
  }
  return { matched: false };
}

export function checkLinks(message, linksConfig) {
  if (!linksConfig?.enabled) return { violation: false };
  const urls = extractUrls(message);
  if (urls.length === 0) return { violation: false };
  const whitelist = (linksConfig.whitelist || []).map((d) => d.toLowerCase());
  const blacklist = (linksConfig.blacklist || []).map((d) => d.toLowerCase());

  for (const url of urls) {
    const host = extractHost(url);
    if (whitelist.some((w) => url.includes(w) || host === w || host.endsWith(`.${w}`))) continue;
    const isBlacklisted = blacklist.some((b) => url.includes(b) || host === b || host.endsWith(`.${b}`));
    if (isBlacklisted || linksConfig.blockAllLinks) {
      return { violation: true, url, reason: isBlacklisted ? `Blacklisted link (${host})` : `Unauthorized link (${host})` };
    }
  }
  return { violation: false };
}

export function checkMessageFilters(message, filtersConfig) {
  if (!filtersConfig) return { violation: false };
  const isForwarded = Boolean(message.forward_origin || message.forward_from || message.forward_from_chat || message.forward_date);
  if (filtersConfig.forwarded && isForwarded) return { violation: true, reason: 'Forwarded messages are not allowed' };
  if (filtersConfig.images && message.photo?.length) return { violation: true, reason: 'Images are not allowed' };
  if (filtersConfig.videos && (message.video || message.video_note)) return { violation: true, reason: 'Videos are not allowed' };
  if (filtersConfig.documents && message.document && !message.animation) return { violation: true, reason: 'Documents are not allowed' };
  if (filtersConfig.stickers && message.sticker) return { violation: true, reason: 'Stickers are not allowed' };
  if (filtersConfig.gifs && message.animation) return { violation: true, reason: 'GIFs are not allowed' };
  if (filtersConfig.contacts && message.contact) return { violation: true, reason: 'Contact sharing is not allowed' };
  if (filtersConfig.links && extractUrls(message).length > 0) return { violation: true, reason: 'Links are filtered in this group' };
  if (filtersConfig.text && message.text && !message.text.startsWith('/')) return { violation: true, reason: 'Text messages are currently restricted' };

  const maxMentions = Number(filtersConfig.maxMentions || 0);
  if (maxMentions > 0) {
    const entities = [...(message.entities || []), ...(message.caption_entities || [])];
    const mentionCount = entities.filter((e) => e.type === 'mention' || e.type === 'text_mention').length;
    if (mentionCount > maxMentions) return { violation: true, reason: `Excessive mentions (${mentionCount} > ${maxMentions})` };
  }
  return { violation: false };
}

async function evaluateSuspiciousUser({ telegram, storage, env, chatId, groupTitle, user, settings, nowSeconds }) {
  if (!settings.suspiciousUser?.enabled) return;
  const windowSec = Math.max(60, Number(settings.suspiciousUser.violationWindowSeconds || 3600));
  const threshold = Math.max(2, Number(settings.suspiciousUser.violationThreshold || 5));
  const count = await storage.countRecentSuspiciousEvents(chatId, user.id, windowSec, nowSeconds);
  if (count < threshold) return;

  const autoAdmin = { id: 'system', first_name: 'Suspicious Activity Protection' };
  const reason = `Repeated rule violations detected (${count} events within configured window)`;
  const duration = settings.suspiciousUser.actionDuration || '1h';

  if (settings.suspiciousUser.action === 'temp_ban') {
    await executeTempBan({ telegram, storage, env, chatId, groupTitle, target: user, admin: autoAdmin, argsText: `${duration} ${reason}`, nowSeconds });
  } else if (settings.suspiciousUser.action === 'mute') {
    await executeMute({ telegram, storage, env, chatId, groupTitle, target: user, admin: autoAdmin, argsText: `${duration} ${reason}`, skipAlreadyMutedCheck: true, nowSeconds });
  }
}

async function processAutoModeration({ telegram, storage, env, message, settings, nowSeconds }) {
  const chatId = message.chat.id;
  const user = message.from;
  if (!user || user.is_bot) return { handled: false };
  const text = extractMessageText(message);
  const autoAdmin = { id: 'system', first_name: 'Auto-Moderation' };

  // Anti-Flood
  if (settings.antiFlood?.enabled) {
    const windowSec = Math.max(3, Number(settings.antiFlood.windowSeconds || 10));
    const maxMsgs = Math.max(2, Number(settings.antiFlood.maxMessages || 6));
    const floodKey = `flood:${chatId}:${user.id}`;
    const recent = ((await storage.kvGetJson(floodKey)) || []).filter((ts) => ts >= nowSeconds - windowSec);
    recent.push(nowSeconds);
    await storage.kvPutJson(floodKey, recent, Math.max(60, windowSec * 2));
    if (recent.length > maxMsgs) {
      if (settings.antiFlood.deleteExcess) await telegram.deleteMessage(chatId, message.message_id);
      await storage.recordSuspiciousEvent(chatId, user.id, 'flood', `${recent.length} msgs in ${windowSec}s`, nowSeconds);
      await executeMute({
        telegram, storage, env, chatId, groupTitle: message.chat.title, target: user, admin: autoAdmin,
        argsText: `${settings.antiFlood.muteDuration || '10m'} Anti-Flood: excessive messages`,
        skipAlreadyMutedCheck: true, nowSeconds,
      });
      return { handled: true };
    }
  }

  // Anti-Spam
  if (settings.antiSpam?.enabled && text) {
    const lowerText = text.toLowerCase();
    const matchedAd = (settings.antiSpam.adKeywords || []).find((kw) => kw && lowerText.includes(kw.toLowerCase()));
    const dupWindow = Math.max(10, Number(settings.antiSpam.duplicateWindowSeconds || 60));
    const dupThreshold = Math.max(2, Number(settings.antiSpam.duplicateThreshold || 3));
    const spamKey = `spam:${chatId}:${user.id}`;
    const recent = ((await storage.kvGetJson(spamKey)) || []).filter((i) => i.ts >= nowSeconds - dupWindow);
    recent.push({ text: lowerText.slice(0, 120), ts: nowSeconds });
    await storage.kvPutJson(spamKey, recent.slice(-10), Math.max(60, dupWindow * 2));
    const dupCount = recent.filter((i) => i.text === lowerText.slice(0, 120)).length;

    if (matchedAd || dupCount >= dupThreshold) {
      const reason = matchedAd ? 'Anti-Spam: prohibited advertisement pattern' : `Anti-Spam: repeated messages (${dupCount}x)`;
      if (settings.antiSpam.deleteMessage) await telegram.deleteMessage(chatId, message.message_id);
      await storage.recordSuspiciousEvent(chatId, user.id, 'spam', reason, nowSeconds);
      if (dupCount >= dupThreshold + 1 && settings.antiSpam.autoMuteAfterRepeats) {
        await executeMute({ telegram, storage, env, chatId, groupTitle: message.chat.title, target: user, admin: autoAdmin, argsText: `${settings.antiSpam.autoMuteDuration || '30m'} ${reason}`, skipAlreadyMutedCheck: true, nowSeconds });
      } else if (settings.antiSpam.warnUser) {
        await executeWarn({ telegram, storage, env, chatId, groupTitle: message.chat.title, target: user, admin: autoAdmin, argsText: reason, settings, nowSeconds });
      }
      await evaluateSuspiciousUser({ telegram, storage, env, chatId, groupTitle: message.chat.title, user, settings, nowSeconds });
      return { handled: true };
    }
  }

  // Bad Words (Bengali + English + Custom)
  if (checkBadWords(text, settings.badWords).matched) {
    if (settings.badWords.deleteMessage) await telegram.deleteMessage(chatId, message.message_id);
    await storage.recordSuspiciousEvent(chatId, user.id, 'bad_word', 'Prohibited language', nowSeconds);
    if (settings.badWords.warnUser) {
      await executeWarn({ telegram, storage, env, chatId, groupTitle: message.chat.title, target: user, admin: autoAdmin, argsText: 'Prohibited language (Bad Word Filter)', settings, nowSeconds });
    }
    await evaluateSuspiciousUser({ telegram, storage, env, chatId, groupTitle: message.chat.title, user, settings, nowSeconds });
    return { handled: true };
  }

  // Link Protection
  const linkRes = checkLinks(message, settings.links);
  if (linkRes.violation) {
    if (settings.links.deleteMessage) await telegram.deleteMessage(chatId, message.message_id);
    await storage.recordSuspiciousEvent(chatId, user.id, 'unauthorized_link', linkRes.reason, nowSeconds);
    if (settings.links.warnUser) {
      await executeWarn({ telegram, storage, env, chatId, groupTitle: message.chat.title, target: user, admin: autoAdmin, argsText: linkRes.reason, settings, nowSeconds });
    }
    await evaluateSuspiciousUser({ telegram, storage, env, chatId, groupTitle: message.chat.title, user, settings, nowSeconds });
    return { handled: true };
  }

  // Message Filters
  const filterRes = checkMessageFilters(message, settings.filters);
  if (filterRes.violation) {
    if (settings.filters.deleteViolating) await telegram.deleteMessage(chatId, message.message_id);
    await storage.recordSuspiciousEvent(chatId, user.id, 'message_filter', filterRes.reason, nowSeconds);
    await evaluateSuspiciousUser({ telegram, storage, env, chatId, groupTitle: message.chat.title, user, settings, nowSeconds });
    return { handled: true };
  }

  return { handled: false };
}

// ============================================================================
// 8. MEMBER MANAGEMENT (ANTI-RAID, WELCOME/GOODBYE, CAPTCHA)
// ============================================================================

function renderTemplate(template, { user, groupTitle }) {
  return String(template || '')
    .replace(/\{mention\}/g, formatUserMention(user))
    .replace(/\{name\}/g, escapeHtml(formatUserDisplay(user)))
    .replace(/\{group\}/g, escapeHtml(groupTitle || 'this group'));
}

function generateMathCaptcha() {
  const a = Math.floor(Math.random() * 8) + 2;
  const b = Math.floor(Math.random() * 8) + 1;
  const answer = a + b;
  const options = new Set([answer]);
  while (options.size < 4) {
    const candidate = answer + (Math.floor(Math.random() * 7) - 3 || 4);
    if (candidate > 0) options.add(candidate);
  }
  return { question: `${a} + ${b}`, answer: String(answer), choices: [...options].sort(() => Math.random() - 0.5).map(String) };
}

async function handleNewMembers({ telegram, storage, env, chat, newMembers, settings, nowSeconds }) {
  const chatId = chat.id;
  let raidTriggered = settings.antiRaid?.raidActiveUntil > nowSeconds;

  if (settings.antiRaid?.enabled) {
    const windowSec = Math.max(5, Number(settings.antiRaid.windowSeconds || 30));
    const threshold = Math.max(2, Number(settings.antiRaid.joinThreshold || 8));
    const raidKey = `raid_joins:${chatId}`;
    const recent = ((await storage.kvGetJson(raidKey)) || []).filter((ts) => ts >= nowSeconds - windowSec);
    for (let i = 0; i < newMembers.length; i++) recent.push(nowSeconds);
    await storage.kvPutJson(raidKey, recent, Math.max(60, windowSec * 2));

    if (recent.length >= threshold && !raidTriggered) {
      raidTriggered = true;
      settings.antiRaid.raidActiveUntil = nowSeconds + Number(settings.antiRaid.raidDurationSeconds || 600);
      await storage.saveGroupSettings(chatId, settings, 'system', nowSeconds);
      await telegram.sendMessage(chatId, '🛡️ <b>ANTI-RAID PROTECTION ACTIVATED</b>\n\nUnusual join spike detected. New-member verification restrictions are now enforced.');
    }
  }

  for (const user of newMembers) {
    if (user.is_bot) continue;
    if (raidTriggered && settings.antiRaid?.lockJoins) {
      await telegram.banChatMember(chatId, user.id);
      await telegram.unbanChatMember(chatId, user.id, false);
      await storage.addModerationLog({
        groupId: chatId, targetUserId: user.id, targetUsername: user.username || null,
        adminId: 'system', actionType: 'anti_raid_kick', reason: 'Join blocked while Anti-Raid lock is active',
        createdAt: nowSeconds, status: 'completed',
      });
      continue;
    }

    const requireCaptcha = Boolean(settings.captcha?.enabled) || (raidTriggered && Boolean(settings.antiRaid?.requireCaptchaOnRaid));
    if (requireCaptcha) {
      const timeoutSeconds = Math.max(30, Number(settings.captcha?.timeoutSeconds || env?.DEFAULT_CAPTCHA_TIMEOUT_SECONDS || 180));
      const expiresAt = nowSeconds + timeoutSeconds;
      await telegram.restrictChatMember(chatId, user.id, MUTED_PERMISSIONS, { untilDate: expiresAt });

      const challenge = generateMathCaptcha();
      const buttons = challenge.choices.map((c) => ({ text: c, callback_data: `captcha:${user.id}:${c}` }));
      const msgRes = await telegram.sendMessage(
        chatId,
        `🛡️ <b>MEMBER VERIFICATION</b>\n\nWelcome ${formatUserMention(user)}!\nSolve this within <b>${timeoutSeconds} seconds</b> to unlock messaging:\n\n<b>What is ${challenge.question}?</b>`,
        { reply_markup: { inline_keyboard: [buttons] } }
      );
      await storage.createPendingVerification({
        groupId: chatId, userId: user.id, username: user.username || null,
        messageId: msgRes.ok ? msgRes.result?.message_id : null,
        expectedAnswer: challenge.answer, expiresAt, nowSeconds,
      });
    } else if (settings.welcome?.enabled) {
      await telegram.sendMessage(chatId, renderTemplate(settings.welcome.message, { user, groupTitle: chat.title }));
    }
  }
}

async function handleMemberLeft({ telegram, chat, leftMember, settings }) {
  if (!leftMember || leftMember.is_bot || !settings.welcome?.goodbyeEnabled) return;
  await telegram.sendMessage(chat.id, renderTemplate(settings.welcome.goodbyeMessage, { user: leftMember, groupTitle: chat.title }));
}

async function handleCaptchaCallback({ telegram, storage, callbackQuery, nowSeconds }) {
  const match = /^captcha:(\d+):(\d+)$/.exec(callbackQuery.data || '');
  if (!match) return telegram.answerCallbackQuery(callbackQuery.id, 'Invalid verification payload.', true);

  const [, targetUserId, submittedAnswer] = match;
  if (String(callbackQuery.from?.id || '') !== targetUserId) {
    return telegram.answerCallbackQuery(callbackQuery.id, '⛔ This verification challenge is for another member.', true);
  }
  const chat = callbackQuery.message?.chat;
  if (!chat?.id) return telegram.answerCallbackQuery(callbackQuery.id, 'Chat context unavailable.', true);

  const pending = await storage.getPendingVerification(chat.id, targetUserId);
  if (!pending) return telegram.answerCallbackQuery(callbackQuery.id, 'This verification has already been completed or expired.', true);
  if (pending.expires_at <= nowSeconds) {
    await storage.updateVerificationStatus(pending.id, 'expired', nowSeconds);
    return telegram.answerCallbackQuery(callbackQuery.id, '⏰ Verification expired.', true);
  }
  if (submittedAnswer !== String(pending.expected_answer)) {
    return telegram.answerCallbackQuery(callbackQuery.id, '❌ Incorrect answer. Please try again.', true);
  }

  await telegram.restoreMemberPermissions(chat.id, Number(targetUserId));
  await storage.updateVerificationStatus(pending.id, 'verified', nowSeconds);
  await storage.addModerationLog({
    groupId: chat.id, targetUserId, targetUsername: callbackQuery.from?.username || null,
    adminId: 'system', actionType: 'captcha_verified', reason: 'New member passed CAPTCHA verification',
    createdAt: nowSeconds, status: 'completed',
  });
  await telegram.answerCallbackQuery(callbackQuery.id, '✅ Verification successful! You can now chat.', false);

  const settings = await storage.getGroupSettings(chat.id);
  const text = settings.welcome?.enabled
    ? renderTemplate(settings.welcome.message, { user: callbackQuery.from, groupTitle: chat.title })
    : `✅ ${formatUserMention(callbackQuery.from)} has been verified!`;
  if (callbackQuery.message?.message_id) await telegram.editMessageText(chat.id, callbackQuery.message.message_id, text);
}

// ============================================================================
// 9. SCHEDULED EXPIRATION PROCESSOR (CLOUDFLARE CRON TRIGGER)
// ============================================================================

export async function processScheduledExpirations({ telegram, storage, nowSeconds = Math.floor(Date.now() / 1000) }) {
  const summary = { expiredWarnings: 0, expiredActions: 0, skippedSuperseded: 0, expiredVerifications: 0, errors: [] };

  try {
    summary.expiredWarnings = await storage.expireAllDueWarnings(nowSeconds);
  } catch (err) {
    summary.errors.push(`warnings: ${err?.message || String(err)}`);
  }

  try {
    const dueActions = await storage.getExpiredActiveActions(nowSeconds, 100);
    for (const action of dueActions) {
      try {
        const superseded = await storage.hasNewerActiveAction(action.group_id, action.user_id, action.action_type, action.id);
        if (superseded) {
          await storage.markActionExpired(action.id, nowSeconds);
          summary.skippedSuperseded += 1;
          continue;
        }
        if (action.action_type === 'temp_mute' || action.action_type === 'restrict') {
          await telegram.restoreMemberPermissions(Number(action.group_id), Number(action.user_id));
        } else if (action.action_type === 'temp_ban') {
          await telegram.unbanChatMember(Number(action.group_id), Number(action.user_id), true);
        }
        if (await storage.markActionExpired(action.id, nowSeconds)) {
          summary.expiredActions += 1;
          await storage.addModerationLog({
            groupId: action.group_id, targetUserId: action.user_id, targetUsername: action.username,
            adminId: 'system', actionType: `${action.action_type}_expired`,
            reason: `Temporary ${action.action_type} expired automatically`,
            durationSeconds: action.duration_seconds, createdAt: nowSeconds, expiresAt: action.expires_at, status: 'expired',
          });
        }
      } catch (e) {
        summary.errors.push(`action#${action.id}: ${e?.message || String(e)}`);
      }
    }
  } catch (err) {
    summary.errors.push(`actions: ${err?.message || String(err)}`);
  }

  try {
    const dueVerifications = await storage.getExpiredVerifications(nowSeconds, 100);
    for (const v of dueVerifications) {
      try {
        const settings = await storage.getGroupSettings(v.group_id);
        const actionOnExpire = settings.captcha?.actionOnExpire || 'kick';
        if (actionOnExpire === 'kick') {
          await telegram.banChatMember(Number(v.group_id), Number(v.user_id));
          await telegram.unbanChatMember(Number(v.group_id), Number(v.user_id), false);
          await storage.updateVerificationStatus(v.id, 'kicked', nowSeconds);
        } else {
          await storage.updateVerificationStatus(v.id, 'expired', nowSeconds);
        }
        if (v.message_id) await telegram.deleteMessage(Number(v.group_id), v.message_id).catch(() => {});
        await storage.addModerationLog({
          groupId: v.group_id, targetUserId: v.user_id, targetUsername: v.username,
          adminId: 'system', actionType: 'captcha_expired',
          reason: `Unverified member ${actionOnExpire === 'kick' ? 'removed' : 'kept restricted'} after CAPTCHA timeout`,
          createdAt: nowSeconds, expiresAt: v.expires_at, status: actionOnExpire === 'kick' ? 'kicked' : 'expired',
        });
        summary.expiredVerifications += 1;
      } catch (e) {
        summary.errors.push(`captcha#${v.id}: ${e?.message || String(e)}`);
      }
    }
  } catch (err) {
    summary.errors.push(`verifications: ${err?.message || String(err)}`);
  }

  return summary;
}

// ============================================================================
// 10. WEBHOOK ROUTING, COMMANDS & CLOUDFLARE WORKER ENTRY POINT
// ============================================================================

export function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const enc = new TextEncoder();
  const bufA = enc.encode(a);
  const bufB = enc.encode(b);
  if (bufA.length !== bufB.length) return false;
  let diff = 0;
  for (let i = 0; i < bufA.length; i++) diff |= bufA[i] ^ bufB[i];
  return diff === 0;
}

export function parseCommand(text, botUsername = null) {
  if (typeof text !== 'string' || !text.startsWith('/')) return null;
  const match = /^\/([a-zA-Z0-9_]+)(?:@([a-zA-Z0-9_]+))?(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return null;
  const command = match[1].toLowerCase();
  const targetBot = match[2] ? match[2].toLowerCase() : null;
  if (targetBot && botUsername && targetBot !== botUsername.toLowerCase()) return null;
  return { command, targetBot, argsText: (match[3] || '').trim() };
}

function isGroupChat(chat) {
  return chat && (chat.type === 'group' || chat.type === 'supergroup');
}

function buildHelpMessage() {
  return [
    '🛡️ <b>TELEGRAM GROUP GUARD BOT — COMMANDS</b>',
    '',
    '<b>Reply-Based Moderation (Admins):</b>',
    '• <code>/warn [duration] [reason]</code> — Warn user (e.g. <code>/warn 1d Spamming</code>)',
    '• <code>/unwarn</code> | <code>/resetwarn</code> | <code>/warnings</code> (<code>/warns</code>)',
    '• <code>/mute [duration] [reason]</code> | <code>/unmute</code>',
    '• <code>/ban [reason]</code> | <code>/tban &lt;duration&gt; [reason]</code> | <code>/unban</code>',
    '• <code>/kick [reason]</code> | <code>/restrict [duration]</code> | <code>/unrestrict</code>',
    '• <code>/del</code> | <code>/purge</code> | <code>/modlogs</code>',
    '',
    '<b>Group Configuration (Admins):</b>',
    '• <code>/settings</code> | <code>/toggle &lt;feature&gt; &lt;on|off&gt;</code>',
    '• <code>/setwarnlimit &lt;1-10&gt;</code> | <code>/setwarnaction &lt;action&gt; [duration]</code>',
    '• <code>/addbadword &lt;word&gt;</code> | <code>/delbadword &lt;word&gt;</code> | <code>/addexception &lt;word&gt;</code>',
    '• <code>/allowlink &lt;domain&gt;</code> | <code>/blocklink &lt;domain&gt;</code>',
    '• <code>/setwelcome &lt;text&gt;</code> | <code>/setgoodbye &lt;text&gt;</code> | <code>/antiraid &lt;on|off|lock|unlock&gt;</code>',
    '',
    '<b>Duration Format:</b> <code>m</code> = Minutes, <code>h</code> = Hours, <code>d</code> = Days (e.g. <code>1m</code>, <code>4h</code>, <code>9d</code>)',
  ].join('\n');
}

function formatSettingsSummary(settings) {
  const onOff = (v) => (v ? '✅ ON' : '❌ OFF');
  return [
    '⚙️ <b>GROUP PROTECTION SETTINGS</b>',
    `• Anti-Spam: ${onOff(settings.antiSpam.enabled)} | Anti-Flood: ${onOff(settings.antiFlood.enabled)}`,
    `• Anti-Raid: ${onOff(settings.antiRaid.enabled)} (Lock: ${onOff(settings.antiRaid.lockJoins)})`,
    `• Suspicious User Protection: ${onOff(settings.suspiciousUser.enabled)}`,
    `• Bad Words (BN+EN): ${onOff(settings.badWords.enabled)} (Custom: ${settings.badWords.customWords.length})`,
    `• Link Protection: ${onOff(settings.links.enabled)} (Block All: ${onOff(settings.links.blockAllLinks)})`,
    `• Warnings: ${settings.warnings.maxWarnings} → ${settings.warnings.escalationAction} (${settings.warnings.escalationDuration || 'Permanent'})`,
    `• CAPTCHA: ${onOff(settings.captcha.enabled)} (${settings.captcha.timeoutSeconds}s) | Welcome: ${onOff(settings.welcome.enabled)}`,
  ].join('\n');
}

export async function handleTelegramUpdate(update, { telegram, storage, env, nowSeconds = Math.floor(Date.now() / 1000) }) {
  if (!update || typeof update !== 'object') return;

  if (update.callback_query) {
    const data = update.callback_query.data || '';
    if (data.startsWith('verify_sub:')) return handleVerifySubscriptionCallback({ telegram, storage, env, callbackQuery: update.callback_query });
    if (data.startsWith('captcha:')) return handleCaptchaCallback({ telegram, storage, callbackQuery: update.callback_query, nowSeconds });
    return telegram.answerCallbackQuery(update.callback_query.id, 'Unknown action.', true);
  }

  if (update.chat_member && isGroupChat(update.chat_member.chat)) {
    const chat = update.chat_member.chat;
    const oldStatus = update.chat_member.old_chat_member?.status;
    const newMember = update.chat_member.new_chat_member;
    if (newMember && (oldStatus === 'left' || oldStatus === 'kicked') && newMember.status === 'member') {
      const settings = await storage.getGroupSettings(chat.id);
      return handleNewMembers({ telegram, storage, env, chat, newMembers: [newMember.user], settings, nowSeconds });
    }
    if (newMember && (oldStatus === 'member' || oldStatus === 'restricted') && newMember.status === 'left') {
      const settings = await storage.getGroupSettings(chat.id);
      return handleMemberLeft({ telegram, chat, leftMember: newMember.user, settings });
    }
  }

  if (update.edited_message && isGroupChat(update.edited_message.chat)) {
    const msg = update.edited_message;
    if (msg.from && !msg.from.is_bot) {
      const adminCheck = await telegram.checkAdminPermission(msg.chat.id, msg.from.id);
      if (!adminCheck.isAdmin) {
        const settings = await storage.getGroupSettings(msg.chat.id);
        await processAutoModeration({ telegram, storage, env, message: msg, settings, nowSeconds });
      }
    }
    return;
  }

  const message = update.message;
  if (!message || !message.chat) return;

  if (isGroupChat(message.chat)) {
    if (Array.isArray(message.new_chat_members) && message.new_chat_members.length > 0) {
      const settings = await storage.getGroupSettings(message.chat.id);
      return handleNewMembers({ telegram, storage, env, chat: message.chat, newMembers: message.new_chat_members, settings, nowSeconds });
    }
    if (message.left_chat_member) {
      const settings = await storage.getGroupSettings(message.chat.id);
      return handleMemberLeft({ telegram, chat: message.chat, leftMember: message.left_chat_member, settings });
    }
  }

  const text = (message.text || '').trim();
  const meRes = await telegram.getMe();
  const parsedCmd = parseCommand(text, meRes.ok ? meRes.result?.username : null);
  if (parsedCmd) return handleCommand({ telegram, storage, env, message, parsedCmd, nowSeconds });

  if (isGroupChat(message.chat) && message.from && !message.from.is_bot) {
    const adminCheck = await telegram.checkAdminPermission(message.chat.id, message.from.id);
    if (!adminCheck.isAdmin) {
      const settings = await storage.getGroupSettings(message.chat.id);
      await processAutoModeration({ telegram, storage, env, message, settings, nowSeconds });
    }
  }
}

async function handleCommand({ telegram, storage, env, message, parsedCmd, nowSeconds }) {
  const { command, argsText } = parsedCmd;
  const chatId = message.chat.id;
  const sender = message.from;
  if (!sender?.id) return;

  // Mandatory @globalizationbd verification for /start and all protected commands
  const verified = await requireChannelSubscription({ telegram, storage, env, chatId, userId: sender.id, replyToMessageId: message.message_id });
  if (!verified) return;

  if (command === 'start') {
    await telegram.sendMessage(chatId, '🛡️ <b>Welcome to Telegram Group Guard Bot!</b>\n\nAdd me to your group as an Administrator (with Delete Messages &amp; Ban/Restrict Users permissions) to activate protection.\n\nSend /help to view all commands.');
    return;
  }
  if (command === 'help') {
    await telegram.sendMessage(chatId, buildHelpMessage());
    return;
  }
  if (!isGroupChat(message.chat)) {
    await telegram.sendMessage(chatId, 'ℹ️ This command can only be used inside a Telegram group or supergroup.');
    return;
  }

  const settings = await storage.getGroupSettings(chatId);
  const restrictCommands = new Set(['warn', 'unwarn', 'resetwarn', 'warnings', 'warns', 'mute', 'unmute', 'ban', 'tban', 'unban', 'kick', 'restrict', 'unrestrict', 'modlogs']);
  const deleteCommands = new Set(['del', 'purge']);
  const configCommands = new Set(['settings', 'toggle', 'setwarnlimit', 'setwarnaction', 'addbadword', 'delbadword', 'addexception', 'allowlink', 'blocklink', 'setwelcome', 'setgoodbye', 'antiraid']);

  if (!restrictCommands.has(command) && !deleteCommands.has(command) && !configCommands.has(command)) return;

  const requiredAdminPerm = deleteCommands.has(command) ? 'can_delete_messages' : restrictCommands.has(command) ? 'can_restrict_members' : 'can_change_info';
  const adminCheck = await telegram.checkAdminPermission(chatId, sender.id, requiredAdminPerm);
  if (!adminCheck.ok) {
    await telegram.sendMessage(chatId, `⛔ ${escapeHtml(adminCheck.error)}`, { reply_to_message_id: message.message_id });
    return;
  }

  if (deleteCommands.has(command)) {
    const botCheck = await telegram.checkBotPermissions(chatId, ['can_delete_messages']);
    if (!botCheck.ok) return telegram.sendMessage(chatId, `⚠️ ${escapeHtml(botCheck.error)}`);
  } else if (restrictCommands.has(command) && command !== 'warnings' && command !== 'warns' && command !== 'modlogs') {
    const botCheck = await telegram.checkBotPermissions(chatId, ['can_restrict_members']);
    if (!botCheck.ok) return telegram.sendMessage(chatId, `⚠️ ${escapeHtml(botCheck.error)}`);
  }

  if (command === 'modlogs') {
    return telegram.sendMessage(chatId, formatModerationLogs(await storage.getModerationLogs(chatId, 15)));
  }

  if (command === 'del') {
    if (!message.reply_to_message?.message_id) return telegram.sendMessage(chatId, MISSING_REPLY_MESSAGE);
    const res = await telegram.deleteMessage(chatId, message.reply_to_message.message_id);
    if (!res.ok) return telegram.sendMessage(chatId, `⚠️ Could not delete message: ${escapeHtml(res.description)}`);
    await telegram.deleteMessage(chatId, message.message_id).catch(() => {});
    return;
  }

  if (command === 'purge') {
    const res = await executePurge({ telegram, storage, message, admin: sender, nowSeconds });
    if (!res.ok) await telegram.sendMessage(chatId, `⚠️ ${escapeHtml(res.error)}`);
    return;
  }

  if (configCommands.has(command)) {
    return handleConfigCommand({ telegram, storage, env, chatId, sender, command, argsText, settings, nowSeconds });
  }

  const explicitId = (!message.reply_to_message && /^\d+$/.test(argsText.split(/\s+/)[0] || '')) ? argsText.split(/\s+/)[0] : null;
  const cleanedArgs = explicitId ? argsText.slice(explicitId.length).trim() : argsText;
  const targetRes = await resolveModerationTarget({
    telegram, message, explicitUserId: explicitId, allowAdminTarget: command === 'warnings' || command === 'warns',
  });
  if (!targetRes.ok) return telegram.sendMessage(chatId, targetRes.error);

  const { target, memberStatus, memberInfo } = targetRes;
  let actionRes = { ok: true };

  switch (command) {
    case 'warn': actionRes = await executeWarn({ telegram, storage, env, chatId, groupTitle: message.chat.title, target, admin: sender, argsText: cleanedArgs, settings, nowSeconds }); break;
    case 'unwarn': actionRes = await executeUnwarn({ telegram, storage, chatId, target, admin: sender, settings, nowSeconds }); break;
    case 'resetwarn': actionRes = await executeResetWarn({ telegram, storage, chatId, target, admin: sender, nowSeconds }); break;
    case 'warnings':
    case 'warns': actionRes = await executeViewWarnings({ telegram, storage, chatId, target, settings, nowSeconds }); break;
    case 'mute': actionRes = await executeMute({ telegram, storage, env, chatId, groupTitle: message.chat.title, target, admin: sender, argsText: cleanedArgs, memberInfo, nowSeconds }); break;
    case 'unmute': actionRes = await executeUnmute({ telegram, storage, chatId, target, admin: sender, memberInfo, nowSeconds }); break;
    case 'ban': actionRes = await executeBan({ telegram, storage, chatId, groupTitle: message.chat.title, target, admin: sender, reason: cleanedArgs || 'No reason provided', memberStatus, nowSeconds }); break;
    case 'tban': actionRes = await executeTempBan({ telegram, storage, env, chatId, groupTitle: message.chat.title, target, admin: sender, argsText: cleanedArgs, memberStatus, nowSeconds }); break;
    case 'unban': actionRes = await executeUnban({ telegram, storage, chatId, target, admin: sender, memberStatus, nowSeconds }); break;
    case 'kick': actionRes = await executeKick({ telegram, storage, chatId, groupTitle: message.chat.title, target, admin: sender, reason: cleanedArgs || 'No reason provided', nowSeconds }); break;
    case 'restrict': actionRes = await executeRestrict({ telegram, storage, env, chatId, target, admin: sender, argsText: cleanedArgs, nowSeconds }); break;
    case 'unrestrict': actionRes = await executeUnrestrict({ telegram, storage, chatId, target, admin: sender, nowSeconds }); break;
  }

  if (actionRes && !actionRes.ok && actionRes.error) {
    await telegram.sendMessage(chatId, `⚠️ ${escapeHtml(actionRes.error)}`);
  }
}

async function handleConfigCommand({ telegram, storage, env, chatId, sender, command, argsText, settings, nowSeconds }) {
  if (command === 'settings') return telegram.sendMessage(chatId, formatSettingsSummary(settings));

  if (command === 'toggle') {
    const [fRaw, sRaw] = argsText.split(/\s+/);
    const feature = (fRaw || '').toLowerCase();
    const state = (sRaw || '').toLowerCase();
    if (!feature || (state !== 'on' && state !== 'off')) {
      return telegram.sendMessage(chatId, 'Usage: <code>/toggle &lt;feature&gt; &lt;on|off&gt;</code>');
    }
    const enabled = state === 'on';
    const map = {
      antispam: () => { settings.antiSpam.enabled = enabled; },
      antiflood: () => { settings.antiFlood.enabled = enabled; },
      antiraid: () => { settings.antiRaid.enabled = enabled; },
      suspicious: () => { settings.suspiciousUser.enabled = enabled; },
      badwords: () => { settings.badWords.enabled = enabled; },
      links: () => { settings.links.enabled = enabled; },
      blockalllinks: () => { settings.links.blockAllLinks = enabled; },
      captcha: () => { settings.captcha.enabled = enabled; },
      welcome: () => { settings.welcome.enabled = enabled; },
      goodbye: () => { settings.welcome.goodbyeEnabled = enabled; },
      forwarded: () => { settings.filters.forwarded = enabled; },
      images: () => { settings.filters.images = enabled; },
      videos: () => { settings.filters.videos = enabled; },
      documents: () => { settings.filters.documents = enabled; },
      stickers: () => { settings.filters.stickers = enabled; },
      gifs: () => { settings.filters.gifs = enabled; },
      contacts: () => { settings.filters.contacts = enabled; },
      text: () => { settings.filters.text = enabled; },
    };
    if (!map[feature]) return telegram.sendMessage(chatId, `⚠️ Unknown feature: <code>${escapeHtml(feature)}</code>`);
    map[feature]();
    await storage.saveGroupSettings(chatId, settings, sender.id, nowSeconds);
    return telegram.sendMessage(chatId, `✅ Updated <b>${escapeHtml(feature)}</b> to <b>${enabled ? 'ON' : 'OFF'}</b>.`);
  }

  if (command === 'setwarnlimit') {
    const n = Number.parseInt(argsText, 10);
    if (!Number.isInteger(n) || n < 1 || n > 10) return telegram.sendMessage(chatId, 'Usage: <code>/setwarnlimit &lt;1-10&gt;</code>');
    settings.warnings.maxWarnings = n;
    await storage.saveGroupSettings(chatId, settings, sender.id, nowSeconds);
    return telegram.sendMessage(chatId, `✅ Maximum warning threshold set to <b>${n}</b>.`);
  }

  if (command === 'setwarnaction') {
    const [aRaw, durRaw] = argsText.split(/\s+/);
    const action = (aRaw || '').toLowerCase();
    if (!new Set(['temp_mute', 'mute', 'temp_ban', 'ban', 'kick']).has(action)) {
      return telegram.sendMessage(chatId, 'Usage: <code>/setwarnaction &lt;temp_mute|mute|temp_ban|ban|kick&gt; [duration]</code>');
    }
    if ((action === 'temp_mute' || action === 'temp_ban') && durRaw) {
      const parsed = parseDuration(durRaw, { maxDays: Number(env?.MAX_DURATION_DAYS || 365), nowSeconds });
      if (!parsed.ok) return telegram.sendMessage(chatId, `⚠️ ${escapeHtml(parsed.error)}`);
      settings.warnings.escalationDuration = durRaw;
    }
    settings.warnings.escalationAction = action;
    await storage.saveGroupSettings(chatId, settings, sender.id, nowSeconds);
    return telegram.sendMessage(chatId, `✅ Warning escalation action updated to <b>${escapeHtml(action)}</b>.`);
  }

  if (command === 'addbadword' || command === 'delbadword' || command === 'addexception') {
    const word = argsText.trim().toLowerCase();
    if (!word) return telegram.sendMessage(chatId, `Usage: <code>/${command} &lt;word&gt;</code>`);
    if (command === 'addbadword' && !settings.badWords.customWords.includes(word)) settings.badWords.customWords.push(word);
    else if (command === 'delbadword') settings.badWords.customWords = settings.badWords.customWords.filter((w) => w !== word);
    else if (command === 'addexception' && !settings.badWords.exceptions.includes(word)) settings.badWords.exceptions.push(word);
    await storage.saveGroupSettings(chatId, settings, sender.id, nowSeconds);
    return telegram.sendMessage(chatId, `✅ Bad-word configuration updated for <code>${escapeHtml(word)}</code>.`);
  }

  if (command === 'allowlink' || command === 'blocklink') {
    const domain = argsText.trim().toLowerCase();
    if (!domain) return telegram.sendMessage(chatId, `Usage: <code>/${command} &lt;domain&gt;</code>`);
    if (command === 'allowlink') {
      if (!settings.links.whitelist.includes(domain)) settings.links.whitelist.push(domain);
      settings.links.blacklist = settings.links.blacklist.filter((d) => d !== domain);
    } else {
      if (!settings.links.blacklist.includes(domain)) settings.links.blacklist.push(domain);
      settings.links.whitelist = settings.links.whitelist.filter((d) => d !== domain);
    }
    await storage.saveGroupSettings(chatId, settings, sender.id, nowSeconds);
    return telegram.sendMessage(chatId, `✅ Link rules updated for <code>${escapeHtml(domain)}</code>.`);
  }

  if (command === 'setwelcome' || command === 'setgoodbye') {
    if (!argsText) return telegram.sendMessage(chatId, `Usage: <code>/${command} &lt;text&gt;</code> (supports {mention}, {name}, {group})`);
    if (command === 'setwelcome') settings.welcome.message = argsText;
    else settings.welcome.goodbyeMessage = argsText;
    await storage.saveGroupSettings(chatId, settings, sender.id, nowSeconds);
    return telegram.sendMessage(chatId, `✅ ${command === 'setwelcome' ? 'Welcome' : 'Goodbye'} message updated.`);
  }

  if (command === 'antiraid') {
    const mode = argsText.toLowerCase();
    if (mode === 'on') settings.antiRaid.enabled = true;
    else if (mode === 'off') { settings.antiRaid.enabled = false; settings.antiRaid.raidActiveUntil = 0; }
    else if (mode === 'lock') { settings.antiRaid.lockJoins = true; settings.antiRaid.raidActiveUntil = nowSeconds + 3600; }
    else if (mode === 'unlock') { settings.antiRaid.lockJoins = false; settings.antiRaid.raidActiveUntil = 0; }
    else return telegram.sendMessage(chatId, 'Usage: <code>/antiraid &lt;on|off|lock|unlock&gt;</code>');
    await storage.saveGroupSettings(chatId, settings, sender.id, nowSeconds);
    return telegram.sendMessage(chatId, `🛡️ Anti-Raid updated: <b>${escapeHtml(mode.toUpperCase())}</b>.`);
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
      return new Response(JSON.stringify({ ok: true, service: 'telegram-group-guard-bot' }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    }
    if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405 });

    if (env.WEBHOOK_SECRET) {
      const incoming = request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '';
      if (!timingSafeEqual(incoming, env.WEBHOOK_SECRET)) return new Response('Unauthorized', { status: 401 });
    }

    const token = getBotToken(env);
    if (!token) return new Response('Bot token secret is not configured', { status: 500 });

    let update;
    try { update = await request.json(); } catch { return new Response('Bad Request: invalid JSON', { status: 400 }); }

    const telegram = new TelegramClient(token);
    const storage = new BotStorage(env);
    const work = handleTelegramUpdate(update, { telegram, storage, env }).catch((err) => {
      console.error('Webhook processing error:', err?.message || err);
    });
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(work);
    else await work;

    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  },

  async scheduled(event, env, ctx) {
    const token = getBotToken(env);
    if (!token) return;
    const telegram = new TelegramClient(token);
    const storage = new BotStorage(env);
    const work = processScheduledExpirations({ telegram, storage }).then((summary) => {
      if (summary.errors.length > 0) console.error('Scheduled expiration errors:', JSON.stringify(summary));
    });
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(work);
    else await work;
  },
};