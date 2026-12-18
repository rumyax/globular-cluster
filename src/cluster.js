import { createWriteStream, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import { calc } from './calc.js';
import { collide, generate } from './model.js';
import { controlSize, partialSize, slot, stateSize, views } from './shared.js';

const neighbors = 30; // stars in a local density estimate
const paramsEvery = 1000; // steps between updates of the density center and the half-mass radius
const samples = 100; // a history over the run keeps at most this many points, evenly over it
const averaged = 10; // the profiles by distance and the lines over time are the means of this many updates: the core calms down 3 to 5 times
const round = (value, digits) => Math.round(value * 10 ** digits) / 10 ** digits; // a recording keeps a position to a tenth, far below a pixel, and a velocity (~1 per step) to 4 digits
const positive = value => Number.isFinite(value) && value > 0;
const whole = value => Number.isSafeInteger(value) && value > 0;

// data/conf.json, read anew at every reset, so it can be edited while the server runs [[ G = 1 ]] :: [[ dt = 1 ]]
const settings = () => {
    const conf = JSON.parse(readFileSync(new URL('../data/conf.json', import.meta.url), 'utf8'));
    const { capacity, radius = 10000, softening, segregation = 0.35, threads = Math.max(1, availableParallelism() - 1), simulationsPath = './simulations/', stepsPerFrame = 100, collision } = conf;
    if (!whole(capacity)) throw new Error('capacity must be a positive integer');
    if (!positive(radius)) throw new Error('radius must be positive');
    if (softening !== undefined && !Object.hasOwn(conf, 'radius')) throw new Error('softening is a distance in the units of radius: set radius too');
    if (softening !== undefined && !positive(softening)) throw new Error('softening must be positive');
    if (!Number.isFinite(segregation)) throw new Error('segregation must be a number');
    if (!whole(threads)) throw new Error('threads must be a positive integer');
    if (typeof simulationsPath !== 'string' || !simulationsPath) throw new Error('simulationsPath must be a path');
    if (!whole(stepsPerFrame)) throw new Error('stepsPerFrame must be a positive integer');
    return { capacity, radius, softening, segregation, threads, simulationsPath, stepsPerFrame, collision };
};

// softening: gravity of stars closer than this is smoothed out (src/kernel.js), it slows down relaxation and keeps the core from collapsing into a clump
const fresh = {
    cluster: ({ capacity, radius, softening = radius / 12, segregation }) =>
        ({ time: 0, softening, stars: generate({ capacity, radius, softening, segregation }) }),

    // the second cluster is as big as the first unless set; one softening for all the stars, by the smaller cluster
    collision: ({ capacity, radius, softening, segregation, collision }) => {
        if (!collision) throw new Error('collision is not set');
        const second = { capacity, radius, ...collision };
        if (!whole(second.capacity)) throw new Error('collision capacity must be a positive integer');
        if (!positive(second.radius)) throw new Error('collision radius must be positive');
        if (![second.distance, second.gap, second.velocity].every(Number.isFinite)) throw new Error('collision needs distance, gap and velocity');
        softening ??= Math.min(radius, second.radius) / 12;
        const stars = collide(generate({ capacity, radius, softening, segregation }), generate({ ...second, softening, segregation }), second);
        return { time: 0, softening, stars };
    }
};

const nothing = [Infinity, -Infinity]; // the least and the most of no values
const widen = ([least, most], [low, high]) => [Math.min(least, low), Math.max(most, high)];

// profiles of the same shells averaged shell by shell, the ones of as many shells as the latest
const mean = profiles => {
    const alike = profiles.filter(profile => profile.length === profiles.at(-1).length);
    return profiles.at(-1).map((shell, s) => shell.map((_, k) => alike.reduce((sum, profile) => sum + profile[s][k], 0) / alike.length));
};

// each of the values as the mean of its latest ones: a short peak gets lower and a little later, the noise of the core a lot smaller
const smoother = () => {
    let latest = [];

    return values => {
        latest = [...latest, values].slice(-averaged);
        return values.map((_, k) => latest.reduce((sum, row) => sum + row[k], 0) / latest.length);
    };
};

// values over the run, evenly and few however long it is: once there are too many points, every other one goes and the step doubles;
// a `ranged` history of one value keeps in a point also the least and the most of it since the point before, so a short peak is not lost:
// of the value shown and of the raw ones behind it given after it
class History {
    points = []; // [time, ...values] or [time, value, least, most]: the even ones and the latest, a new array on every update
    #even = []; // the start of the run and then every #every steps
    #every = paramsEvery;
    #ranged;
    #since = nothing; // the least and the most since the last even point

    constructor({ ranged = false } = {}) {
        this.#ranged = ranged;
    }

    add = (time, ...values) => {
        const since = this.#ranged ? widen(this.#since, [Math.min(...values), Math.max(...values)]) : nothing;
        const point = this.#ranged ? [time, values[0], ...since] : [time, ...values];
        const even = !this.#even.length || time % this.#every === 0;
        this.#since = even ? nothing : since;
        if (even) this.#even.push(point);
        if (this.#even.length > samples) this.#thin();
        this.points = this.#even.at(-1)[0] === time ? [...this.#even] : [...this.#even, point];
    };

    #thin = () => {
        this.#every *= 2;
        const kept = ([time], i) => !i || time % this.#every === 0;

        if (!this.#ranged) {
            this.#even = this.#even.filter(kept);
            return;
        }

        let carry = nothing; // the range of the points that go, into the next one kept

        this.#even = this.#even.flatMap((point, i) => {
            const range = widen(carry, point.slice(2));
            carry = kept(point, i) ? nothing : range;
            return kept(point, i) ? [[point[0], point[1], ...range]] : [];
        });

        this.#since = widen(this.#since, carry);
    };
}

