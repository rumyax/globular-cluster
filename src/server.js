import express from 'express';
import multer from 'multer';
import { config } from 'dotenv';
import { WebSocketServer } from 'ws';
import { Cluster } from './cluster.js';

config({ path: './data/server.env' });
const { PORT } = process.env;
const cluster = new Cluster();
const fps = 30; // frames sent to the viewers, independent of the simulation speed
const app = express();
app.use(express.json());
app.use(express.static('./public/'));
app.get('/api/cluster/stars/', async (_req, res) => {
    res.setHeader('Content-Disposition', 'attachment; filename="cluster.json"');
    res.setHeader('Content-Type', 'application/json');
    res.status(200).send(JSON.stringify(await cluster.state(), null, 4));
});

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 64 * 1024 * 1024 } });
const isObject = value => typeof value === 'object' && value !== null;
const isVector = vector => isObject(vector) && ['x', 'y', 'z'].every(axis => Number.isFinite(vector[axis]));

const isStar = star => isObject(star) && Number.isFinite(star.mass) && star.mass > 0 &&
    typeof star.color === 'string' && isVector(star.position) && isVector(star.velocity);

const isState = state => isObject(state) && Number.isSafeInteger(state.time) && state.time >= 0 &&
    Number.isFinite(state.softening) && state.softening > 0 && Array.isArray(state.stars) && state.stars.length > 0 && state.stars.every(isStar);

app.put('/api/cluster/stars/', upload.single('file'), async (req, res) => {
    let state;

    try {
        state = JSON.parse(req.file.buffer.toString('utf8'));
    } catch {
        return res.status(400).json(false);
    }

    if (!isState(state)) return res.status(400).json(false);
    const { time, softening, stars } = state;
    await cluster.load({ time, softening, stars });
    sendColors();
    return res.status(200).json(true);
});

// a fresh cluster or a collision of data/conf.json; a wrong file is reported back as is
app.post('/api/cluster/reset/', async (req, res) => {
    const { mode } = req.body ?? {};
    if (mode !== 'cluster' && mode !== 'collision') return res.status(400).json('mode is cluster or collision');

    try {
        await cluster.reset(mode);
    } catch (error) {
        return res.status(400).json(error.message);
    }

    sendColors();
    return res.status(200).json(true);
});

const displayChecks = {
    scale: value => Number.isFinite(value) && value > 0,
    cell: value => Number.isFinite(value) && value >= 0,
    x: Number.isFinite,
    y: Number.isFinite,
    grid: value => typeof value === 'boolean'
};

app.get('/api/cluster/display/', (_req, res) => res.status(200).json(cluster.display));
app.put('/api/cluster/display/', (req, res) => {
    const valid = Object.entries(req.body ?? {}).every(([key, value]) => Object.hasOwn(displayChecks, key) && displayChecks[key](value));
    if (!valid) return res.status(400).json(false);
    cluster.display = { ...cluster.display, ...req.body };
    return res.status(200).json(true);
});

const server = app.listen(PORT, () => console.log(`Server is up and listening on port ${PORT}...`));
const socketServer = new WebSocketServer({ server });

// a new run has other stars
const sendColors = () => {
    const colors = JSON.stringify({ colors: cluster.colors });
    for (const socket of socketServer.clients) socket.send(colors);
};
socketServer.on('connection', socket => {
    socket.on('error', console.error); // without a listener a malformed frame from a client crashes the server
    socket.send(JSON.stringify({ meta: cluster.meta, display: cluster.display, colors: cluster.colors }));
});

let sending = false;

setInterval(async () => {
    if (sending || !socketServer.clients.size) return;
    sending = true;

    try {
        const { meta, positions } = await cluster.frame();
        const json = JSON.stringify({ meta, display: cluster.display });

        for (const socket of socketServer.clients) {
            if (socket.bufferedAmount > 4 * positions.byteLength) continue; // a slow viewer skips frames instead of piling them up
            socket.send(json);
            socket.send(positions);
        }
    } finally {
        sending = false;
    }
}, 1000 / fps);
