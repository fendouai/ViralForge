/**
 * Optional publishing adapter: posts one rendered variant to social platforms via Upload-Post
 * (https://www.upload-post.com). Server/CLI side only: the key is read from the process env
 * (UPLOAD_POST_API_KEY) and never reaches the frontend. Without the key nothing changes.
 *
 * Safety rules:
 * - Nothing is published unless the caller passes confirm=true; otherwise a preview is returned.
 * - Every post carries the AI-generated label (is_ai_generated=true) and the variant id as
 *   external_id, so results can be traced back to the variant matrix.
 * - A deterministic request_id doubles as Idempotency-Key. Only 400/401/403/422 are a definitive
 *   rejection; a 5xx, a network error or an unreadable 2xx is checked against the status endpoint
 *   and never retried blindly (that could publish twice).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const PLATFORMS = ['tiktok', 'instagram', 'youtube', 'facebook', 'x', 'threads', 'linkedin', 'pinterest', 'bluesky'];
const REJECTED = new Set([400, 401, 403, 422]);
const DONE = new Set(['completed', 'failed']);

function apiBase(env) {
  return (env.UPLOAD_POST_API_URL || 'https://api.upload-post.com').replace(/\/+$/, '');
}

function isUrl(value) {
  return /^https?:\/\//i.test(value);
}

function fileDigest(file) {
  const hash = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buffer = Buffer.alloc(1 << 20);
  try {
    let read;
    while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, read));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

/** Validate input and describe what would be published. Throws on invalid input. */
export function planPublish(input, env = process.env) {
  const video = String(input.video ?? '').trim();
  const variantId = String(input.variantId ?? '').trim();
  const title = String(input.title ?? '').trim();
  const platforms = [...new Set((input.platforms ?? []).map((item) => String(item).trim().toLowerCase()))];
  if (!video) throw new Error('video is required (a rendered variant file or an https URL).');
  if (!variantId) throw new Error('variantId is required; it is sent as external_id to trace results.');
  if (!title) throw new Error('title is required (use the variant hook).');
  if (!platforms.length) throw new Error(`platforms is required, e.g. ["tiktok","youtube"]. Supported: ${PLATFORMS.join(', ')}`);
  const unknown = platforms.filter((item) => !PLATFORMS.includes(item));
  if (unknown.length) throw new Error(`unsupported platform: ${unknown.join(', ')}. Supported: ${PLATFORMS.join(', ')}`);
  if (input.visibility && !['public', 'private'].includes(input.visibility)) {
    throw new Error('visibility must be "public" or "private".');
  }
  if (!isUrl(video) && !fs.existsSync(video)) throw new Error(`video not found: ${video}`);

  const videoKey = isUrl(video) ? video : fileDigest(video);
  const requestId = `vf-${createHash('sha256')
    .update(
      JSON.stringify([
        videoKey,
        variantId,
        title,
        input.description ?? '',
        platforms,
        input.scheduledDate ?? '',
        input.timezone ?? '',
        input.visibility ?? 'public',
      ]),
    )
    .digest('hex')
    .slice(0, 32)}`;

  return {
    provider: 'upload-post',
    profile: env.UPLOAD_POST_USER || null,
    video,
    variantId,
    title,
    description: input.description || null,
    platforms,
    scheduledDate: input.scheduledDate || null,
    timezone: input.timezone || null,
    visibility: input.visibility || 'public',
    aiLabel: true,
    requestId,
  };
}

