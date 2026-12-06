import { config as loadEnv } from 'dotenv';
import { z } from 'zod';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
loadEnv({ path: path.join(ROOT, '.env'), quiet: true });

const isTest = process.env.VITEST === 'true' || process.env.NODE_ENV === 'test';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(4100),
  /** IANA zone used to bucket dashboard days ("today" for the business). Validated; inlined into SQL only after this check. */
  REPORTING_TIMEZONE: z.string().regex(/^[A-Za-z]+(?:[/_+-][A-Za-z0-9]+)*$/).default('America/Los_Angeles'),
  DATABASE_OWNER_URL: z.string().url(),
  DATABASE_APP_URL: z.string().url(),
  AETHERION_KEY_DIR: z.string().min(1),
  STORAGE_DIR: z.string().default(path.join(ROOT, 'var/storage')),
  EXTERNAL_DELIVERY_ENABLED: z.string().default('false').transform((v) => v === 'true'),
  BACKUP_DIR: z.string().default(path.join(ROOT, 'var/backups')),
  BACKUP_INTERVAL_HOURS: z.coerce.number().min(0).default(24),
  BACKUP_RETENTION: z.coerce.number().int().min(1).default(14),
  BACKUP_VERIFY: z.string().default('true').transform((v) => v === 'true'),
  PG_BIN: z.string().default(''),
  SESSION_TTL_MINUTES: z.coerce.number().int().positive().default(480),
  /** Public address used in signing and portal links. Required in production so links never follow a request's Host header. */
  PUBLIC_BASE_URL: z.string().url().regex(/^https?:\/\//).optional(),
  /** Outgoing email (SMTP). Used only when EXTERNAL_DELIVERY_ENABLED=true; the password is read from the environment and never logged. */
  SMTP_HOST: z.string().min(1).optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(465),
  SMTP_SECURE: z.string().default('true').transform((v) => v === 'true'),   // true = implicit TLS (465); false = STARTTLS required (587)
  SMTP_USER: z.string().min(1).optional(),
  SMTP_PASSWORD: z.string().min(1).optional(),
  MAIL_FROM: z.string().min(3).optional(),                                  // e.g. "Student Loans Solutions <agreements@example.com>"
  DELIVERY_INTERVAL_SECONDS: z.coerce.number().int().min(0).default(15),
  /** Only the client signs: an agreement is sent only when the agent who signs for the company has adopted a signature
   *  and authorized it to be applied automatically (My Account). It is shown on the agreement the client opens. */
  AGENT_SIGNATURE_REQUIRED: z.string().default('true').transform((v) => v === 'true'),
}).refine((c) => c.NODE_ENV !== 'production' || !!c.PUBLIC_BASE_URL, { message: 'PUBLIC_BASE_URL is required in production (e.g. https://boss.example.com)', path: ['PUBLIC_BASE_URL'] })
  .refine((c) => !c.EXTERNAL_DELIVERY_ENABLED || (!!c.SMTP_HOST && !!c.MAIL_FROM), { message: 'EXTERNAL_DELIVERY_ENABLED=true requires SMTP_HOST and MAIL_FROM (and SMTP_USER/SMTP_PASSWORD for authenticated servers)', path: ['SMTP_HOST'] });

const raw = {
  ...process.env,
  ...(isTest
    ? {
        NODE_ENV: 'test',
        DATABASE_OWNER_URL: process.env.TEST_DATABASE_OWNER_URL,
        DATABASE_APP_URL: process.env.TEST_DATABASE_APP_URL,
        AETHERION_KEY_DIR: process.env.TEST_KEY_DIR ?? path.join(ROOT, 'var/test-keys'),
        STORAGE_DIR: path.join(ROOT, 'var/test-storage'),
        BACKUP_DIR: path.join(ROOT, 'var/test-backups'),
        BACKUP_INTERVAL_HOURS: '0',
        // Tests never send real email, whatever .env says (the e-signature tests use their own local SMTP server).
        EXTERNAL_DELIVERY_ENABLED: 'false',
        DELIVERY_INTERVAL_SECONDS: '0',
        // the manual countersign path stays covered by the older tests; esign-autosign turns the requirement on
        AGENT_SIGNATURE_REQUIRED: 'false',
      }
    : {}),
};

const parsed = schema.safeParse(raw);
if (!parsed.success) {
  console.error('Invalid Aetherion configuration:', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  process.exit(1);
}
export const config = parsed.data;

/** Base URL for links sent to clients: the configured public address, or (development only) the request's own origin. */
export const publicBaseUrl = (req: { protocol: string; get(name: string): string | undefined }) =>
  (config.PUBLIC_BASE_URL ?? `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
