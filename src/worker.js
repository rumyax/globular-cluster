import { parentPort, workerData } from 'node:worker_threads';
import { kernel } from './kernel.js';
import { flag, partials, slot, views } from './shared.js';

// [[ G = 1 ]] :: [[ dt = 1 ]] :: every thread owns the stars [lo, hi), all threads step in lockstep
const { id, threads, count, softening, neighbors, paramsEvery, stepsPerFrame, buffers } = workerData; // stepsPerFrame: 0 is no recording
const control = new Int32Array(buffers.control);
const { x, y, z, vx, vy, vz, ax, ay, az, mass, density, phase } = views(buffers.state, count);
const partial = partials(buffers.partial, count, threads);
const [lo, hi] = [id, id + 1].map(k => Math.floor(k * count / threads));
const totalMass = mass.reduce((sum, m) => sum + m, 0);
const { pull } = kernel(softening);
let time = workerData.time, parity = 0; // the step counter goes on after an import

// the last thread to arrive runs `serial` alone, while the others are still waiting
const barrier = serial => {
    const generation = Atomics.load(control, slot.generation);

    if (Atomics.add(control, slot.arrived, 1) === threads - 1) {
        serial?.();
        Atomics.store(control, slot.arrived, 0);
        Atomics.add(control, slot.generation, 1);
        Atomics.notify(control, slot.generation);
        return;
    }

    for (let spin = 0; spin < 20000; spin++) if (Atomics.load(control, slot.generation) !== generation) return; // a step is short: spinning wakes up faster than sleeping
    while (Atomics.load(control, slot.generation) === generation) Atomics.wait(control, slot.generation, generation);
};

const kick = () => {
    for (let i = lo; i < hi; i++) {
        vx[i] += ax[i] / 2;
        vy[i] += ay[i] / 2;
        vz[i] += az[i] / 2;
    }
};

const drift = () => {
    for (let i = lo; i < hi; i++) {
        x[i] += vx[i];
        y[i] += vy[i];
        z[i] += vz[i];
    }
};

// each pair once (Newton's third law) into the private buffer; rows are dealt round-robin to balance the triangle
const interact = () => {
    const a = partial[parity][id];
    a.fill(0);

    for (let i = id; i < count; i += threads) {
        const xi = x[i], yi = y[i], zi = z[i], mi = mass[i];
        let sx = 0, sy = 0, sz = 0;

        for (let j = i + 1; j < count; j++) {
            const dx = x[j] - xi, dy = y[j] - yi, dz = z[j] - zi;
            const s = pull(dx * dx + dy * dy + dz * dz); // 1 / r³ beyond the softening radius
            const sj = mass[j] * s, si = mi * s;
            sx += dx * sj;
            sy += dy * sj;
            sz += dz * sj;
            a[j] -= dx * si;
            a[count + j] -= dy * si;
            a[2 * count + j] -= dz * si;
        }

        a[i] += sx;
        a[count + i] += sy;
        a[2 * count + i] += sz;
    }
};

// sums the partial accelerations of own stars; the next step fills the other buffers, so slower threads can still read these
const gather = () => {
    for (let i = lo; i < hi; i++) {
        let sx = 0, sy = 0, sz = 0;

        for (const a of partial[parity]) {
            sx += a[i];
            sy += a[count + i];
            sz += a[2 * count + i];
        }

        ax[i] = sx;
        ay[i] = sy;
        az[i] = sz;
    }

    parity ^= 1;
};

// mass of the nearest stars (itself included) over the cube of the distance to the farthest of them
const nearest = new Float64Array(neighbors), nearestMass = new Float64Array(neighbors);

const densities = () => {
    const k = Math.min(neighbors, count);

    for (let i = lo; i < hi; i++) {
        let found = 0;

        for (let j = 0; j < count; j++) {
            const dx = x[j] - x[i], dy = y[j] - y[i], dz = z[j] - z[i];
            const d2 = dx * dx + dy * dy + dz * dz;
            if (found === k && d2 >= nearest[k - 1]) continue;
            let p = found < k ? found++ : k - 1; // insertion into the sorted k nearest

            for (; p > 0 && nearest[p - 1] > d2; p--) {
                nearest[p] = nearest[p - 1];
                nearestMass[p] = nearestMass[p - 1];
            }

            nearest[p] = d2;
            nearestMass[p] = mass[j];
        }

        let neighborsMass = 0;
        for (let p = 0; p < k; p++) neighborsMass += nearestMass[p];
        density[i] = neighborsMass / nearest[k - 1] ** 1.5;
    }
};

const distances = new Float64Array(count), order = new Uint32Array(count);

// the densest star alone jumps around from update to update, the density-weighted mean (Casertano & Hut 1985) is steady
const params = () => {
    let c = 0, weight = 0, wx = 0, wy = 0, wz = 0;

    for (let i = 0; i < count; i++) {
        if (density[i] > density[c]) c = i;
        weight += density[i];
        wx += density[i] * x[i];
        wy += density[i] * y[i];
        wz += density[i] * z[i];
    }

    // the weight is infinite only if all the nearest stars sit in one point, a lone star for one
    const densityCenter = Number.isFinite(weight) ? { x: wx / weight, y: wy / weight, z: wz / weight } : { x: x[c], y: y[c], z: z[c] };

    for (let i = 0; i < count; i++) {
        const dx = x[i] - densityCenter.x, dy = y[i] - densityCenter.y, dz = z[i] - densityCenter.z;
        distances[i] = Math.sqrt(dx * dx + dy * dy + dz * dz);
        order[i] = i;
    }

    order.sort((a, b) => distances[a] - distances[b]);
    let sumMass = 0, halfMassRadius = 0;

    for (const i of order) {
        sumMass += mass[i];

        if (sumMass > totalMass / 2) {
            halfMassRadius = distances[i];
            break;
        }
    }

    parentPort.postMessage({ densityCenter, halfMassRadius });
};

// last thread after the forces: what the sync point at the end of this step has to do
const decide = () => {
    const stop = Atomics.load(control, slot.stop); // read before the request, so a snapshot requested before stop() is still sent
    let flags = 0;
    if (Atomics.load(control, slot.request)) flags |= flag.snapshot;
    if (time % paramsEvery === 0) flags |= flag.params;
    if (stepsPerFrame && (time - workerData.time) % stepsPerFrame === 0) flags |= flag.record; // counted from the start of the run
    if (stop) flags |= flag.stop;
    Atomics.store(control, slot.flags, flags);
};

const serve = flags => {
    if (flags & flag.params) params();

    if (flags & flag.snapshot) {
        Atomics.store(control, slot.request, 0);
        const snapshot = phase.slice();
        parentPort.postMessage({ time, phase: snapshot }, [snapshot.buffer]);
    }

    if (flags & flag.record) {
        const frame = phase.slice(); // x, y, z, vx, vy, vz
        parentPort.postMessage({ time, frame }, [frame.buffer]);
    }
};

// kick-drift-kick leapfrog: the second half-kick uses the acceleration at the new positions
interact();
barrier();
gather();
let flags = flag.params | (stepsPerFrame ? flag.record : 0); // the start is the first frame

for (;;) {
    if (flags & flag.params) densities();
    if (flags) barrier(() => serve(flags)); // positions and velocities of all stars are in sync here
    if (flags & flag.stop) break;
    kick();
    drift();
    barrier();
    interact();
    time++;
    barrier(decide);
    flags = Atomics.load(control, slot.flags);
    gather();
    kick();
}
