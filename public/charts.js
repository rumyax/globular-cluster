// charts of the admin page: the stars of mass 2, 6 and 10, the grid of the main page and the values along the axes in a brighter green of it, bold monospace letters
const color = { red: 'rgb(255, 50, 0)', yellow: 'rgb(255, 255, 50)', white: 'rgb(255, 255, 255)', grid: 'rgba(0, 255, 0, 0.3)', tick: 'rgba(0, 255, 0, 0.7)', text: 'rgb(255, 255, 255)' };
const font = size => `bold ${size}px 'Courier New', Courier, monospace`;
const snap = v => Math.round(v) + 0.5; // a line of 1 pixel falls on whole pixels

// the grid into the path: the edges of the box as one frame, the lines of the values only inside it; a pixel of two lines of a stroke
// gets the color twice, so a line on an edge would stand out brighter
const frame = (ctx, box) => {
    const [left, right, top, bottom] = [box.left, box.right, box.top, box.bottom].map(snap);
    ctx.moveTo(left, top);
    ctx.lineTo(right, top);
    ctx.lineTo(right, bottom);
    ctx.lineTo(left, bottom);
    ctx.closePath();
};

const vertical = (ctx, box, x) => {
    if (x <= snap(box.left) || x >= snap(box.right)) return;
    ctx.moveTo(x, box.top);
    ctx.lineTo(x, box.bottom);
};

const horizontal = (ctx, box, y) => {
    if (y <= snap(box.top) || y >= snap(box.bottom)) return;
    ctx.moveTo(box.left, y);
    ctx.lineTo(box.right, y);
};

// a crisp canvas of its size on the page, every state of the drawing reset
const surface = (canvas, right = 24) => {
    const ratio = devicePixelRatio, width = canvas.clientWidth, height = canvas.clientHeight;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    return { ctx, width, height, box: { left: 72, right: width - right, top: 34, bottom: height - 30 } };
};

// the wide charts stand one under another with the same box, room on the right for the names of the lines
const wide = canvas => surface(canvas, 72);

// over the middle of the chart what it shows: the value up it against the one along it, spaced like the buttons
const heading = (ctx, box, y, x) => {
    ctx.font = font(16);
    ctx.fillStyle = color.text;
    ctx.textAlign = 'center';
    ctx.fillText(`${y}  /  ${x}`, (box.left + box.right) / 2, 18);
};

const line = (ctx, points, stroke) => {
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = stroke;
    ctx.beginPath();
    points.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
    ctx.stroke();
};

// the points of data are stars of the main page
const dots = (ctx, points, fill) => {
    ctx.fillStyle = fill;

    for (const [x, y] of points) {
        ctx.beginPath();
        ctx.arc(x, y, 2, 0, Math.PI * 2);
        ctx.fill();
    }
};

// a round step for about `count` lines of the grid over the span: 1, 2 or 5 times a power of 10
const step = (span, count) => {
    const raw = span / count, power = 10 ** Math.floor(Math.log10(raw));
    return [1, 2, 5, 10].map(k => k * power).find(s => s >= raw);
};

// the time of the run from its start up to now, the edges of the box: adds to the path of the grid, gives back the x of a time
const timeline = (ctx, box, first, last) => {
    const px = t => box.left + (t - first) / (last - first) * (box.right - box.left), dt = step(last - first, 6);
    ctx.textAlign = 'center';

    for (let t = Math.ceil(first / dt) * dt; t <= last; t += dt) {
        const x = snap(px(t));
        vertical(ctx, box, x);
        ctx.fillText(String(t), x, box.bottom + 20);
    }

    return px;
};

// whole decades around the logarithms of the data
const decades = logs => [Math.floor(Math.min(...logs)), Math.ceil(Math.max(...logs))];

// 10 to the power k, the exponent smaller and raised
const power = (ctx, k, x, y, align) => {
    const exponent = String(k).replace('-', '−');
    ctx.font = font(14);
    ctx.textAlign = 'left';
    const base = ctx.measureText('10').width;
    ctx.font = font(10);
    const total = base + ctx.measureText(exponent).width, left = align === 'right' ? x - total : x - total / 2;
    ctx.fillText(exponent, left + base, y - 6);
    ctx.font = font(14);
    ctx.fillText('10', left, y);
};

