import { sleep } from 'n8n-workflow';

export const DEFAULT_BASE_URL = 'https://api.arconath.com/boringkit/v1';
const DEFAULT_POLL_INTERVAL_MS = 1_500;
const DEFAULT_MAX_WAIT_MS = 120_000;
const MAX_DOWNLOAD_REDIRECTS = 5;
// The run request uploads files and may stay open for the server's 90 s sync window.
const DEFAULT_RUN_TIMEOUT_MS = 300_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 300_000;
const MAX_ATTEMPTS = 5;
const MAX_BACKOFF_MS = 8_000;
const MAX_RETRY_AFTER_MS = 60_000;
const SLUG_PATTERN = /^[a-z0-9-]+$/;

const EXT_BY_CONTENT_TYPE: Record<string, string> = {
  'application/pdf': '.pdf',
  'text/csv': '.csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/zip': '.zip',
  'application/json': '.json',
  'text/plain': '.txt',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
};

export interface BoringKitFileInput {
  buffer: Buffer | Uint8Array;
  fileName: string;
  mimeType?: string;
}

export interface RunBoringKitToolParams {
  baseUrl?: string;
  apiKey: string;
  slug: string;
  text?: string;
  files?: BoringKitFileInput[];
  options?: Record<string, unknown>;
  idempotencyKey?: string;
  pollIntervalMs?: number;
  maxWaitMs?: number;
  fetchImpl?: typeof fetch;
  /** Overrides every per-request timeout. */
  requestTimeoutMs?: number;
  sleepImpl?: (ms: number) => Promise<void>;
}

export interface RunBoringKitToolResult {
  buffer: Buffer;
  contentType: string;
  filename: string;
  jobId: string;
  costUnits: number;
  toolSlug: string;
}

export interface BoringKitApiErrorOptions {
  status?: number;
  code?: string;
  details?: unknown;
  jobId?: string;
  retryAfterMs?: number;
  hint?: string;
}

export class BoringKitApiError extends Error {
  readonly status?: number;
  readonly code?: string;
  readonly details?: unknown;
  readonly jobId?: string;
  readonly retryAfterMs?: number;
  /** What the user can do next. */
  readonly hint?: string;

  constructor(message: string, options: BoringKitApiErrorOptions = {}) {
    super(message);
    this.name = 'BoringKitApiError';
    this.status = options.status;
    this.code = options.code;
    this.details = options.details;
    this.jobId = options.jobId;
    this.retryAfterMs = options.retryAfterMs;
    this.hint = options.hint ?? nextStep(options.status, options.code);
  }
}

function nextStep(status?: number, code?: string): string | undefined {
  if (code === 'job_failed') {
    return 'The cloud files of a failed job are returned. Retry On Fail repeats this result, so check the file and options and run the workflow again.';
  }
  switch (status) {
    case 401:
      return 'Check the API key in the BoringKit credential. Keys are created at boringkit.com under Account, API keys.';
    case 402:
      return 'No cloud files are left, or the plan has ended. Check your plan at boringkit.com under Account.';
    case 403:
      return 'The API needs an active trial or Pro, a verified email, and a key with the jobs:read and jobs:write scopes.';
    case 404:
      return 'Check the tool slug. The API documentation at boringkit.com lists every tool.';
    case 413:
      return 'Use a smaller file. File limits depend on the tool and your plan.';
    case 429:
      return 'Wait a moment, or process fewer items at once.';
    default:
      return undefined;
  }
}

function parseUrl(rawUrl: string): URL | undefined {
  try {
    return new URL(rawUrl);
  } catch {
    return undefined;
  }
}

function parseJsonObject(text: string): Record<string, unknown> | undefined {
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return undefined;
  }
}

