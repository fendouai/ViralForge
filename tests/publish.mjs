/**
 * Unit checks for the optional Upload-Post publishing adapter (mcp/publish.mjs).
 * Every HTTP call is mocked; nothing touches the network.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { planPublish, publishVariant } from '../mcp/publish.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VIDEO = path.join(ROOT, 'public', 'media', 'glow.mp4');
const ENV = { UPLOAD_POST_API_KEY: 'test-key', UPLOAD_POST_USER: 'brand', UPLOAD_POST_API_URL: 'https://mock.test' };
const INPUT = { video: VIDEO, variantId: 'g3', title: 'hook g3', platforms: ['tiktok', 'youtube'], confirm: true };

const assert = (name, ok, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` · ${detail}` : ''}`);
  if (!ok) process.exitCode = 1;
};

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function mockFetch(handlers) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const handler = handlers.shift();
    if (!handler) throw new Error(`unexpected fetch: ${url}`);
    return handler(String(url), init);
  };
  return { fetch, calls };
}

const deps = (fetch) => ({ fetch, env: ENV, sleep: async () => {}, pollIntervalMs: 0, timeoutMs: 0 });
const posts = (calls) => calls.filter((call) => call.init.method === 'POST').length;

// Preview: no confirm, no key -> nothing is sent.
{
  const { fetch, calls } = mockFetch([]);
  const result = await publishVariant({ ...INPUT, confirm: false }, { fetch, env: {} });
  assert('preview without confirm', result.status === 'preview' && calls.length === 0);
  assert('preview shows AI label', result.plan.aiLabel === true && result.plan.platforms.join() === 'tiktok,youtube');
}

// No key -> clear error, no request.
{
  const { fetch, calls } = mockFetch([]);
  let message = '';
  try {
    await publishVariant(INPUT, { fetch, env: {} });
  } catch (err) {
    message = err.message;
  }
  assert('no key = clear error', message.includes('UPLOAD_POST_API_KEY') && calls.length === 0, message);
}

// Invalid input.
{
  let message = '';
  try {
    planPublish({ ...INPUT, platforms: ['myspace'] }, ENV);
  } catch (err) {
    message = err.message;
  }
  assert('unsupported platform rejected', message.includes('unsupported platform'));
}

// Payload: Apikey header, idempotency, fields, AI label, external_id.
{
  const { fetch, calls } = mockFetch([
    () => json(200, { success: true, request_id: 'srv-1' }),
    () =>
      json(200, {
        status: 'completed',
        external_id: 'g3',
        results: [
          { platform: 'tiktok', success: true, post_url: 'https://tiktok.com/@brand/video/1' },
          { platform: 'youtube', success: true, post_url: 'https://youtu.be/abc' },
        ],
      }),
  ]);
  const result = await publishVariant({ ...INPUT, visibility: 'private' }, deps(fetch));
  const [upload, status] = calls;
  const form = upload.init.body;
  const plan = planPublish({ ...INPUT, visibility: 'private' }, ENV);
  assert('POST /api/upload', upload.url === 'https://mock.test/api/upload' && upload.init.method === 'POST');
  assert('Apikey header', upload.init.headers.Authorization === 'Apikey test-key');
  assert('Idempotency-Key = request_id', upload.init.headers['Idempotency-Key'] === plan.requestId && form.get('request_id') === plan.requestId);
  assert('platforms', form.getAll('platform[]').join() === 'tiktok,youtube');
  assert('user + title', form.get('user') === 'brand' && form.get('title') === 'hook g3');
  assert('is_ai_generated=true', form.get('is_ai_generated') === 'true');
  assert('external_id = variant id', form.get('external_id') === 'g3');
  assert('async_upload', form.get('async_upload') === 'true');
  assert('video file attached', form.get('video') instanceof Blob && form.get('video').size > 0);
  assert('private visibility', form.get('privacy_level') === 'SELF_ONLY' && form.get('privacyStatus') === 'private');
  assert('status polled by request_id', status.url === 'https://mock.test/api/uploadposts/status?request_id=srv-1');
  assert('completed with URLs', result.status === 'completed' && result.results[1].url === 'https://youtu.be/abc' && result.results[1].status === 'completed');
}

// Same input -> same request_id; different variant -> different request_id.
{
  const a = planPublish(INPUT, ENV).requestId;
  const b = planPublish(INPUT, ENV).requestId;
  const c = planPublish({ ...INPUT, variantId: 'g4' }, ENV).requestId;
  assert('deterministic request_id', a === b && a !== c);
}

// Scheduled -> job_id, no polling.
{
  const { fetch, calls } = mockFetch([() => json(202, { success: true, job_id: 'job-9', request_id: 'srv-2' })]);
  const result = await publishVariant(
    { ...INPUT, scheduledDate: '2030-01-01T10:00:00', timezone: 'Asia/Shanghai' },
    deps(fetch),
  );
  const form = calls[0].init.body;
  assert('schedule fields', form.get('scheduled_date') === '2030-01-01T10:00:00' && form.get('timezone') === 'Asia/Shanghai');
  assert('scheduled returns job_id', result.status === 'scheduled' && result.jobId === 'job-9' && calls.length === 1);
}

// Async upload without a schedule may also return job_id: it is not "scheduled", keep polling by request_id.
{
  const { fetch, calls } = mockFetch([
    () => json(200, { success: true, request_id: 'srv-3', job_id: 'job-async' }),
    () => json(200, { status: 'completed', results: [{ platform: 'tiktok', success: true, post_url: 'https://tiktok.com/v/3' }] }),
  ]);
  const result = await publishVariant(INPUT, deps(fetch));
  assert('async job_id is not scheduled', result.status === 'completed' && calls[1].url.endsWith('status?request_id=srv-3'));
}

// 4xx -> definitive rejection, no status check, no retry.
for (const code of [400, 401, 403, 422]) {
  const { fetch, calls } = mockFetch([() => json(code, { message: `nope ${code}` })]);
  const result = await publishVariant(INPUT, deps(fetch));
  assert(`${code} = rejected`, result.status === 'rejected' && result.message === `nope ${code}` && calls.length === 1);
}

// 429 -> plan limit message, no retry.
{
  const { fetch, calls } = mockFetch([() => json(429, { message: 'Monthly limit reached', upgrade_url: 'https://up.test' })]);
  const result = await publishVariant(INPUT, deps(fetch));
  assert('429 = rate_limited', result.status === 'rate_limited' && result.upgradeUrl === 'https://up.test' && calls.length === 1);
}

// 5xx -> status check finds the upload; never re-posts.
{
  const { fetch, calls } = mockFetch([
    () => new Response('<html>502 Bad Gateway</html>', { status: 502 }),
    () => json(200, { status: 'completed', results: [{ platform: 'tiktok', success: true, post_url: 'https://tiktok.com/v/2' }] }),
  ]);
  const result = await publishVariant(INPUT, deps(fetch));
  assert('5xx -> status check', calls[1].url.includes(`request_id=${planPublish(INPUT, ENV).requestId}`));
  assert('5xx resolved by status', result.status === 'completed' && posts(calls) === 1);
}

// Network error + status not found -> unknown, one POST only.
{
  const { fetch, calls } = mockFetch([
    () => {
      throw new TypeError('fetch failed');
    },
    () => json(404, { status: 'not_found' }),
  ]);
  const result = await publishVariant(INPUT, deps(fetch));
  assert('network error = unknown', result.status === 'unknown' && /Do not publish this variant again/.test(result.message));
  assert('no blind retry', posts(calls) === 1);
}

// 2xx with unreadable body -> status check, unknown if still not found.
{
  const { fetch, calls } = mockFetch([
    () => new Response('not json', { status: 200 }),
    () => {
      throw new TypeError('fetch failed');
    },
  ]);
  const result = await publishVariant(INPUT, deps(fetch));
  assert('unreadable 2xx = unknown', result.status === 'unknown' && posts(calls) === 1);
}

console.log('publish checks complete');