// one run over a fixed set of stars, stepped by worker threads in shared memory
class Simulation {
    // virial: the virial ratio of the bound stars, 1 in equilibrium; energy: the change of the total energy since the start of the run, a share of it
    meta = { mass: 0, time: 0, densityCenter: calc.null(), halfMassRadius: 0, escaped: { count: 0, mass: 0 }, virial: 0, energy: 0 };
    profile = { start: null, now: null }; // [distance, density, dispersion, anisotropy] by shells, the means of the first updates and the latest
    #firstProfiles = [];
    #lastProfiles = [];
    escapes = []; // [time, count, mass] of the escaped stars whenever they change, a new array then
    escapedStars = []; // their indices, a new array when they change
    #radii = new History(); // [time, radii with 10%, 50% and 90% of the bound mass]
    #segregation = new History(); // [time, half-mass radii of the bound stars of masses 1–3, 4–7 and 8–10]
    #virials = new History({ ranged: true }); // [time, virial ratio, the least and the most of it since the point before]
    #smoothRadii = smoother(); // the lines over time but the escapes, these are counts of events
    #smoothSegregation = smoother();
    #smoothVirial = smoother();
    #energy = null; // the total energy at the start of the run
    #control;
    #workers;
    #exits;
    #last; // latest snapshot: time and the x, y, z, vx, vy, vz blocks
    #pending = null;
    #resolve = null;
    #stopping = null;
    #recording = null; // JSON lines: { time, softening, stepsPerFrame }, masses, colors, then [[x, y, z], [vx, vy, vz]] of every star every stepsPerFrame steps
    #frames = new Map(); // the ones that came ahead of their turn: different threads send them
    #next; // time of the frame to write next
    #stepsPerFrame;