function assertSafeUrl(rawUrl: string, label: string): URL {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new BoringKitApiError(`${label} must be a non-empty URL.`);
  }
  const parsed = parseUrl(rawUrl);
  if (!parsed) {
    throw new BoringKitApiError(`${label} is not a valid URL.`);
  }
  if (parsed.username || parsed.password || parsed.hash) {
    throw new BoringKitApiError(`${label} must not contain credentials or fragments.`);
  }
  const isHttps = parsed.protocol === 'https:';
  const isLocalHttp =
    parsed.protocol === 'http:' &&
    (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
  if (!isHttps && !isLocalHttp) {
    throw new BoringKitApiError(
      `${label} must use https:// (or http://127.0.0.1 / http://localhost for local testing).`,
    );
  }
  return parsed;
}

function normalizeBaseUrl(rawBaseUrl?: string): { cleanBaseUrl: string; parsedBase: URL } {
  const candidate = (rawBaseUrl || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  const parsedBase = assertSafeUrl(candidate, 'baseUrl');
  return { cleanBaseUrl: candidate, parsedBase };
}

function resolveApiUrl(cleanBaseUrl: string, parsedBase: URL, candidateUrl: string, label: string): string {
  const trimmed = candidateUrl.trim();
  if (trimmed.startsWith('/')) {
    const basePath = parsedBase.pathname.replace(/\/+$/, '');
    if (basePath && (trimmed === basePath || trimmed.startsWith(`${basePath}/`))) {
      return `${parsedBase.origin}${trimmed}`;
    }
    return `${cleanBaseUrl}${trimmed}`;
  }
  const parsedCandidate = assertSafeUrl(trimmed, label);
  if (parsedCandidate.origin !== parsedBase.origin) {
    throw new BoringKitApiError(`${label} origin must match baseUrl origin.`);
  }
  return parsedCandidate.toString();
}

export function sanitizeFilename(rawName: string | null | undefined, fallback = 'output.bin'): string {
  if (!rawName || typeof rawName !== 'string') {
    return fallback;
  }
  const normalized = rawName.replace(/\\/g, '/').trim();
  const base = (normalized.replace(/\/+$/, '').split('/').pop() ?? '').replace(/[\r\n\0]/g, '').trim();
  if (!base || base === '.' || base === '..') {
    return fallback;
  }
  return base;
}

function decodeFilename(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function parseContentDispositionFilename(header: string | null): string | null {
  if (!header) {
    return null;
  }
  const extMatch = /filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;]+)/i.exec(header);
  if (extMatch && extMatch[1]) {
    const raw = extMatch[1].trim().replace(/^"(.*)"$/, '$1');
    return sanitizeFilename(decodeFilename(raw), '');
  }
  const plainMatch = /filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\s]+)/i.exec(header);
  const raw = plainMatch?.[1] ?? plainMatch?.[2];
  if (raw) {
    const sanitized = sanitizeFilename(raw, '');
    return sanitized || null;
  }
  return null;
}

function defaultFilenameForSlug(slug: string, contentType: string): string {
  const normalizedType = contentType.split(';')[0].trim().toLowerCase();
  const ext = EXT_BY_CONTENT_TYPE[normalizedType] ?? '.bin';
  return `${slug}-output${ext}`;
}

function parseCostUnits(raw: unknown): number {
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }
  return 1;
}

function defaultStatusMessage(status: number): string {
  switch (status) {
    case 401:
      return 'Authentication failed. Check your BoringKit API key.';
    case 402:
      return 'Insufficient BoringKit cloud files or inactive plan.';
    case 403:
      return 'Forbidden. Check your BoringKit API key scopes (jobs:write, jobs:read).';
    case 404:
      return 'BoringKit tool or job was not found.';
    case 409:
      return 'Request conflict (for example, idempotency key mismatch or job not ready).';
    case 413:
      return 'Input exceeds the BoringKit tool size limit.';
    case 422:
      return 'BoringKit could not process the supplied input. Check the file and options.';
    case 429:
      return 'BoringKit rate limit exceeded. Retry shortly.';
    default:
      return status >= 500
        ? 'BoringKit is temporarily unavailable. Retry shortly.'
        : `BoringKit returned HTTP ${status}.`;
  }
}

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) {
    return undefined;
  }
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(ms) ? Math.min(Math.max(ms, 0), MAX_RETRY_AFTER_MS) : undefined;
}

