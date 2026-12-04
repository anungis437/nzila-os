/**
 * Email Service — Canonical Resend Integration
 *
 * ALL email sending in Union-Eyes goes through this module.
 * Other services should import { getResendClient, getFromEmail, sendEmail }
 * instead of creating their own Resend instances.
 *
 * Lazy-initialised — gracefully degrades when RESEND_API_KEY is not set.
 */

import { Resend, type CreateEmailOptions } from 'resend';
import { logger } from '@/lib/logger';
import { extractAddress, suppressedAddressHashes, isAddressSuppressed } from '@/lib/communications/address-suppression';
import { supportEmail } from '@/lib/support-contact';

// Lazy initialize Resend client to avoid errors during build
let resend: Resend | null = null;

/**
 * Get the shared Resend client. Returns null if RESEND_API_KEY is not set.
 * All email-sending code should use this instead of creating new Resend instances.
 */
export function getResendClient(): Resend | null {
  if (!resend && process.env.RESEND_API_KEY) {
    resend = new Resend(process.env.RESEND_API_KEY);
  }
  return resend;
}

/**
 * Get the configured sender address. Reads RESEND_FROM_EMAIL, EMAIL_FROM,
 * or falls back to a default. Accepts an optional label override.
 */
export function getFromEmail(label?: string): string {
  const address = process.env.RESEND_FROM_EMAIL || process.env.EMAIL_FROM || 'noreply@unioneyes.app';
  return label ? `${label} <${address}>` : address;
}

// Email configuration
const REPLY_TO_EMAIL = supportEmail();

export interface EmailRecipient {
  email: string;
  name: string;
}

export interface SendEmailOptions {
  to: EmailRecipient[];
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
  attachments?: Array<{ filename: string; content?: Buffer | string; path?: string }>;
}

export interface SendEmailResult {
  success: boolean;
  error?: string;
  messageId?: string;
  statusCode?: number;
  code?: string;
}

export interface ResendSendContext {
  /** Abort actual provider I/O; a timed-out caller must not leave an unbounded request running. */
  signal?: AbortSignal;
  feature?: string;
  correlationId?: string;
  organizationId?: string;
  templateId?: string;
  maxRetries?: number;
  disableRetry?: boolean;
  /** Stable provider key for a durable outbox item; never generated per attempt. */
  idempotencyKey?: string;
  /** Formal correspondence errors must not echo recipient/content values. */
  sensitiveContent?: boolean;
  /** Absolute boundary of a durable outbox's provider idempotency window. */
  notAfter?: number;
}

interface ResendParsedError {
  message: string;
  statusCode?: number;
  retryAfterMs?: number;
  code?: string;
}

const TRANSIENT_RETRY_STATUS_CODES = new Set([408, 409, 425, 429, 500, 502, 503, 504]);