// the lines of the distance on a log scale into the path of the grid, the x of a distance back
const distances = (ctx, box, x0, x1) => {
    const px = r => box.left + (Math.log10(r) - x0) / Math.max(1, x1 - x0) * (box.right - box.left);

    for (let k = x0; k <= x1; k++) {
        const x = snap(px(10 ** k));
        vertical(ctx, box, x);
        power(ctx, k, x, box.bottom + 20, 'center');
    }

    return px;
};

// the names of the start and now in the upper right corner, densities fall with distance and it is free; read down they say start now,
// the space after the start sets the letters of the now into its gaps
const legend = (ctx, box) => {
    ctx.font = font(14);
    ctx.textAlign = 'right';

    [['S T A R T ', color.red], ['N O W', color.yellow]].forEach(([label, fill], i) => {
        ctx.fillStyle = fill;
        ctx.fillText(label, box.right - 8, box.top + 22 + 18 * i);
    });
};

// distance from the density center against density, both on log scales
export const drawProfile = (canvas, { start, now }) => {
    const { ctx, box } = surface(canvas);
    const visible = points => (points ?? []).filter(([r, rho]) => r > 0 && rho > 0 && Number.isFinite(rho));
    const curves = [[visible(start), color.red], [visible(now), color.yellow]]; // the start below
    const all = curves.flatMap(([points]) => points);
    if (!all.length) return;
    const [x0, x1] = decades(all.map(([r]) => Math.log10(r))), [y0, y1] = decades(all.map(([, rho]) => Math.log10(rho)));
    const py = rho => box.bottom - (Math.log10(rho) - y0) / Math.max(1, y1 - y0) * (box.bottom - box.top);

    ctx.lineWidth = 1;
    ctx.strokeStyle = color.grid;
    ctx.fillStyle = color.tick;
    ctx.beginPath();
    const px = distances(ctx, box, x0, x1);

    for (let k = y0; k <= y1; k++) {
        const y = snap(py(10 ** k));
        horizontal(ctx, box, y);
        power(ctx, k, box.left - 8, y + 5, 'right');
    }

    frame(ctx, box);
    ctx.stroke();
    heading(ctx, box, 'D E N S I T Y', 'D I S T A N C E');

    for (const [points, fill] of curves) {
        const at = points.map(([r, rho]) => [px(r), py(rho)]);
        line(ctx, at, fill);
        dots(ctx, at, fill);
    }

    legend(ctx, box);
};

// a value of the velocities of the bound stars against the distance from the density center on a log scale, at the start of the run and now;
// range: from the values the bottom, the top and the step of the grid
const drawVelocities = (canvas, { start, now }, place, title, range) => {
    const { ctx, box } = surface(canvas);
    const curves = [[start ?? [], color.red], [now ?? [], color.yellow]], all = curves.flatMap(([points]) => points);
    if (!all.length) return;
    const [x0, x1] = decades(all.map(([r]) => Math.log10(r))), [bottom, top, dv] = range(all.map(point => point[place]));
    const digits = Math.max(0, -Math.floor(Math.log10(dv) + 1e-9));
    const py = v => box.bottom - (v - bottom) / (top - bottom) * (box.bottom - box.top);

    ctx.lineWidth = 1;
    ctx.strokeStyle = color.grid;
    ctx.fillStyle = color.tick;
    ctx.beginPath();
    const px = distances(ctx, box, x0, x1);
    ctx.font = font(14);
    ctx.textAlign = 'right';

    for (let k = Math.round(bottom / dv); k * dv <= top + dv * 1e-9; k++) {
        const y = snap(py(k * dv));
        horizontal(ctx, box, y);
        ctx.fillText((k * dv).toFixed(digits).replace('-', '−'), box.left - 8, y + 5);
    }

    frame(ctx, box);
    ctx.stroke();
    heading(ctx, box, title, 'D I S T A N C E');

    for (const [points, fill] of curves) {
        const at = points.map(point => [px(point[0]), py(point[place])]);
        line(ctx, at, fill);
        dots(ctx, at, fill);
    }
};

