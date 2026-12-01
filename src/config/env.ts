import fs from 'node:fs';
import { z } from 'zod';
import { resolveVanjarPaths } from './paths.js';

const booleanFromEnv = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((val) => {
    if (val === 'true' || val === '1') return true;
    if (val === 'false' || val === '0') return false;
    return undefined;
  });

const csvListFromEnv = z
  .string()
  .optional()
  .transform((val) =>
    val
      ? val
          .split(',')
          .map((item) => item.trim().toLowerCase())
          .filter(Boolean)
      : []
  );

// Like csvListFromEnv but keeps case: file paths are case-sensitive.
const pathListFromEnv = z
  .string()
  .optional()
  .transform((val) =>
    val
      ? val
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean)
      : []
  );

const EnvSchema = z.object({
  WEBPILOT_HEADLESS: booleanFromEnv.transform((v) => v ?? true),
  WEBPILOT_USER_DATA_DIR: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  WEBPILOT_ALLOW_LOCALHOST: booleanFromEnv.transform((v) => v ?? false),
  WEBPILOT_ALLOWED_HOSTS: csvListFromEnv,
  WEBPILOT_BLOCKED_HOSTS: csvListFromEnv,
  WEBPILOT_DEFAULT_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(1000)
    .max(60000)
    .default(15000),
  WEBPILOT_MAX_CONTENT_CHARS: z.coerce
    .number()
    .int()
    .min(500)
    .max(100000)
    .default(12000),
  WEBPILOT_LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  VANJAR_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  VANJAR_RETRY_BASE_MS: z.coerce.number().int().min(50).max(5000).default(300),
  VANJAR_HISTORY_LIMIT: z.coerce.number().int().min(10).max(2000).default(200),
  VANJAR_MAX_OBSERVE_ELEMENTS: z.coerce.number().int().min(10).max(200).default(60),
  // Phase 3 Execution Bounds
  VANJAR_MAX_TASK_STEPS: z.coerce.number().int().min(1).max(500).default(30),
  VANJAR_MAX_TASK_DURATION_MS: z.coerce
    .number()
    .int()
    .min(5000)
    .max(3600000)
    .default(3600000),
  // Default per-task duration. Long enough for a human to answer questions
  // or approve actions mid-task; a task can ask for less or more (up to the max).
  VANJAR_DEFAULT_TASK_DURATION_MS: z.coerce
    .number()
    .int()
    .min(5000)
    .max(3600000)
    .default(1800000),
  VANJAR_MAX_ACTIVE_TASKS: z.coerce.number().int().min(1).max(100).default(10),
  VANJAR_MAX_ACTIONS_PER_MINUTE: z.coerce.number().int().min(5).max(600).default(60),
  VANJAR_MAX_SESSIONS: z.coerce.number().int().min(1).max(50).default(5),
  VANJAR_MAX_TASK_MEMORY_ITEMS: z.coerce.number().int().min(5).max(200).default(30),
  // Phase 4 Local Bridge
  VANJAR_BRIDGE_ENABLED: booleanFromEnv.transform((v) => v ?? true),
  VANJAR_BRIDGE_PORT: z.coerce.number().int().min(0).max(65535).default(47821),
  VANJAR_BRIDGE_TOKEN: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  VANJAR_BRIDGE_ALLOWED_ORIGINS: csvListFromEnv,
  // Folders browser_upload may read from (comma-separated). Empty = Downloads, Documents, Desktop.
  VANJAR_UPLOAD_DIRS: pathListFromEnv,
  // Phase 5 Persistence & Product Config
  VANJAR_HOME_DIR: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  VANJAR_DB_PATH: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  VANJAR_PERSIST_ENABLED: booleanFromEnv.transform((v) => v ?? true),
  VANJAR_HISTORY_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  VANJAR_MAX_STORAGE_MB: z.coerce.number().int().min(10).max(10240).default(256),
  VANJAR_BROWSER_EXECUTABLE: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  // Universal MCP Streamable HTTP Transport
  VANJAR_MCP_TRANSPORT: z.enum(['stdio', 'http']).default('stdio'),
  VANJAR_HTTP_HOST: z.string().min(1).default('127.0.0.1'),
  VANJAR_HTTP_PORT: z.coerce.number().int().min(0).max(65535).default(47822),
  VANJAR_HTTP_TOKEN: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
  VANJAR_HTTP_ALLOWED_ORIGINS: csvListFromEnv,
});

export type AppConfig = z.infer<typeof EnvSchema>;

/**
 * Loads configuration from optional ~/.vanjar/config.json and environment
 * variables (env vars take precedence), preserving WEBPILOT_* fallbacks.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const paths = resolveVanjarPaths({ homeDir: env.VANJAR_HOME_DIR });
  let fileConfig: Record<string, string> = {};
  try {
    if (fs.existsSync(paths.configFilePath)) {
      const raw = JSON.parse(fs.readFileSync(paths.configFilePath, 'utf8')) as Record<
        string,
        unknown
      >;
      for (const [k, v] of Object.entries(raw)) {
        if (v !== undefined && v !== null) {
          fileConfig[k] = String(v);
        }
      }
    }
  } catch {
    // Ignore malformed optional config file; env vars remain authoritative
  }

  const merged: NodeJS.ProcessEnv = { ...fileConfig, ...env };
  const normalized: NodeJS.ProcessEnv = {
    ...merged,
    WEBPILOT_HEADLESS: merged.VANJAR_HEADLESS ?? merged.WEBPILOT_HEADLESS,
    WEBPILOT_USER_DATA_DIR: merged.VANJAR_USER_DATA_DIR ?? merged.WEBPILOT_USER_DATA_DIR,
    WEBPILOT_ALLOW_LOCALHOST:
      merged.VANJAR_ALLOW_LOCALHOST ?? merged.WEBPILOT_ALLOW_LOCALHOST,
    WEBPILOT_ALLOWED_HOSTS: merged.VANJAR_ALLOWED_HOSTS ?? merged.WEBPILOT_ALLOWED_HOSTS,
    WEBPILOT_BLOCKED_HOSTS: merged.VANJAR_BLOCKED_HOSTS ?? merged.WEBPILOT_BLOCKED_HOSTS,
    WEBPILOT_DEFAULT_TIMEOUT_MS:
      merged.VANJAR_DEFAULT_TIMEOUT_MS ?? merged.WEBPILOT_DEFAULT_TIMEOUT_MS,
    WEBPILOT_MAX_CONTENT_CHARS:
      merged.VANJAR_MAX_CONTENT_CHARS ?? merged.WEBPILOT_MAX_CONTENT_CHARS,
    WEBPILOT_LOG_LEVEL: merged.VANJAR_LOG_LEVEL ?? merged.WEBPILOT_LOG_LEVEL,
  };

  const parsed = EnvSchema.safeParse(normalized);
  if (!parsed.success) {
    // Report the setting name the user actually used: VANJAR_* unless only
    // the legacy WEBPILOT_* name was set.
    const displayName = (key: string): string => {
      if (!key.startsWith('WEBPILOT_')) return key;
      const vanjarKey = `VANJAR_${key.slice('WEBPILOT_'.length)}`;
      return merged[key] !== undefined && merged[vanjarKey] === undefined ? key : vanjarKey;
    };
    const issues = parsed.error.issues
      .map((i) => `${i.path.map((p) => displayName(String(p))).join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid VANJAR environment configuration: ${issues}`);
  }
  return parsed.data;
}
