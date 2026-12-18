import { socket } from './socket.js';
import { drawAnisotropy, drawDispersion, drawEscapes, drawPhase, drawProfile, drawRadii, drawSegregation, drawVirials } from './charts.js';

const method = 'PUT';
const headers = { 'Content-Type': 'application/json' };
const put = async body => {
    const response = await fetch('/api/cluster/display/', { method, headers, body: JSON.stringify(body) });
    if (!response.ok) alert('Invalid value');
    return response.ok;
};

const displayResponse = await fetch('/api/cluster/display/');
const display = await displayResponse.json();

const scaleInput = document.getElementById('scale-input');
const scaleButton = document.getElementById('scale-button');
const gridInput = document.getElementById('grid-input');
const gridButton = document.getElementById('grid-button');
const cellInput = document.getElementById('cell-input');
const cellButton = document.getElementById('cell-button');
const xInput = document.getElementById('x-input');
const xButton = document.getElementById('x-button');
const yInput = document.getElementById('y-input');
const yButton = document.getElementById('y-button');
const massInput = document.getElementById('mass-input');
const timeInput = document.getElementById('time-input');
const energyInput = document.getElementById('energy-input');
const importInput = document.getElementById('import-input');
const exportButton = document.getElementById('export-button');
const clusterButton = document.getElementById('cluster-button');
const collisionButton = document.getElementById('collision-button');
const profileCanvas = document.getElementById('profile-canvas');
const anisotropyCanvas = document.getElementById('anisotropy-canvas');
const dispersionCanvas = document.getElementById('dispersion-canvas');
const phaseCanvas = document.getElementById('phase-canvas');
const escapesCanvas = document.getElementById('escapes-canvas');
const escapeValues = document.getElementById('escape-values');
const radiiCanvas = document.getElementById('radii-canvas');
const radiusValues = document.getElementById('radius-values');
const segregationCanvas = document.getElementById('segregation-canvas');
const segregationValues = document.getElementById('segregation-values');
const virialsCanvas = document.getElementById('virials-canvas');
const virialValues = document.getElementById('virial-values');

scaleInput.value = display.scale;
scaleButton.onclick = async () => {
    const scale = Number(scaleInput.value);
    if (!await put({ scale })) return;
    display.scale = scale;
};

const gridInputValue = () => gridInput.value = display.grid ? 'E N A B L E D' : 'D I S A B L E D';
gridInputValue();
gridButton.onclick = async () => {
    const grid = !display.grid;
    if (!await put({ grid })) return;
    display.grid = grid;
    gridInputValue();
};

cellInput.value = display.cell;
cellButton.onclick = async () => {
    const cell = Number(cellInput.value);
    if (!await put({ cell })) return;
    display.cell = cell;
};

xInput.value = display.x;
xButton.onclick = async () => {
    const x = Number(xInput.value);
    if (!await put({ x })) return;
    display.x = x;
};

yInput.value = display.y;
yButton.onclick = async () => {
    const y = Number(yInput.value);
    if (!await put({ y })) return;
    display.y = y;
};

let profile = null; // the latest one, the server sends a new one once in 1000 steps
let radial = null; // the drawn one, a new one with every frame
const phaseScale = {}; // the axes of the phase diagram over the run
const drawPhaseNow = () => drawPhase(phaseCanvas, socket.data, phaseScale);

// under a chart the values of its lines at the start of the run -> now, from the inner line out; a span shows the one at its place in a point
const showValues = (row, history, text = (point, place) => Math.round(point[place])) => {
    for (const span of row.children) {
        const place = Number(span.dataset.place);
        span.textContent = history.length ? `${text(history[0], place)} -> ${text(history.at(-1), place)}` : '';
    }
};

const showAllValues = () => {
    const { meta, escapes, radii, segregation, virials } = socket.data;
    showValues(escapeValues, escapes, ([, count, escapedMass]) => `${count} / ${(100 * escapedMass / meta.mass).toFixed(1)}%`);
    showValues(radiusValues, radii); // 10%, 50%, 90%
    showValues(segregationValues, segregation); // masses 8–10, 4–7, 1–3
    showValues(virialValues, virials, ([, virial]) => virial.toFixed(2));
};

// the charts of the updates go over to new data in the time till the next update, at the frames of the phase diagram: no jumps, one update
// late; a leg runs from what is shown to the latest data, the time of the charts with it
const lerp = (a, b, k) => a + (b - a) * k;
const lerpCurve = (a, b, k) => a && b && a.length === b.length ? b.map((shell, s) => shell.map((v, i) => lerp(a[s][i], v, k))) : b;
let leg = null, shown = null, arrived = 0, colors = null; // the colors of the run shown: every reset and import sends new ones