function buildApiErrorFromResponse(
  status: number,
  bodyText: string,
  retryAfter?: string | null,
): BoringKitApiError {
  let code: string | undefined;
  let message: string | undefined;
  let details: unknown;
  let jobId: string | undefined;

  if (bodyText.trim()) {
    try {
      const parsed = JSON.parse(bodyText) as Record<string, unknown>;
      const errObj =
        parsed && typeof parsed.error === 'object' && parsed.error !== null
          ? (parsed.error as Record<string, unknown>)
          : undefined;
      if (errObj) {
        if (typeof errObj.code === 'string') code = errObj.code;
        if (typeof errObj.message === 'string' && errObj.message.trim()) message = errObj.message.trim();
        if (errObj.details !== undefined) details = errObj.details;
      } else {
        if (typeof parsed.code === 'string') code = parsed.code;
        if (typeof parsed.message === 'string' && parsed.message.trim()) message = parsed.message.trim();
        else if (typeof parsed.error === 'string' && parsed.error.trim()) message = parsed.error.trim();
        if (parsed.details !== undefined) details = parsed.details;
      }
      if (details && typeof details === 'object' && details !== null) {
        const maybeJobId = (details as Record<string, unknown>).jobId;
        if (typeof maybeJobId === 'string') {
          jobId = maybeJobId;
        }
      }
      if (!jobId && typeof parsed.jobId === 'string') {
        jobId = parsed.jobId;
      }
    } catch {
      const snippet = bodyText.trim().slice(0, 300);
      if (snippet) {
        message = snippet;
      }
    }
  }

  const finalMessage = message || defaultStatusMessage(status);
  const formatted = code
    ? `BoringKit API returned ${status} (${code}): ${finalMessage}`
    : `BoringKit API returned ${status}: ${finalMessage}`;

  return new BoringKitApiError(formatted, {
    status,
    code,
    details,
    jobId,
    retryAfterMs: parseRetryAfterMs(retryAfter ?? null),
  });
}

/** Network failures and timeouts (not BoringKitApiError), 408, 429 and 5xx. */
function isTransient(err: unknown): boolean {
  if (!(err instanceof BoringKitApiError)) {
    return true;
  }
  const status = err.status ?? 0;
  return status === 408 || status === 429 || status >= 500;
}

/** The server refused the run before it read the input, so nothing was charged. */
function isRefusedRun(err: unknown): boolean {
  return err instanceof BoringKitApiError && (err.status === 429 || err.code === 'sync_run_busy');
}

/** Retry with bounded backoff, honouring Retry-After. */
async function withRetry<T>(
  attempt: () => Promise<T>,
  wait: (ms: number) => Promise<void>,
  deadline = Number.POSITIVE_INFINITY,
  retryable: (error: unknown) => boolean = isTransient,
): Promise<T> {
  for (let tries = 1; ; tries += 1) {
    const outcome = await attempt().then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    if (outcome.ok) {
      return outcome.value;
    }
    const remaining = deadline - Date.now();
    if (tries >= MAX_ATTEMPTS || remaining <= 0 || !retryable(outcome.error)) {
      throw outcome.error;
    }
    const retryAfterMs =
      outcome.error instanceof BoringKitApiError ? outcome.error.retryAfterMs : undefined;
    const backoffMs = Math.min(500 * 2 ** (tries - 1), MAX_BACKOFF_MS);
    await wait(Math.min(retryAfterMs ?? backoffMs, remaining));
  }
}

async function fetchJsonAuthenticated(
  fetchImpl: typeof fetch,
  url: string,
  apiKey: string,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: 'application/json',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) {
    throw buildApiErrorFromResponse(res.status, text, res.headers.get('retry-after'));
  }
  const parsed = parseJsonObject(text);
  if (!parsed) {
    throw new BoringKitApiError(`BoringKit API returned invalid JSON from ${url}.`, {
      status: res.status,
    });
  }
  return parsed;
}