async function buildForm(plan) {
  const form = new FormData();
  form.append('user', plan.profile);
  for (const platform of plan.platforms) form.append('platform[]', platform);
  if (isUrl(plan.video)) {
    form.append('video', plan.video);
  } else {
    form.append('video', await fs.openAsBlob(plan.video, { type: 'video/mp4' }), path.basename(plan.video));
  }
  form.append('title', plan.title);
  if (plan.description) form.append('description', plan.description);
  if (plan.scheduledDate) {
    form.append('scheduled_date', plan.scheduledDate);
    if (plan.timezone) form.append('timezone', plan.timezone);
  }
  if (plan.visibility === 'private') {
    form.append('privacy_level', 'SELF_ONLY'); // TikTok
    form.append('privacyStatus', 'private'); // YouTube
  }
  form.append('is_ai_generated', 'true');
  form.append('external_id', plan.variantId);
  form.append('request_id', plan.requestId);
  form.append('async_upload', 'true');
  return form;
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function summarize(body) {
  return (body?.results ?? []).map((item) => ({
    platform: item.platform,
    success: item.success ?? item.status === 'completed',
    status: item.skipped ? 'skipped' : item.status ?? (item.success === true ? 'completed' : item.success === false ? 'failed' : null),
    url: item.post_url ?? item.url ?? null,
    error: item.error_message ?? item.error ?? null,
  }));
}

function unknownResult(plan, reason) {
  return {
    status: 'unknown',
    requestId: plan.requestId,
    externalId: plan.variantId,
    message: `${reason} Do not publish this variant again: check its status first (request_id ${plan.requestId}, Upload-Post dashboard history or GET /api/uploadposts/status?request_id=${plan.requestId}).`,
  };
}

async function pollStatus(plan, query, deps) {
  const { fetch, env, sleep, pollIntervalMs, timeoutMs } = deps;
  const url = `${apiBase(env)}/api/uploadposts/status?${new URLSearchParams(query)}`;
  const started = Date.now();
  let last = null;
  for (;;) {
    try {
      const response = await fetch(url, { headers: { Authorization: `Apikey ${env.UPLOAD_POST_API_KEY}` } });
      const body = await readJson(response);
      if (body?.status && body.status !== 'not_found') last = body;
      if (last && DONE.has(last.status)) break;
    } catch {
      // transient: keep polling until the deadline
    }
    if (Date.now() - started >= timeoutMs) break;
    await sleep(pollIntervalMs);
  }
  return last;
}

/**
 * Publish (or preview) one variant. deps are injectable for tests:
 * { fetch, env, sleep, pollIntervalMs, timeoutMs }.
 */
export async function publishVariant(input, deps = {}) {
  const env = deps.env ?? process.env;
  const plan = planPublish(input, env);
  if (!input.confirm) {
    return {
      status: 'preview',
      plan,
      message: 'Nothing was published. Show this plan to the user and call again with confirm=true to publish.',
    };
  }
  if (!env.UPLOAD_POST_API_KEY) {
    throw new Error('Publishing is optional and disabled: set UPLOAD_POST_API_KEY (and UPLOAD_POST_USER) in the server/CLI env.');
  }
  if (!env.UPLOAD_POST_USER) throw new Error('Set UPLOAD_POST_USER to the Upload-Post profile name to publish with.');

  const options = {
    fetch: deps.fetch ?? globalThis.fetch,
    env,
    sleep: deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))),
    pollIntervalMs: deps.pollIntervalMs ?? 5000,
    timeoutMs: deps.timeoutMs ?? 120000,
  };

  let response;
  let body = null;
  try {
    response = await options.fetch(`${apiBase(env)}/api/upload`, {
      method: 'POST',
      headers: { Authorization: `Apikey ${env.UPLOAD_POST_API_KEY}`, 'Idempotency-Key': plan.requestId },
      body: await buildForm(plan),
    });
    body = await readJson(response);
  } catch {
    response = null;
  }

  if (response && REJECTED.has(response.status)) {
    return {
      status: 'rejected',
      httpStatus: response.status,
      requestId: plan.requestId,
      externalId: plan.variantId,
      message: body?.message ?? body?.error ?? `Upload-Post rejected the request (HTTP ${response.status}).`,
    };
  }
  if (response?.status === 429) {
    return {
      status: 'rate_limited',
      httpStatus: 429,
      requestId: plan.requestId,
      externalId: plan.variantId,
      message: body?.message ?? body?.error ?? 'Upload-Post plan limit reached (HTTP 429).',
      upgradeUrl: body?.upgrade_url ?? null,
    };
  }

  const accepted = Boolean(response?.ok && body);
  const requestId = body?.request_id ?? plan.requestId;
  if (accepted && body.job_id && plan.scheduledDate) {
    return {
      status: 'scheduled',
      requestId,
      jobId: body.job_id,
      externalId: plan.variantId,
      scheduledDate: plan.scheduledDate,
      message: `Scheduled. Track it with job_id ${body.job_id}.`,
    };
  }
  if (accepted && body.results && !Array.isArray(body.results)) {
    const results = Object.entries(body.results).map(([platform, item]) => ({
      platform,
      success: Boolean(item?.success),
      status: item?.skipped ? 'skipped' : item?.success ? 'completed' : 'failed',
      url: item?.url ?? null,
      error: item?.error ?? null,
    }));
    return { status: 'completed', requestId, externalId: plan.variantId, results };
  }

  // Accepted async, or outcome unknown (5xx / network error / unreadable 2xx): ask the status endpoint.
  const status = await pollStatus(plan, { request_id: requestId }, options);
  if (!status) {
    return unknownResult(
      plan,
      accepted ? 'Upload-Post accepted the request but has not reported progress yet.' : 'The upload outcome is unknown.',
    );
  }
  return {
    status: status.status,
    requestId,
    externalId: status.external_id ?? plan.variantId,
    results: summarize(status),
    ...(DONE.has(status.status)
      ? {}
      : { message: `Still ${status.status}. Do not publish again; check later with request_id ${requestId}.` }),
  };
}