// the shape of the orbits: 0 for random directions, toward 1 for orbits in and out along the radius, below 0 for orbits around the center;
// it grows outward as the halo fills with stars thrown out of the core
export const drawAnisotropy = (canvas, profile) =>
    drawVelocities(canvas, profile, 3, 'A N I S O T R O P Y', values => [Math.min(-1, Math.floor(Math.min(...values) / 0.5) * 0.5), 1, 0.5]);

// the spread of the speeds about the common motion, in distance per step: it falls outward as the density does
export const drawDispersion = (canvas, profile) => drawVelocities(canvas, profile, 2, 'D I S P E R S I O N', values => {
    const most = Math.max(...values, 1e-9), dv = step(most, 8);
    return [0, Math.ceil(most / dv - 1e-9) * dv, dv];
});

// share of the mass of the escaped stars against time, from the start of the run up to now
export const drawEscapes = (canvas, escapes, { time, mass }) => {
    const { ctx, box } = wide(canvas);
    if (!escapes.length) return;
    const first = escapes[0][0], last = Math.max(time, escapes.at(-1)[0], first + 1);
    const shares = escapes.map(([t, , m]) => [t, 100 * m / mass]);
    const top = [1, 2, 5, 10, 20, 50, 100].find(p => p >= 1.1 * Math.max(...shares.map(([, share]) => share))) ?? 100;
    const py = share => box.bottom - share / top * (box.bottom - box.top);

    ctx.lineWidth = 1;
    ctx.strokeStyle = color.grid;
    ctx.fillStyle = color.tick;
    ctx.font = font(14);
    ctx.textAlign = 'right';
    ctx.beginPath();
    const dp = step(top, 5);

    for (let k = 0; k * dp <= top * (1 + 1e-9); k++) {
        const y = snap(py(k * dp));
        horizontal(ctx, box, y);
        ctx.fillText(`${+(k * dp).toFixed(1)}%`, box.left - 8, y + 5);
    }

    const px = timeline(ctx, box, first, last);
    frame(ctx, box);
    ctx.stroke();
    heading(ctx, box, 'E S C A P E', 'T I M E');

    // flat until the next change, then a step, and on up to now; the light red stars are the ones to escape
    const changes = shares.map(([t, share]) => [px(t), py(share)]);
    const steps = changes.flatMap(([x, y], i) => i ? [[x, changes[i - 1][1]], [x, y]] : [[x, y]]);
    line(ctx, [...steps, [px(last), changes.at(-1)[1]]], color.red);
    dots(ctx, changes, color.red);
};