async function downloadPresignedOutput(
  fetchImpl: typeof fetch,
  rawUrl: string,
  timeoutMs: number,
): Promise<{ buffer: Buffer; contentType: string; contentDisposition: string | null }> {
  let currentUrl = assertSafeUrl(rawUrl, 'downloadUrl').toString();
  let res: Response | undefined;

  for (let hop = 0; hop <= MAX_DOWNLOAD_REDIRECTS; hop += 1) {
    // Strictly omit Authorization header when downloading from presigned object storage.
    res = await fetchImpl(currentUrl, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      if (hop === MAX_DOWNLOAD_REDIRECTS) {
        throw new BoringKitApiError('Presigned output download exceeded maximum redirects.', {
          status: res.status,
        });
      }
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = assertSafeUrl(nextUrl, 'downloadUrl redirect').toString();
      continue;
    }
    break;
  }

  if (!res || !res.ok) {
    throw new BoringKitApiError(
      `Output download returned HTTP ${res?.status ?? 'unknown'}.`,
      { status: res?.status, retryAfterMs: parseRetryAfterMs(res?.headers.get('retry-after') ?? null) },
    );
  }

  const buffer = Buffer.from(await res.arrayBuffer());
  return {
    buffer,
    contentType: res.headers.get('content-type') || 'application/octet-stream',
    contentDisposition: res.headers.get('content-disposition'),
  };
}

