// The API is fully mocked. FFmpeg renders a synthetic black clip for the disclosure check.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { shot } from '../cli/shot.mjs';

// Some local FFmpeg builds omit drawtext. The existing CLI and tests still work there.
const filters = spawnSync('ffmpeg', ['-hide_banner', '-filters'], { encoding: 'utf8' });
const media = { skip: filters.stdout?.includes('drawtext') ? false : 'Needs FFmpeg with drawtext' };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-shot-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const project = path.join(dir, 'project.json');
const frame = path.join(dir, 'frame.png');
const out = path.join(dir, 'clip.mp4');
const prompt = '  远景 · café 🎬 '.repeat(500);
const id = 'task_' + 'a'.repeat(32);
const file = 'file_' + 'b'.repeat(48);
const quote = { model: 'seedance-2.0-fast', seconds: 7, usd: 0.63504 };
const preview = [project, '--id', 's2', '--frame', frame, '--seconds', '7'];
const submit = [...preview, '--yes', '--max-usd', '0.65'];
const resume = ['--resume', id, '--out', out];
fs.writeFileSync(project, JSON.stringify({
  version: '0.1', meta: { ratio: '9:16', aiDisclosure: true },
  shots: [{ id: 's1', dirty: false, visual: 'reuse' }, { id: 's2', dirty: true, visual: prompt }],
}));
fs.writeFileSync(frame, 'test first frame');

function mock(...responses) {
  const calls = [];
  async function fetchImpl(url, options) {
    calls.push([options.method, url, options.body]);
    assert.equal(options.headers.Authorization, 'Bearer test-value');
    assert.equal(options.redirect, 'error');
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next instanceof Response ? next : Response.json(next);
  }
  return { calls, fetchImpl, env: { DEFTROUTER_API_KEY: 'test-value' } };
}

test('preview is local and invalid, clean or unconfirmed inputs cannot place an order', async () => {
  const api = { ...mock(), env: {} };
  assert.equal((await shot(preview, api)).prompt, prompt);
  await assert.rejects(shot(preview.map(x => x === 's2' ? 's1' : x), api), /dirty/);
  await assert.rejects(shot([...preview, '--yes'], api), /max-usd/);
  await assert.rejects(shot([...submit, '--max-usd', '10'], api), /once/);
  await assert.rejects(shot(submit, api), /DEFTROUTER_API_KEY/);
  assert.equal(api.calls.length, 0);
});

test('one confirmed order uses the exact quoted payload, preserving the shot prompt', media, async () => {
  const api = mock({ id: file }, quote, { id });
  const result = await shot(submit, api);
  assert.equal(result.quotedUsd, quote.usd);
  assert.equal(result.id, id);
  assert.equal(result.shot, 's2');
  assert.deepEqual(api.calls.map(([method, url]) => [method, url]), ['/uploads/images', '/videos/quote', '/videos']
    .map(part => ['POST', 'https://api.deftrouter.com/v1' + part]));
  assert.deepEqual(api.calls[0][2], fs.readFileSync(frame));
  assert.equal(api.calls[1][2], api.calls[2][2]);
  assert.deepEqual(JSON.parse(api.calls[2][2]), {
    model: quote.model, aspect_ratio: '9:16', duration: 7, resolution: '720p', generate_audio: false, prompt,
    frame_images: [{ type: 'image_url', frame_type: 'first_frame', image_url: { url: file } }],
  });
});

test('bad quotes block submission and a lost response never retries creation', media, async () => {
  for (const change of [{ usd: 1 }, { seconds: 8 }, { usd: null }]) {
    const api = mock({ id: file }, { ...quote, ...change });
    await assert.rejects(shot(submit, api), /No video submitted/);
    assert.equal(api.calls.length, 2);
  }
  const api = mock({ id: file }, quote, new Error('disconnect'));
  await assert.rejects(shot(submit, api), /Task Logs/);
  assert.equal(api.calls.length, 3);
});

test('recovery is read-only, including pending and rejected responses', async () => {
  const api = mock({ status: 'queued' }, { status: 'failed' }, { status: 'completed' }, new Response('bad'));
  assert.equal((await shot(resume, api)).status, 'queued');
  await assert.rejects(shot(resume, api), /did not complete/);
  await assert.rejects(shot(resume, api), /Expected MP4/);
  await assert.rejects(shot([...resume, '--yes'], api), /alone/);
  assert.ok(api.calls.every(([method]) => method === 'GET'));
  assert.equal(fs.existsSync(out), false);
});

test('completed recovery writes a labelled clip once, without trusting result URLs', media, async () => {
  const src = path.join(dir, 'black.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=320x180:d=0.2', '-c:v', 'libx264', src]);
  const api = mock({ status: 'completed', url: 'https://invalid.test' },
    new Response(fs.readFileSync(src), { headers: { 'Content-Type': 'video/mp4' } }));
  assert.equal((await shot(resume, api)).status, 'completed');
  await assert.rejects(shot(resume, api), /new output/);
  const url = 'https://api.deftrouter.com/v1/videos/' + id;
  assert.deepEqual(api.calls, [['GET', url, undefined], ['GET', url + '/content', undefined]]);
  const tags = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format_tags=comment', out], { encoding: 'utf8' });
  assert.match(tags, /AI-generated/);
  const pixels = execFileSync('ffmpeg', ['-v', 'error', '-i', out, '-frames:v', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', '-']);
  assert.ok(pixels.some(value => value > 200), 'white text is visible on the black frame');
});