function parseInteger(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number.parseInt(value, 10);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

function parseResendError(error: unknown): ResendParsedError {
  if (!error || typeof error !== 'object') {
    return { message: error instanceof Error ? error.message : String(error) };
  }

  const message =
    typeof (error as { message?: unknown }).message === 'string'
      ? (error as { message: string }).message
      : error instanceof Error
        ? error.message
        : 'Failed to send email';

  const statusCode = parseInteger((error as { statusCode?: unknown }).statusCode);
  const rawCode = (error as { code?: unknown }).code;
  const rawName = (error as { name?: unknown }).name;
  const code = typeof rawCode === 'string' ? rawCode
    : typeof rawName === 'string' && rawName !== 'Error' ? rawName : undefined;
  const headers = (error as { headers?: unknown }).headers;
  const retryAfterSeconds =
    headers && typeof headers === 'object'
      ? parseInteger((headers as Record<string, unknown>)['retry-after'])
      : undefined;

  return {
    message,
    statusCode,
    code,
    retryAfterMs: retryAfterSeconds !== undefined ? Math.max(retryAfterSeconds, 0) * 1000 : undefined,
  };
}

function computeBackoffMs(attempt: number, retryAfterMs?: number): number {
  if (retryAfterMs !== undefined && retryAfterMs > 0) {
    return retryAfterMs;
  }
  return 100 * (2 ** Math.min(attempt, 4));
}

async function delay(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeRetryCount(input?: number): number {
  if (typeof input !== 'number' || !Number.isFinite(input)) {
    return 2;
  }
  return Math.max(0, Math.min(Math.trunc(input), 5));
}

function attachObservability(
  payload: CreateEmailOptions,
  context: ResendSendContext,
): CreateEmailOptions {
  const headers = {
    ...(payload.headers ?? {}),
    ...(context.correlationId ? { 'X-Correlation-Id': context.correlationId } : {}),
    ...(context.organizationId ? { 'X-Org-Id': context.organizationId } : {}),
    ...(context.feature ? { 'X-Email-Feature': context.feature } : {}),
    ...(context.templateId ? { 'X-Template-Id': context.templateId } : {}),
  };

  const tags = [
    ...(payload.tags ?? []),
    ...(context.feature ? [{ name: 'feature', value: context.feature }] : []),
    ...(context.organizationId ? [{ name: 'org_id', value: context.organizationId }] : []),
    ...(context.correlationId ? [{ name: 'correlation_id', value: context.correlationId }] : []),
    ...(context.templateId ? [{ name: 'template_id', value: context.templateId }] : []),
  ].slice(0, 10);

  return {
    ...payload,
    headers,
    tags,
  };
}

type Screened =
  | { blocked: false; error?: undefined; payload: CreateEmailOptions; suppressedCount: number }
  | { blocked: true; error?: undefined; payload: CreateEmailOptions; suppressedCount: number }
  | { blocked: false; error: string; payload: CreateEmailOptions; suppressedCount: 0 };

async function screenSuppressedRecipients(payload: CreateEmailOptions): Promise<Screened> {
  const lists = (['to', 'cc', 'bcc'] as const).map((field) => {
    const value = payload[field];
    return { field, values: value === undefined ? [] : Array.isArray(value) ? value : [value] };
  });
  const addresses = lists.flatMap((list) => list.values).map((entry) => extractAddress(String(entry))).filter((a): a is string => a !== null);
  if (addresses.length === 0) return { blocked: false, payload, suppressedCount: 0 };
  let suppressed: Set<string>;
  try {
    suppressed = await suppressedAddressHashes(addresses);
  } catch (error) {
    return { blocked: false, error: error instanceof Error ? error.message : 'unknown', payload, suppressedCount: 0 };
  }
  if (suppressed.size === 0) return { blocked: false, payload, suppressedCount: 0 };

  const keep = (entry: unknown) => {
    const address = extractAddress(String(entry));
    return address === null || !isAddressSuppressed(suppressed, address);
  };
  const next: Record<string, unknown> = { ...payload };
  for (const list of lists) {
    if (list.values.length === 0) continue;
    next[list.field] = list.values.filter(keep);
  }
  const remainingTo = (next.to as unknown[] | undefined) ?? [];
  const suppressedCount = lists.reduce((n, list) => n + list.values.filter((v) => !keep(v)).length, 0);
  // With no primary recipient left there is nothing to send, whatever is left in cc or bcc.
  if (remainingTo.length === 0) return { blocked: true, payload, suppressedCount };
  return { blocked: false, payload: next as unknown as CreateEmailOptions, suppressedCount };
}

export async function sendResendEmail(
  payload: CreateEmailOptions,
  context: ResendSendContext = {},
): Promise<SendEmailResult> {
  const client = getResendClient();
  if (!client) {
    logger.warn('RESEND_API_KEY not configured - email not sent', { feature: context.feature });
    return {
      success: false,
      error: 'Email service not configured',
    };
  }

  // Platform-wide delivery suppression: an address that complained, or that the provider suppressed, is not written to from any
  // organization. If the list cannot be read the send is refused (fail closed), not made unchecked.
  const screened = await screenSuppressedRecipients(payload);
  if (screened.blocked) {
    logger.warn('Email not sent: every recipient address is suppressed', { feature: context.feature, suppressed: screened.suppressedCount });
    return { success: false, error: 'Every recipient address is suppressed', code: 'ADDRESS_SUPPRESSED' };
  }
  if (screened.error) {
    logger.error('Email not sent: the suppression list could not be read', { feature: context.feature, error: screened.error });
    return { success: false, error: 'Recipient suppression could not be checked', code: 'SUPPRESSION_CHECK_UNAVAILABLE' };
  }

  const maxRetries = normalizeRetryCount(context.maxRetries);
  const finalPayload = attachObservability(screened.payload, context);

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    // Suppression/connection waits must not allow a stale task to start a new
    // provider request after its safe replay window has elapsed.
    if (context.notAfter !== undefined && (!Number.isFinite(context.notAfter) || Date.now() >= context.notAfter))
      return {success:false,error:'Email replay window elapsed',code:'OUTBOX_WINDOW_ELAPSED'};
    if (context.signal?.aborted) return { success:false,error:'Email request aborted',code:'REQUEST_ABORTED' };
    // The installed SDK forwards its request options into fetch. A variable preserves structural compatibility with
    // its narrower published option type while carrying the actual AbortSignal supported by that transport.
    const providerOptions = { ...(context.idempotencyKey ? { idempotencyKey: context.idempotencyKey } : {}), ...(context.signal ? { signal: context.signal } : {}) };
    const { data, error } = await client.emails.send(finalPayload, providerOptions);

    if (!error) {
      return {
        success: true,
        messageId: data?.id,
      };
    }

    const parsed = parseResendError(error);
    const shouldRetry =
      context.disableRetry !== true
      && attempt < maxRetries
      && parsed.statusCode !== undefined
      && TRANSIENT_RETRY_STATUS_CODES.has(parsed.statusCode);

    if (!shouldRetry) {
      logger.error('Error sending email', {
        feature: context.feature,
        statusCode: parsed.statusCode,
        error: context.sensitiveContent ? 'Provider rejected correspondence submission' : parsed.message,
      });
      return {
        success: false,
        error: context.sensitiveContent ? 'Provider rejected correspondence submission' : parsed.message,
        statusCode: parsed.statusCode,
        code: parsed.code,
      };
    }

    await delay(computeBackoffMs(attempt, parsed.retryAfterMs));
  }

  return {
    success: false,
    error: 'Failed to send email after retries',
  };
}

/**
 * Send an email via Resend
 */
export async function sendEmail({
  to,
  subject,
  html,
  text,
  replyTo = REPLY_TO_EMAIL,
  attachments,
}: SendEmailOptions): Promise<SendEmailResult> {
  try {
    return await sendResendEmail({
      from: getFromEmail(),
      to: to.map(recipient => `${recipient.name} <${recipient.email}>`),
      subject,
      html,
      text: text || stripHtml(html), // Fallback to plain text version
      replyTo,
      attachments,
    }, {
      feature: 'legacy_send_email',
    });
  } catch (error) {
    logger.error('Exception sending email', error instanceof Error ? error : new Error(String(error)));
    const parsed = parseResendError(error);
    return {
      success: false,
      error: error instanceof Error ? error.message : 'Unknown error',
      statusCode: parsed.statusCode,
      code: parsed.code,
    };
  }
}

/**
 * Simple HTML tag stripper for plain text fallback
 */
export function stripHtml(html: string): string {
  // One linear pass, no backtracking: every '<' opens markup that is dropped, so the result never contains a tag or a
  // partial one. <style> and <script> blocks are dropped with their content; an unterminated tag or block drops the rest.
  const lower = html.toLowerCase();
  let text = '';
  let index = 0;
  while (index < html.length) {
    const open = html.indexOf('<', index);
    if (open === -1) {
      text += html.slice(index);
      break;
    }
    text += html.slice(index, open) + ' ';
    const block = ['style', 'script'].find(
      (name) => lower.startsWith(`<${name}`, open) && /[\s/>]/.test(lower.charAt(open + name.length + 1)),
    );
    const close = block ? lower.indexOf(`</${block}`, open) : open;
    const end = close === -1 ? -1 : html.indexOf('>', close);
    if (end === -1) break;
    index = end + 1;
  }
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Validate email address format
 */
export function isValidEmail(email: string): boolean {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return emailRegex.test(email);
}

/**
 * Get recipient list with validation
 */
export function getValidRecipients(recipients: EmailRecipient[]): EmailRecipient[] {
  return recipients.filter(recipient => {
    if (!isValidEmail(recipient.email)) {
      logger.warn('Invalid email address', { email: recipient.email });
      return false;
    }
    return true;
  });
}