// a history up to the time shown, its last point on the way to the next one; the escapes go by steps
const until = (history, time, smooth) => {
    const next = history.findIndex(([t]) => t > time);
    if (next < 1) return next ? history : history.slice(0, 1);
    const head = history.slice(0, next), a = history[next - 1], b = history[next], k = (time - a[0]) / (b[0] - a[0]);
    return smooth ? [...head, b.map((v, i) => i ? lerp(a[i], v, k) : time)] : head;
};

const drawUpdates = () => {
    const k = leg.duration ? Math.min(1, (performance.now() - leg.start) / leg.duration) : 1;
    const time = lerp(leg.from.time, leg.to.time, k), { meta, escapes, radii, segregation, virials } = socket.data, at = { ...meta, time };
    const profile = { start: lerpCurve(leg.from.profile.start, leg.to.profile.start, k), now: lerpCurve(leg.from.profile.now, leg.to.profile.now, k) };
    shown = { time, profile };
    drawProfile(profileCanvas, profile);
    drawAnisotropy(anisotropyCanvas, profile);
    drawDispersion(dispersionCanvas, profile);
    drawEscapes(escapesCanvas, until(escapes, time, false), at);
    drawRadii(radiiCanvas, until(radii, time, true), at);
    drawSegregation(segregationCanvas, until(segregation, time, true), at);
    drawVirials(virialsCanvas, until(virials, time, true), at);
    leg.done = k === 1;
};

// new data: a leg from what is shown to it, as long as the latest wait for data was; the first data of a run is shown right away
const arrive = () => {
    const now = performance.now(), { meta, radii } = socket.data, to = { time: radii.at(-1)?.[0] ?? meta.time, profile };
    leg = { from: shown ?? to, to, start: now, duration: arrived ? Math.min(20000, now - arrived) : 0 };
    arrived = now;
    drawUpdates();
};

// a new run: the charts and the numbers of the old one go at once, nothing goes over from it to the new one
const restart = () => {
    leg = shown = null;
    const nothing = { start: null, now: null };
    for (const [draw, canvas] of [[drawProfile, profileCanvas], [drawAnisotropy, anisotropyCanvas], [drawDispersion, dispersionCanvas]]) draw(canvas, nothing);
    for (const [draw, canvas] of [[drawEscapes, escapesCanvas], [drawRadii, radiiCanvas], [drawSegregation, segregationCanvas], [drawVirials, virialsCanvas]]) draw(canvas, [], socket.data.meta);
    for (const row of [escapeValues, radiusValues, segregationValues, virialValues]) for (const span of row.children) span.textContent = '';
};

socket.init(() => {
    const { mass, time, energy } = socket.data.meta;
    massInput.value = mass;
    timeInput.value = time;
    energyInput.value = `${energy < 0 ? '−' : '+'}${Math.abs(100 * energy).toFixed(4)}%`; // since the start of the run

    if (socket.data.colors !== colors) {
        colors = socket.data.colors;
        restart();
    }

    if (socket.data.radial !== radial) {
        radial = socket.data.radial;
        drawPhaseNow(); // every frame
        if (leg && !leg.done) drawUpdates(); // and the charts on their way to the latest data
    }

    if (socket.data.profile === profile) return;
    profile = socket.data.profile;
    arrive();
    showAllValues(); // the numbers under the charts are of the latest data at once
}, { radial: true }); // the stars of the phase diagram instead of their positions

new ResizeObserver(() => radial && drawPhaseNow()).observe(phaseCanvas);
for (const canvas of [profileCanvas, anisotropyCanvas, dispersionCanvas, escapesCanvas, radiiCanvas, segregationCanvas, virialsCanvas]) new ResizeObserver(() => leg && drawUpdates()).observe(canvas);

importInput.onchange = async e => {
    const formData = new FormData();
    formData.append('file', e.target.files[0]);
    const response = await fetch('/api/cluster/stars/', { method, body: formData });
    if (!response.ok) alert('Not a cluster export');
};

exportButton.onclick = () => window.location.href = '/api/cluster/stars/';

const reset = async mode => {
    const response = await fetch('/api/cluster/reset/', { method: 'POST', headers, body: JSON.stringify({ mode }) });
    if (!response.ok) alert(await response.json());
};

clusterButton.onclick = () => reset('cluster');
collisionButton.onclick = () => reset('collision');
