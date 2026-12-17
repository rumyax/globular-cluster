import { socket } from './socket.js';

const canvas = document.getElementById('cosmos');
const ctx = canvas.getContext('2d');
const half = { width: 0, height: 0 };
let dirty = true; // repaint only what has changed

const resize = () => {
    canvas.width = innerWidth;
    canvas.height = innerHeight;
    half.width = canvas.width / 2;
    half.height = canvas.height / 2;
    dirty = true;
};

resize();
addEventListener('resize', resize);
socket.init(() => dirty = true);

const xy = (x, y) => [
    (x - socket.data.display.x) * socket.data.display.scale + half.width,
    (y - socket.data.display.y) * socket.data.display.scale + half.height
];

const paint = () => {
    requestAnimationFrame(paint);
    if (!dirty) return;
    dirty = false;

    ctx.fillStyle = 'black';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const { colors, positions } = socket.data;
    const paths = new Map(); // one fill per color instead of one per star
    const count = Math.min(colors.length, positions.length / 2); // they differ for a moment after an import

    for (let i = 0; i < count; i++) {
        const [x, y] = xy(positions[2 * i], positions[2 * i + 1]);
        if (!paths.has(colors[i])) paths.set(colors[i], new Path2D());
        const path = paths.get(colors[i]);
        path.moveTo(x + 2, y);
        path.arc(x, y, 2, 0, Math.PI * 2);
    }

    for (const [color, path] of paths) {
        ctx.fillStyle = color;
        ctx.fill(path);
    }

    const cell = socket.data.display.cell * socket.data.display.scale;

    if (socket.data.display.grid && cell >= 2) { // a smaller cell means thousands of lines
        ctx.lineWidth = 1;

        ctx.beginPath();
        ctx.strokeStyle = 'rgba(0, 255, 0, 0.3)';

        for (let x = half.width; x < canvas.width; x += cell) {
            ctx.moveTo(x, 0);
            ctx.lineTo(x, canvas.height);
        }

        for (let x = half.width; x > 0; x -= cell) {
            ctx.moveTo(x, 0);
            ctx.lineTo(x, canvas.height);
        }

        for (let y = half.height; y < canvas.height; y += cell) {
            ctx.moveTo(0, y);
            ctx.lineTo(canvas.width, y);
        }

        for (let y = half.height; y > 0; y -= cell) {
            ctx.moveTo(0, y);
            ctx.lineTo(canvas.width, y);
        }

        ctx.stroke();

        ctx.beginPath();
        ctx.strokeStyle = 'rgba(0, 0, 255, 0.7)';
        const r = socket.data.meta.halfMassRadius * socket.data.display.scale;
        const center = socket.data.meta.densityCenter;
        ctx.arc(...xy(center.x, center.y), r, 0, Math.PI * 2);
        ctx.stroke();
    }
};

paint();