function errorMessage(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  // fetch reports only "fetch failed"; the reason, such as ENOTFOUND, is in the cause.
  const reason = asRecord(error.cause)?.code;
  return typeof reason === 'string' ? `${error.message} (${reason})` : error.message;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export async function runBoringKitTool(params: RunBoringKitToolParams): Promise<RunBoringKitToolResult> {
  const { cleanBaseUrl, parsedBase } = normalizeBaseUrl(params.baseUrl);
  const apiKey = typeof params.apiKey === 'string' ? params.apiKey.trim() : '';
  if (!apiKey) {
    throw new BoringKitApiError('BoringKit API key is required.');
  }
  // fetch would quote the whole header, key included, in its error.
  if (!/^[\x21-\x7e]+$/.test(apiKey)) {
    throw new BoringKitApiError(
      'The BoringKit API key contains a space, a line break or another character that does not belong. Copy the key again.',
    );
  }

  const slug = typeof params.slug === 'string' ? params.slug.trim() : '';
  if (!SLUG_PATTERN.test(slug)) {
    throw new BoringKitApiError(
      `Invalid BoringKit tool slug "${slug}". Slugs must match ^[a-z0-9-]+$.`,
    );
  }

  const fetchImpl = params.fetchImpl ?? fetch;
  const wait = params.sleepImpl ?? sleep;
  const pollIntervalMs = params.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const maxWaitMs = params.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
  const runUrl = `${cleanBaseUrl}/api/run/${encodeURIComponent(slug)}`;

  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
  };
  if (typeof params.idempotencyKey === 'string' && params.idempotencyKey.trim()) {
    headers['Idempotency-Key'] = params.idempotencyKey.trim();
    if (!/^[\x20-\x7e]{1,200}$/.test(headers['Idempotency-Key'])) {
      throw new BoringKitApiError(
        'The Idempotency Key may hold up to 200 letters, digits and common symbols, without accents or line breaks.',
      );
    }
  }

  let body: FormData | string;
  if (Array.isArray(params.files) && params.files.length > 0) {
    const formData = new FormData();
    for (const file of params.files) {
      const bytes = new Uint8Array(file.buffer.byteLength);
      bytes.set(file.buffer);
      const blob = new Blob([bytes], {
        type: file.mimeType || 'application/octet-stream',
      });
      formData.append('file', blob, sanitizeFilename(file.fileName, 'input.bin'));
    }
    if (params.options && Object.keys(params.options).length > 0) {
      formData.append('options', JSON.stringify(params.options));
    }
    body = formData;
  } else {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify({
      text: params.text ?? '',
      options: params.options ?? {},
    });
  }

  const idempotencyKey = headers['Idempotency-Key'];
  const retryHint = idempotencyKey
    ? `Retry with the same Idempotency-Key (${idempotencyKey}) so the job is not charged twice.`
    : 'The job may have been accepted and charged; check before running it again.';
  const res = await withRetry(
    async () => {
      const response = await fetchImpl(runUrl, {
        method: 'POST',
        headers,
        body,
        redirect: 'error',
        signal: AbortSignal.timeout(params.requestTimeoutMs ?? DEFAULT_RUN_TIMEOUT_MS),
      }).catch((error: unknown) => {
        throw new BoringKitApiError(
          `BoringKit run request did not complete: ${errorMessage(error)}. ${retryHint}`,
        );
      });
      if (response.status === 200 || response.status === 202) return response;
      throw buildApiErrorFromResponse(
        response.status,
        await response.text(),
        response.headers.get('retry-after'),
      );
    },
    wait,
    undefined,
    isRefusedRun,
  );

  if (res.status === 200) {
    const headerJobId = (res.headers.get('x-boringkit-job-id') || '').trim();
    const bytes = await res.arrayBuffer().catch((error: unknown) => {
      throw new BoringKitApiError(
        `BoringKit job ${headerJobId} finished but its output was lost: ${errorMessage(error)}. ${retryHint}`,
        { jobId: headerJobId || undefined },
      );
    });
    const buffer = Buffer.from(bytes);
    const contentType = res.headers.get('content-type') || 'application/octet-stream';
    const headerFilename = res.headers.get('x-boringkit-output-filename');
    const dispositionFilename = parseContentDispositionFilename(
      res.headers.get('content-disposition'),
    );
    const filename = sanitizeFilename(
      headerFilename || dispositionFilename,
      defaultFilenameForSlug(slug, contentType),
    );
    const costUnits = parseCostUnits(res.headers.get('x-boringkit-cost-units') || 1);

    return {
      buffer,
      contentType,
      filename,
      jobId: headerJobId,
      costUnits,
      toolSlug: slug,
    };
  }

  const acceptedText = await res.text();
  const acceptedPayload = parseJsonObject(acceptedText);
  if (!acceptedPayload) {
    throw new BoringKitApiError('BoringKit API returned invalid JSON for 202 Accepted.', {
      status: 202,
    });
  }

  const acceptedData = asRecord(acceptedPayload.data);
  const acceptedMeta = asRecord(acceptedPayload.meta);
  const rawJobId =
    acceptedData?.id ??
    acceptedData?.jobId ??
    acceptedPayload.jobId ??
    acceptedPayload.id;
  const jobId = typeof rawJobId === 'string' ? rawJobId.trim() : '';
  if (!jobId) {
    throw new BoringKitApiError('BoringKit 202 Accepted response is missing jobId.', {
      status: 202,
    });
  }

  const accepted: Record<string, unknown> = acceptedPayload;
  // The job is accepted and charged from here on: every failure must name it.
  return await finishAcceptedJob(jobId).catch((error: unknown) => {
    const known = error instanceof BoringKitApiError ? error : undefined;
    const message = errorMessage(error);
    throw new BoringKitApiError(
      message.includes(jobId) ? message : `BoringKit job ${jobId}: ${message}`,
      { status: known?.status, code: known?.code, details: known?.details, jobId },
    );
  });

  async function finishAcceptedJob(jobId: string): Promise<RunBoringKitToolResult> {
    const rawPollUrl =
      typeof acceptedMeta?.pollUrl === 'string'
        ? acceptedMeta.pollUrl
        : typeof accepted.pollUrl === 'string'
          ? accepted.pollUrl
          : `/api/jobs/${encodeURIComponent(jobId)}`;
    const rawDownloadIntentUrl =
      typeof acceptedMeta?.downloadIntentUrl === 'string'
        ? acceptedMeta.downloadIntentUrl
        : typeof accepted.downloadIntentUrl === 'string'
          ? accepted.downloadIntentUrl
          : `/api/jobs/${encodeURIComponent(jobId)}/download-intent`;

    const pollUrl = resolveApiUrl(cleanBaseUrl, parsedBase, rawPollUrl, 'pollUrl');
    const downloadIntentUrl = resolveApiUrl(
      cleanBaseUrl,
      parsedBase,
      rawDownloadIntentUrl,
      'downloadIntentUrl',
    );

    const readTimeoutMs = params.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    const deadline = Date.now() + maxWaitMs;
    let completedJob: Record<string, unknown> | undefined;

    while (true) {
      const pollPayload = await withRetry(
        () => fetchJsonAuthenticated(fetchImpl, pollUrl, apiKey, readTimeoutMs),
        wait,
        deadline,
      );
      const job = asRecord(pollPayload.data) ?? pollPayload;
      const status = typeof job.status === 'string' ? job.status : 'unknown';

      if (status === 'succeeded') {
        completedJob = job;
        break;
      }
      if (status === 'failed' || status === 'canceled') {
        const jobError =
          typeof job.error === 'string' && job.error.trim()
            ? job.error.trim()
            : `Job ${jobId} ${status}.`;
        throw new BoringKitApiError(
          `BoringKit job ${jobId} ${status}: ${jobError}`,
          {
            status: 422,
            code: status === 'failed' ? 'job_failed' : 'job_canceled',
            jobId,
            details: job,
          },
        );
      }
      if (status !== 'queued' && status !== 'running') {
        throw new BoringKitApiError(
          `Unexpected BoringKit job status "${status}" for job ${jobId}.`,
          { status: 500, code: 'unexpected_job_status', jobId },
        );
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new BoringKitApiError(
          `BoringKit job ${jobId} did not finish within ${maxWaitMs}ms (last status: ${status}).`,
          { status: 504, code: 'job_poll_timeout', jobId },
        );
      }
      const sleepMs = Math.min(pollIntervalMs, remaining);
      if (sleepMs > 0) {
        await wait(sleepMs);
      }
    }

    const intentPayload = await withRetry(
      () => fetchJsonAuthenticated(fetchImpl, downloadIntentUrl, apiKey, readTimeoutMs),
      wait,
    );
    const intentData = asRecord(intentPayload.data) ?? intentPayload;
    const downloadUrl =
      typeof intentData.downloadUrl === 'string'
        ? intentData.downloadUrl
        : typeof intentData.url === 'string'
          ? intentData.url
          : '';
    if (!downloadUrl) {
      throw new BoringKitApiError(
        `BoringKit download-intent response for job ${jobId} is missing downloadUrl.`,
        { status: 502, jobId },
      );
    }

    const downloadTimeoutMs = params.requestTimeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;
    const downloaded = await withRetry(
      () => downloadPresignedOutput(fetchImpl, downloadUrl, downloadTimeoutMs),
      wait,
    );
    const jobOutput = asRecord(completedJob?.output);
    const firstArtifact = Array.isArray(jobOutput?.artifacts)
      ? asRecord(jobOutput.artifacts[0])
      : undefined;

    const contentType =
      (downloaded.contentType && downloaded.contentType !== 'application/octet-stream'
        ? downloaded.contentType
        : undefined) ??
      (typeof intentData.contentType === 'string' ? intentData.contentType : undefined) ??
      (typeof firstArtifact?.contentType === 'string' ? firstArtifact.contentType : undefined) ??
      downloaded.contentType ??
      'application/octet-stream';

    const dispositionFilename = parseContentDispositionFilename(downloaded.contentDisposition);
    const intentFilename =
      typeof intentData.filename === 'string'
        ? intentData.filename
        : typeof intentData.name === 'string'
          ? intentData.name
          : undefined;
    const artifactFilename =
      typeof firstArtifact?.name === 'string' ? firstArtifact.name : undefined;

    const filename = sanitizeFilename(
      dispositionFilename || intentFilename || artifactFilename,
      defaultFilenameForSlug(slug, contentType),
    );
    const costUnits = parseCostUnits(completedJob?.costUnits ?? acceptedData?.costUnits ?? 1);

    return {
      buffer: downloaded.buffer,
      contentType,
      filename,
      jobId,
      costUnits,
      toolSlug: slug,
    };
  }
}