// radii against time on a log scale: the same share of a change looks the same on every line; the names by the ends of the lines
// series: [name, color, the place of the value in a point] from the top down, as the lines usually go
const drawLog = (canvas, history, { time }, series, title) => {
    const { ctx, box } = wide(canvas);
    const drawn = series.filter(([, , k]) => history.some(point => point[k] > 0)); // a radius is 0 while none of its stars is bound
    const values = drawn.flatMap(([, , k]) => history.map(point => point[k]).filter(r => r > 0));
    if (!values.length) return;
    const first = history[0][0], last = Math.max(time, history.at(-1)[0], first + 1), lo = Math.min(...values), hi = Math.max(...values);

    // round radii around the data: 1, 2 and 5 times the powers of 10, or the powers alone if those would crowd
    const scale = mantissas => {
        const round = [];
        for (let k = Math.floor(Math.log10(lo)) - 1; k <= Math.ceil(Math.log10(hi)) + 1; k++) round.push(...mantissas.map(m => +(m * 10 ** k).toPrecision(1)));
        const bottom = round.findLast(r => r <= lo), top = round.find(r => r >= hi && r > bottom);
        return { bottom, top, grid: round.filter(r => r >= bottom && r <= top) };
    };

    let axis = scale([1, 2, 5]);
    if ((box.bottom - box.top) / Math.log10(axis.top / axis.bottom) < 60) axis = scale([1]);
    const { bottom, top, grid } = axis;
    const py = r => box.bottom - Math.log10(r / bottom) / Math.log10(top / bottom) * (box.bottom - box.top);

    ctx.lineWidth = 1;
    ctx.strokeStyle = color.grid;
    ctx.fillStyle = color.tick;
    ctx.font = font(14);
    ctx.textAlign = 'right';
    ctx.beginPath();

    for (const r of grid) {
        const y = snap(py(r));
        horizontal(ctx, box, y);
        ctx.fillText(String(r), box.left - 8, y + 5);
    }

    const px = timeline(ctx, box, first, last);
    frame(ctx, box);
    ctx.stroke();
    heading(ctx, box, title, 'T I M E');

    for (const [, fill, k] of drawn) {
        const at = history.filter(point => point[k] > 0).map(point => [px(point[0]), py(point[k])]);
        line(ctx, at, fill);
        dots(ctx, at, fill);
    }

    // the names by the ends of the lines, from the top down far enough apart to read, the lowest one not under the box
    const names = drawn.map(([name, fill, k]) => ({ name, fill, y: py(history.findLast(point => point[k] > 0)[k]) })).sort((a, b) => a.y - b.y);
    names.forEach((name, i) => i && (name.y = Math.max(name.y, names[i - 1].y + 16)));
    const lift = Math.max(0, names.at(-1).y - box.bottom);
    ctx.font = font(14);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    for (const { name, fill, y } of names) {
        ctx.fillStyle = fill;
        ctx.fillText(name, box.right + 8, y - lift);
    }
};

// the Lagrangian radii with 90%, 50% and 10% of the bound mass within: the light red stars live out at the edge, the heavy white ones inside
export const drawRadii = (canvas, radii, meta) =>
    drawLog(canvas, radii, meta, [['9 0 %', color.red, 3], ['5 0 %', color.yellow, 2], ['1 0 %', color.white, 1]], 'R A D I U S');

// the half-mass radii of the stars of masses 1–3, 4–7 and 8–10 in their colors (the groups of src/worker.js): the heavy ones sink, the light ones rise
export const drawSegregation = (canvas, segregation, meta) =>
    drawLog(canvas, segregation, meta, [['1 - 3', color.red, 1], ['4 - 7', color.yellow, 2], ['8 - 1 0', color.white, 3]], 'H M R');

// the virial ratio of the bound stars against time, 1 in equilibrium, the mean of 10 updates; the thin line through a point is the least and the most
// of the raw ones since the point before
export const drawVirials = (canvas, virials, { time }) => {
    const { ctx, box } = wide(canvas);
    if (!virials.length) return;
    const first = virials[0][0], last = Math.max(time, virials.at(-1)[0], first + 1);

    // round values around the data, 0.8 to 1.2 at the least: the jitter of equilibrium looks as small as it is
    const lo = Math.min(0.8, ...virials.map(([, , least]) => least)), hi = Math.max(1.2, ...virials.map(([, , , most]) => most));
    const dv = step(hi - lo, 6), bottom = Math.floor(lo / dv + 1e-9) * dv, top = Math.ceil(hi / dv - 1e-9) * dv;
    const digits = Math.max(0, -Math.floor(Math.log10(dv) + 1e-9));
    const py = v => box.bottom - (v - bottom) / (top - bottom) * (box.bottom - box.top);

    ctx.lineWidth = 1;
    ctx.strokeStyle = color.grid;
    ctx.fillStyle = color.tick;
    ctx.font = font(14);
    ctx.textAlign = 'right';
    ctx.beginPath();

    for (let k = Math.round(bottom / dv); k * dv <= top + dv * 1e-9; k++) {
        const y = snap(py(k * dv));
        horizontal(ctx, box, y);
        ctx.fillText((k * dv).toFixed(digits), box.left - 8, y + 5);
    }

    const px = timeline(ctx, box, first, last);
    frame(ctx, box);
    ctx.stroke();
    heading(ctx, box, 'V I R I A L', 'T I M E');

    // the ranges under the line and its points; the yellow stars are the middle ones
    ctx.strokeStyle = color.yellow;
    ctx.beginPath();

    for (const [t, , least, most] of virials) {
        const x = snap(px(t));
        ctx.moveTo(x, py(most));
        ctx.lineTo(x, py(least));
    }

    ctx.stroke();
    const at = virials.map(([t, v]) => [px(t), py(v)]);
    line(ctx, at, color.yellow);
    dots(ctx, at, color.yellow);
};

