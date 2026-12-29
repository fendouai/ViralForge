// One explicitly selected VFML shot. Never submit again to recover an accepted job.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { parseArgs } from 'node:util';

const MODEL = 'seedance-2.0-fast';
const taskId = /^task_[a-zA-Z0-9]{32}$/;
const label = 'drawtext=text=AI-generated:fontsize=22:fontcolor=white:box=1:boxcolor=black@0.75:x=16:y=16';

function render(input, output) {
  // Check the actual filter, font and encoder before spending on a new job.
  const source = input ? ['-i', input] : ['-f', 'lavfi', '-i', 'color=s=320x180:d=0.1'];
  const result = spawnSync('ffmpeg', [
    '-nostdin', '-n', '-v', 'error', ...source, '-map', '0:v:0', '-map_metadata', '-1',
    '-vf', label, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-metadata', 'comment=AI-generated',
    ...(output ? [output] : ['-f', 'null', '-']),
  ], {
    timeout: 120000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, FONTCONFIG_FILE: process.env.FONTCONFIG_FILE },
  });
  if (result.status !== 0) throw new Error('Cannot label video. Check FFmpeg with drawtext, a font and libx264.');
}

async function retrieve(id, out, request, json) {
  if (!taskId.test(id) || !out?.toLowerCase().endsWith('.mp4')) {
    throw new Error('Use --resume task_... --out <file.mp4>.');
  }
  if (fs.existsSync(out)) throw new Error('Choose a new output file.');
  const endpoint = '/videos/' + id;
  const status = (await json(endpoint))?.status;
  if (['queued', 'in_progress'].includes(status)) return { status, id, retry: 'Run the same --resume command later.' };
  if (status !== 'completed') throw new Error('Task did not complete. Check Task Logs.');
  const response = await request(endpoint + '/content');
  if (!response.body || response.headers.get('content-type')?.split(';')[0] !== 'video/mp4') {
    throw new Error('Expected MP4 content.');
  }
  const dir = fs.mkdtempSync(path.join(path.dirname(out), '.vf-shot-'));
  try {
    const source = path.join(dir, 'source.mp4');
    const clip = path.join(dir, 'labelled.mp4');
    await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(source, { mode: 0o600 }));
    render(source, clip);
    fs.linkSync(clip, out);
    return { status, id, out, aiDisclosure: true };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function shot(args, { env = process.env, fetchImpl = fetch } = {}) {
  const string = { type: 'string' };
  const { values, positionals, tokens } = parseArgs({ args, allowPositionals: true, tokens: true, options: {
    id: string, frame: string, seconds: string, 'max-usd': string,
    yes: { type: 'boolean' }, resume: string, out: string,
  } });
  if (tokens.filter(token => token.kind === 'option').length !== Object.keys(values).length) {
    throw new Error('Pass each option once.');
  }
  const { id, frame, seconds, yes, resume, out } = values;
  async function request(endpoint, body) {
    const key = env.DEFTROUTER_API_KEY?.trim();
    if (!key) throw new Error('Set DEFTROUTER_API_KEY in the CLI environment.');
    const headers = { Authorization: 'Bearer ' + key };
    if (body) headers['Content-Type'] = typeof body === 'string' ? 'application/json' : 'application/octet-stream';
    const response = await fetchImpl('https://api.deftrouter.com/v1' + endpoint, {
      method: body ? 'POST' : 'GET', headers, body, redirect: 'error', signal: AbortSignal.timeout(120000),
    });
    if (!response.ok) throw new Error('Deftrouter HTTP ' + response.status);
    return response;
  }
  const json = async (...params) => {
    const response = await request(...params);
    return response.json().catch(() => { throw new Error('Expected a JSON response from Deftrouter.'); });
  };
  if (resume !== undefined || out !== undefined) {
    if (positionals.length || Object.keys(values).some(k => !['resume', 'out'].includes(k))) {
      throw new Error('Use --resume and --out alone. This only retrieves an existing task.');
    }
    return retrieve(resume, out, request, json);
  }

  const duration = Number(seconds);
  if (positionals.length !== 1 || !id || !frame || !Number.isInteger(duration) || duration < 4 || duration > 15) {
    throw new Error('Expected shot <project.json> --id <shot> --frame <image> --seconds <4–15>.');
  }
  let project;
  try {
    project = JSON.parse(fs.readFileSync(positionals[0], 'utf8'));
  } catch {
    throw new Error('Cannot read VFML project JSON.');
  }
  const matches = Array.isArray(project?.shots) ? project.shots.filter(s => s?.id === id) : [];
  if (project?.version !== '0.1' || project.meta?.ratio !== '9:16' || project.meta.aiDisclosure !== true ||
      matches.length !== 1 || matches[0].dirty !== true || typeof matches[0].visual !== 'string' || !matches[0].visual.trim()) {
    throw new Error('Select one dirty shot with a visual prompt in a 9:16 VFML 0.1 project with AI disclosure.');
  }
  const plan = { shot: id, provider: 'deftrouter', model: MODEL, duration, resolution: '720p', aspect_ratio: '9:16' };
  if (!yes) return { status: 'preview', ...plan, prompt: matches[0].visual, frame, generate_audio: false };
  const max = Number(values['max-usd']);
  if (!Number.isFinite(max) || max <= 0) throw new Error('A positive --max-usd quote limit is required with --yes.');
  if (!env.DEFTROUTER_API_KEY?.trim()) throw new Error('Set DEFTROUTER_API_KEY in the CLI environment.');
  const bytes = fs.readFileSync(frame);
  if (!bytes.length) throw new Error('Empty first frame.');
  render();
  const file = (await json('/uploads/images', bytes))?.id;
  if (typeof file !== 'string' || !/^file_[a-zA-Z0-9]+$/.test(file)) throw new Error('Missing first-frame upload ID.');
  const body = JSON.stringify({
    model: MODEL, prompt: matches[0].visual, duration, resolution: plan.resolution, aspect_ratio: plan.aspect_ratio,
    generate_audio: false, frame_images: [{ type: 'image_url', frame_type: 'first_frame', image_url: { url: file } }],
  });
  const quote = await json('/videos/quote', body);
  if (quote?.model !== MODEL || quote.seconds !== duration || !Number.isFinite(quote.usd) || quote.usd <= 0) {
    throw new Error('Invalid quote. No video submitted.');
  }
  if (quote.usd > max) throw new Error('Quote of $' + quote.usd + ' exceeds --max-usd. No video submitted.');
  try {
    const task = (await json('/videos', body))?.id;
    if (typeof task !== 'string' || !taskId.test(task)) throw new Error();
    return { status: 'submitted', ...plan, quotedUsd: quote.usd, id: task };
  } catch {
    throw new Error('Submission unconfirmed. Check Task Logs before retrying to avoid a second charge.');
  }
}
