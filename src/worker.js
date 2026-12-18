import { parentPort, workerData } from 'node:worker_threads';
import { kernel } from './kernel.js';
import { flag, partials, slot, views } from './shared.js';

// [[ G = 1 ]] :: [[ dt = 1 ]] :: every thread owns the stars [lo, hi), all threads step in lockstep
const { id, threads, count, softening, neighbors, paramsEvery, stepsPerFrame, buffers } = workerData; // stepsPerFrame: 0 is no recording
const control = new Int32Array(buffers.control);
const { x, y, z, vx, vy, vz, ax, ay, az, mass, density, potential, phase } = views(buffers.state, count);
const partial = partials(buffers.partial, count, threads);
const [lo, hi] = [id, id + 1].map(k => Math.floor(k * count / threads));
const totalMass = mass.reduce((sum, m) => sum + m, 0);
const groups = [3, 7, Infinity]; // the heaviest stars of the groups of masses 1–3, 4–7 and 8–10, named so on the chart of segregation
const groupOf = Uint8Array.from(mass, m => groups.findIndex(top => m <= top));
const { pull, potential: depth } = kernel(softening); // depth of the potential of a unit mass at a distance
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

// potential per unit mass of own stars in the field of all the others: positions only, other threads may still be kicking their velocities
const potentials = () => {
    for (let i = lo; i < hi; i++) {
        let sum = 0;

        for (let j = 0; j < count; j++) {
            if (j === i) continue;
            const dx = x[j] - x[i], dy = y[j] - y[i], dz = z[j] - z[i];
            sum -= mass[j] * depth(Math.sqrt(dx * dx + dy * dy + dz * dz));
        }

        potential[i] = sum;
    }
};

const distances = new Float64Array(count), order = new Uint32Array(count);
const shells = Math.floor(count / 100); // of the profiles by distance: ~100 bound stars in one, the anisotropy is too noisy with fewer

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

    // escaped: a positive energy, the kinetic one relative to the whole system; all the velocities are in sync here
    let ix = 0, iy = 0, iz = 0;

    for (let i = 0; i < count; i++) {
        ix += mass[i] * vx[i];
        iy += mass[i] * vy[i];
        iz += mass[i] * vz[i];
    }

    // the escaped stars are not the cluster any more: the half-mass radius and the density profile are of the bound ones
    const escaped = { count: 0, mass: 0 }, escapedStars = [];
    let bound = 0, boundMass = 0, energy = 0; // the energy of all the stars, each pair once: it is conserved, its change shows how exact the steps are

    for (let i = 0; i < count; i++) {
        const ux = vx[i] - ix / totalMass, uy = vy[i] - iy / totalMass, uz = vz[i] - iz / totalMass, u2 = ux * ux + uy * uy + uz * uz;
        energy += mass[i] * (u2 + potential[i]) / 2;

        if (u2 / 2 + potential[i] > 0) {
            escaped.count++;
            escaped.mass += mass[i];
            escapedStars.push(i);
            continue;
        }

        const dx = x[i] - densityCenter.x, dy = y[i] - densityCenter.y, dz = z[i] - densityCenter.z;
        distances[i] = Math.sqrt(dx * dx + dy * dy + dz * dz);
        order[bound++] = i;
        boundMass += mass[i];
    }

    const stars = order.subarray(0, bound).sort((a, b) => distances[a] - distances[b]); // the bound stars from the center out

    // a Lagrangian radius: the given share of the bound mass is within it, the half-mass radius is the one of a half;
    // of all the bound stars or of one group of masses
    const groupMass = groups.map(() => 0);
    for (const i of stars) groupMass[groupOf[i]] += mass[i];

    const lagrangian = (share, group) => {
        let sumMass = 0;

        for (const i of stars) {
            if (group !== undefined && groupOf[i] !== group) continue;
            sumMass += mass[i];
            if (sumMass > share * (group === undefined ? boundMass : groupMass[group])) return distances[i];
        }

        return 0; // no star of them is bound
    };

    const radii = [0.1, 0.5, 0.9].map(share => lagrangian(share)), halfMassRadius = radii[1];
    const segregation = groups.map((_, group) => lagrangian(0.5, group)); // the heavy stars sink, the light ones rise

    // the virial ratio of the bound stars, 1 in equilibrium: twice their kinetic energy over the virial of the forces on them, both about
    // their center of mass; through the forces it stays right with the softening, and the escaped stars are too far to pull them noticeably
    const center = [x, y, z, vx, vy, vz].map(axis => stars.reduce((sum, i) => sum + mass[i] * axis[i], 0) / boundMass);
    let kinetic = 0, virial = 0;

    for (const i of stars) {
        const ux = vx[i] - center[3], uy = vy[i] - center[4], uz = vz[i] - center[5];
        kinetic += mass[i] * (ux * ux + uy * uy + uz * uz) / 2;
        virial += mass[i] * ((x[i] - center[0]) * ax[i] + (y[i] - center[1]) * ay[i] + (z[i] - center[2]) * az[i]);
    }

    const ratio = virial < 0 ? -2 * kinetic / virial : 0; // 0 while no star is bound

    // the profiles by distance in spherical shells of equal numbers of bound stars around the density center: [median distance, mass / volume,
    // velocity dispersion, anisotropy], the velocities about the common motion of the bound stars; the anisotropy is 0 for random directions,
    // toward 1 for orbits in and out along the radius, below 0 for orbits around the center
    const profile = [];

    for (let s = 0, inner = 0; bound >= shells && s < shells; s++) {
        const from = Math.floor(s * bound / shells), to = Math.floor((s + 1) * bound / shells);
        let shellMass = 0, radial = 0, radial2 = 0, tangential2 = 0;

        for (let j = from; j < to; j++) {
            const i = stars[j], d = distances[i] || 1; // a star right in the center has no radial direction
            const ux = vx[i] - center[3], uy = vy[i] - center[4], uz = vz[i] - center[5];
            const vr = ((x[i] - densityCenter.x) * ux + (y[i] - densityCenter.y) * uy + (z[i] - densityCenter.z) * uz) / d;
            shellMass += mass[i];
            radial += vr;
            radial2 += vr * vr;
            tangential2 += ux * ux + uy * uy + uz * uz - vr * vr;
        }

        const n = to - from, outer = distances[stars[to - 1]], sr2 = radial2 / n - (radial / n) ** 2, st2 = tangential2 / n;
        const shellDensity = shellMass / (4 / 3 * Math.PI * (outer ** 3 - inner ** 3));
        profile.push([distances[stars[(from + to) >> 1]], shellDensity, Math.sqrt(Math.max(0, sr2 + st2)), sr2 > 0 ? 1 - st2 / (2 * sr2) : 0]);
        inner = outer;
    }

    parentPort.postMessage({ time, densityCenter, escapedStars, halfMassRadius, radii, segregation, profile, escaped, virial: ratio, energy });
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
    if (flags & flag.params) {
        densities();
        potentials();
    }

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
