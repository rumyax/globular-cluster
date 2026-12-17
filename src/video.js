import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { parseArgs } from 'node:util';

// renders a recording of a run into a video with ffmpeg, in the axes of the screen: X to the right, Y down, the origin in the middle
const usage = 'npm run video -- <simulation-....jsonl> [--fps 30] [--width 1920] [--height 1080] [--scale pixels per unit] [--output video.mp4]';

const { values, positionals: [input] } = parseArgs({
    allowPositionals: true,
    options: {
        fps: { type: 'string', default: '30' },
        width: { type: 'string', default: '1920' },
        height: { type: 'string', default: '1080' },
        scale: { type: 'string' }, // by default the first frame shows almost all the stars
        output: { type: 'string' }
    }
});

const fps = Number(values.fps), width = Number(values.width), height = Number(values.height);
const even = value => Number.isInteger(value) && value > 0 && value % 2 === 0; // the video format needs even sides

if (!input || !(fps > 0) || !even(width) || !even(height) || (values.scale && !(Number(values.scale) > 0))) {
    console.error(usage);
    process.exit(1);
}

const output = values.output ?? input.replace(/\.jsonl$/, '') + '.mp4';
const lines = createInterface({ input: createReadStream(input), crlfDelay: Infinity })[Symbol.asyncIterator]();
const next = async () => (await lines.next()).value;
const rgb = color => color.match(/\d+/g)?.slice(0, 3).map(Number) ?? [255, 255, 255];

const { time, stepsPerFrame } = JSON.parse(await next());
await next(); // masses, the colors already show them
const colors = JSON.parse(await next()).map(rgb);
const first = await next();

if (first === undefined) {
    console.error(`${input} has no frames yet`);
    process.exit(1);
}

// a disc of radius 2 with a soft edge, as on the screen
const frame = Buffer.alloc(width * height * 3);

const draw = (x, y, [r, g, b]) => {
    for (let py = Math.floor(y - 2.5); py <= y + 2.5; py++) for (let px = Math.floor(x - 2.5); px <= x + 2.5; px++) {
        if (px < 0 || py < 0 || px >= width || py >= height) continue;
        const a = Math.min(1, 2.5 - Math.hypot(px + 0.5 - x, py + 0.5 - y));
        if (a <= 0) continue;
        const k = 3 * (py * width + px);
        frame[k] += (r - frame[k]) * a;
        frame[k + 1] += (g - frame[k + 1]) * a;
        frame[k + 2] += (b - frame[k + 2]) * a;
    }
};

const firstStars = JSON.parse(first);
const distances = firstStars.map(([[x, y]]) => Math.hypot(x, y)).sort((a, b) => a - b);
const scale = Number(values.scale ?? 0.45 * Math.min(width, height) / distances[Math.floor(0.95 * (distances.length - 1))]);

const ffmpeg = spawn('ffmpeg', [
    '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${width}x${height}`, '-r', String(fps), '-i', '-',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', output
], { stdio: ['pipe', 'inherit', 'inherit'] });

ffmpeg.on('error', error => {
    console.error(error.code === 'ENOENT' ? 'ffmpeg is not installed' : error);
    process.exit(1);
});

const send = () => new Promise((resolve, reject) => ffmpeg.stdin.write(frame, error => error ? reject(error) : resolve())); // the frame is reused after
let frames = 0;

for (let line = first; line !== undefined; line = await next()) {
    let stars;

    try {
        stars = JSON.parse(line);
    } catch {
        console.warn(`\nthe frame ${frames + 1} is cut off, the video ends before it`); // the run was stopped while writing it
        break;
    }

    frame.fill(0);
    stars.forEach(([[x, y]], i) => draw(x * scale + width / 2, y * scale + height / 2, colors[i])); // [[x, y, z], [vx, vy, vz]]
    await send();
    if (++frames % 100 === 0) process.stdout.write(`\r${frames} frames, step ${time + (frames - 1) * stepsPerFrame}`);
}

ffmpeg.stdin.end();
const [code] = await once(ffmpeg, 'close');
if (code) process.exit(code);
console.log(`\r${frames} frames → ${output}: ${(frames / fps).toFixed(1)} s, ${stepsPerFrame * fps} steps per second of video, scale ${scale.toPrecision(3)}`);