    // the same shape as an exported file; the run is recorded to simulationsPath
    constructor({ time, softening, stars }, { threads, simulationsPath, stepsPerFrame }) {
        const count = stars.length, workers = Math.min(threads, count);
        this.softening = softening;
        this.masses = stars.map(star => star.mass);
        this.colors = stars.map(star => star.color);
        this.meta.mass = this.masses.reduce((sum, mass) => sum + mass, 0);
        this.meta.time = time;
        this.#next = time;
        this.#stepsPerFrame = stepsPerFrame;
        this.#record(simulationsPath, { time, softening, stepsPerFrame });

        const buffers = {
            control: new SharedArrayBuffer(controlSize),
            state: new SharedArrayBuffer(stateSize(count)),
            partial: new SharedArrayBuffer(partialSize(count, workers))
        };

        const state = views(buffers.state, count);

        stars.forEach(({ mass, position, velocity }, i) => {
            state.x[i] = position.x;
            state.y[i] = position.y;
            state.z[i] = position.z;
            state.vx[i] = velocity.x;
            state.vy[i] = velocity.y;
            state.vz[i] = velocity.z;
            state.mass[i] = mass;
        });

        this.#control = new Int32Array(buffers.control);
        this.#last = { time, phase: state.phase.slice() };

        this.#workers = Array.from({ length: workers }, (_, id) => new Worker(new URL('./worker.js', import.meta.url), {
            workerData: { id, threads: workers, count, time, softening, neighbors, paramsEvery, stepsPerFrame: this.#recording ? stepsPerFrame : 0, buffers }
        }));

        this.#exits = this.#workers.map(worker => new Promise(resolve => worker.once('exit', resolve)));

        for (const worker of this.#workers) {
            worker.on('message', this.#receive);

            worker.on('error', error => { // the other threads would wait for it at the barrier forever
                console.error(error);
                process.exit(1);
            });
        }
    }

    #receive = message => {
        if (message.frame) this.#write(message);
        else if (message.phase) {
            this.meta.time = message.time;
            this.#settle(message);
        } else {
            const { time, profile, radii, segregation, energy, escapedStars, ...params } = message; // densityCenter, halfMassRadius, escaped, virial
            const { count, mass } = params.escaped, last = this.escapes.at(-1);
            this.#energy ??= energy;
            Object.assign(this.meta, params, { energy: this.#energy ? (energy - this.#energy) / Math.abs(this.#energy) : 0 });
            if (this.#firstProfiles.length < averaged) this.#firstProfiles.push(profile);
            this.#lastProfiles = [...this.#lastProfiles, profile].slice(-averaged);
            this.profile = { start: mean(this.#firstProfiles), now: mean(this.#lastProfiles) }; // a new object on every update
            if (last?.[1] !== count || last?.[2] !== mass) this.escapes = [...this.escapes, [time, count, mass]];
            if (escapedStars.length !== this.escapedStars.length || escapedStars.some((i, k) => i !== this.escapedStars[k])) this.escapedStars = escapedStars;
            this.#radii.add(time, ...this.#smoothRadii(radii));
            this.#segregation.add(time, ...this.#smoothSegregation(segregation));
            this.#virials.add(time, ...this.#smoothVirial([params.virial]), params.virial); // the range of the raw ones keeps the peaks
        }
    };

    get radii() {
        return this.#radii.points;
    }

    get segregation() {
        return this.#segregation.points;
    }

    get virials() {
        return this.#virials.points;
    }

    #record = (directory, header) => {
        try {
            mkdirSync(directory, { recursive: true });
            this.#recording = createWriteStream(join(directory, `simulation-${Date.now()}.jsonl`), { flags: 'wx' });
            this.#recording.on('error', error => console.error(error)); // a broken recording must not stop the simulation
            for (const line of [header, this.masses, this.colors]) this.#recording.write(JSON.stringify(line) + '\n');
        } catch (error) {
            console.error(error);
            this.#recording = null;
        }
    };

    // frames in the order of time, whichever thread sent them
    #write = ({ time, frame }) => {
        this.#frames.set(time, frame);

        while (this.#frames.has(this.#next) && !this.#recording.writableEnded) {
            const next = this.#frames.get(this.#next), count = this.masses.length, stars = [];
            const at = (block, i, digits) => round(next[block * count + i], digits);
            this.#frames.delete(this.#next);
            this.#next += this.#stepsPerFrame;
            for (let i = 0; i < count; i++) stars.push([[at(0, i, 1), at(1, i, 1), at(2, i, 1)], [at(3, i, 4), at(4, i, 4), at(5, i, 4)]]);
            this.#recording.write(JSON.stringify(stars) + '\n');
        }
    };

    #settle = snapshot => {
        this.#last = snapshot;
        const resolve = this.#resolve;
        this.#pending = this.#resolve = null;
        resolve?.(snapshot);
    };

    // a consistent state from the end of the current step
    snapshot = () => {
        if (this.#stopping) return Promise.resolve(this.#last);

        return this.#pending ??= new Promise(resolve => {
            this.#resolve = resolve;
            Atomics.store(this.#control, slot.request, 1);
        });
    };

    stop = () => this.#stopping ??= (async () => {
        Atomics.store(this.#control, slot.stop, 1);
        await Promise.all(this.#exits);
        this.#recording?.end();
        if (this.#resolve) this.#settle(this.#last);
    })();

    positions = phase => {
        const count = this.masses.length, positions = new Float32Array(2 * count);

        for (let i = 0; i < count; i++) {
            positions[2 * i] = phase[i];
            positions[2 * i + 1] = phase[count + i];
        }

        return positions;
    };

    // every star on the phase diagram, in a row: its distance from the center of mass of all the stars and its velocity along it, + outward;
    // that center is at rest at the origin from the start of a run (the momentum is kept), unlike the density center it does not wander
    // between two clusters before they merge; what is left of a cluster drifts off it slowly as the escaped stars carry their momentum away
    radial = phase => {
        const count = this.masses.length, radial = new Float32Array(2 * count), mass = this.meta.mass;
        const [center, velocity] = [0, 3].map(block => {
            const [x, y, z] = [0, 1, 2].map(axis => this.masses.reduce((sum, m, i) => sum + m * phase[(block + axis) * count + i], 0) / mass);
            return { x, y, z };
        });

        for (let i = 0; i < count; i++) {
            const dx = phase[i] - center.x, dy = phase[count + i] - center.y, dz = phase[2 * count + i] - center.z;
            const ux = phase[3 * count + i] - velocity.x, uy = phase[4 * count + i] - velocity.y, uz = phase[5 * count + i] - velocity.z;
            const r = Math.sqrt(dx * dx + dy * dy + dz * dz);
            radial[2 * i] = r;
            radial[2 * i + 1] = r && (ux * dx + uy * dy + uz * dz) / r;
        }

        return radial;
    };

    // everything needed to go on with the run later: what export writes and import reads
    state = ({ time, phase }) => {
        const count = this.masses.length, at = (block, i) => phase[block * count + i];

        const stars = this.masses.map((mass, i) => ({
            mass,
            color: this.colors[i],
            position: { x: at(0, i), y: at(1, i), z: at(2, i) },
            velocity: { x: at(3, i), y: at(4, i), z: at(5, i) }
        }));

        return { time, softening: this.softening, stars };
    };
}

export class Cluster {
    display = { scale: 0, cell: 0, x: 0, y: 0, grid: true };
    #simulation;
    #settings; // the latest ones: threads and recording of the next runs
    #loading = Promise.resolve();

    constructor() {
        this.#settings = settings();
        this.display.scale = 1000 / this.#settings.radius;
        this.display.cell = this.#settings.radius / 5;
        this.#simulation = new Simulation(fresh.cluster(this.#settings), this.#settings);
    }

    get meta() {
        return this.#simulation.meta;
    }

    get profile() {
        return this.#simulation.profile;
    }

    get escapes() {
        return this.#simulation.escapes;
    }

    get escapedStars() {
        return this.#simulation.escapedStars;
    }

    get radii() {
        return this.#simulation.radii;
    }

    get segregation() {
        return this.#simulation.segregation;
    }

    get virials() {
        return this.#simulation.virials;
    }

    get colors() {
        return this.#simulation.colors;
    }

    // one at a time, otherwise two runs could start and one of them would never stop
    load = state => {
        const loading = this.#loading.then(async () => {
            await this.#simulation.stop();
            this.#simulation = new Simulation(state, this.#settings);
        });

        this.#loading = loading.catch(() => {});
        return loading;
    };

    // starts over with a fresh cluster or collision of data/conf.json as it is now; if the file is wrong, the run goes on
    reset = mode => {
        const conf = settings(), state = fresh[mode](conf);
        this.#settings = conf;
        return this.load(state);
    };

    frame = async () => {
        const simulation = this.#simulation, { phase } = await simulation.snapshot();
        const { meta, profile, escapes, escapedStars, radii, segregation, virials } = simulation;
        return { meta, positions: simulation.positions(phase), radial: simulation.radial(phase), profile, escapes, escapedStars, radii, segregation, virials };
    };

    state = async () => {
        const simulation = this.#simulation;
        return simulation.state(await simulation.snapshot());
    };
}