// every star on the plane of its distance from the density center on a log scale and its velocity along it, + outward, in its color;
// the escaped ones are rings; the axes only grow over a run (scale keeps them), so they do not jump from frame to frame
export const drawPhase = (canvas, { radial, colors, escapedStars }, scale) => {
    const { ctx, box } = wide(canvas), count = radial.length / 2;
    if (!count || colors.length !== count) return; // the frames of a new run ahead of its colors
    if (scale.colors !== colors) Object.assign(scale, { colors, x0: Infinity, x1: -Infinity, top: 0, dv: 1 });
    const far = [];
    let fastest = 0;

    for (let i = 0; i < count; i++) {
        far.push(radial[2 * i]);
        fastest = Math.max(fastest, Math.abs(radial[2 * i + 1]));
    }

    // a few of the very closest stars and of the farthest ones may sit on the edges of the axis, 1% of the stars at most and 10 at most
    // on each side: one star right in the center or flown far away would stretch it by a decade, a squeezed cloud for a lone dot
    far.sort((a, b) => a - b);
    const few = Math.min(10, Math.floor(0.01 * count));
    scale.x0 = Math.min(scale.x0, Math.floor(Math.log10(Math.max(1, far[few]))));
    scale.x1 = Math.max(scale.x1, Math.ceil(Math.log10(Math.max(1, far[count - 1 - few]))), scale.x0 + 1);
    // the velocity both ways up to a line of the grid, as on the other charts
    const need = Math.max(fastest, 0.5), dvNeeded = step(2 * need, 6), topNeeded = Math.ceil(need / dvNeeded - 1e-9) * dvNeeded;
    if (topNeeded > scale.top) Object.assign(scale, { top: topNeeded, dv: dvNeeded });
    const { x0, x1, top, dv } = scale, digits = Math.max(0, -Math.floor(Math.log10(dv) + 1e-9));
    const py = v => box.bottom - (v + top) / (2 * top) * (box.bottom - box.top);

    ctx.lineWidth = 1;
    ctx.strokeStyle = color.grid;
    ctx.fillStyle = color.tick;
    ctx.beginPath();
    const px = distances(ctx, box, x0, x1);
    ctx.font = font(14);
    ctx.textAlign = 'right';

    for (let k = Math.ceil(-top / dv - 1e-9); k * dv <= top + dv * 1e-9; k++) {
        const y = snap(py(k * dv));
        horizontal(ctx, box, y);
        ctx.fillText((k * dv).toFixed(digits).replace('-', '−'), box.left - 8, y + 5);
    }

    frame(ctx, box);
    ctx.stroke();
    heading(ctx, box, 'R A D I A L   V E L O C I T Y', 'D I S T A N C E');
    const escaped = new Uint8Array(count);
    for (const i of escapedStars) escaped[i] = 1;
    ctx.lineWidth = 1;

    for (let i = 0; i < count; i++) {
        ctx.beginPath();
        ctx.arc(Math.min(box.right, Math.max(box.left, px(radial[2 * i]))), py(radial[2 * i + 1]), escaped[i] ? 2.2 : 1.5, 0, Math.PI * 2);

        if (escaped[i]) {
            ctx.strokeStyle = colors[i];
            ctx.stroke();
        } else {
            ctx.fillStyle = colors[i];
            ctx.fill();
        }
    }
};
