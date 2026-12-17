import { calc } from './calc.js';
import { kernel } from './kernel.js';

// Initial conditions in equilibrium [[ G = 1 ]]: stars of every mass are spread as a Plummer sphere of their own,
// the heavier the smaller (mass segregation), and move with the velocity distribution that keeps that sphere
// stationary in the common gravity of all the stars, softened the same way as in the simulation (Eddington's formula)

const colors = [ // color distribution
    'rgb(255, 0, 0)',
    'rgb(255, 50, 0)',
    'rgb(255, 100, 0)',
    'rgb(255, 150, 0)',
    'rgb(255, 200, 0)',
    'rgb(255, 255, 50)',
    'rgb(255, 255, 100)',
    'rgb(255, 255, 150)',
    'rgb(255, 255, 200)',
    'rgb(255, 255, 255)'
];

const grid = (from, to, count) => Array.from({ length: count }, (_, i) => from * (to / from) ** (i / (count - 1)));
const simpson = (i, count) => i === 0 || i === count - 1 ? 1 : i % 2 ? 4 : 2; // weights, count is odd

// a vector of the given length in a random direction, uniform over the sphere
const sphere = abs => {
    const lat = Math.acos(2 * Math.random() - 1), lon = Math.random() * Math.PI * 2;

    return {
        x: abs * Math.cos(lon) * Math.sin(lat),
        y: abs * Math.sin(lon) * Math.sin(lat),
        z: abs * Math.cos(lat)
    };
};

// potential Ψ and attraction -dΨ/dr of all the components, summed over thin shells with softened gravity
const field = (components, softening) => {
    const { potential, shell } = kernel(softening);
    const scales = components.map(c => c.scale), small = Math.min(...scales), large = Math.max(...scales);
    const radii = grid(1e-3 * small, 1e3 * large, 600), shells = grid(1e-4 * small, 1e4 * large, 3001);
    const step = Math.log(shells[1] / shells[0]) / 3;

    const masses = shells.map((s, j) => simpson(j, shells.length) * step * 4 * Math.PI * s ** 3 *
        components.reduce((sum, c) => sum + c.density(s), 0));

    const psi = [], force = [];

    for (const r of radii) {
        let p = 0, f = 0;

        shells.forEach((s, j) => {
            const near = Math.abs(r - s), k = (shell(r + s) - shell(near)) / (2 * r * s); // the shell as seen from r
            p += masses[j] * k;
            f += masses[j] * (k - ((r + s) * potential(r + s) - (r - s) * potential(near)) / (2 * s)) / r;
        });

        psi.push(p);
        force.push(f);
    }

    const at = r => { // interpolation in ln r, Kepler far away
        if (r <= radii[0]) return psi[0];
        if (r >= radii.at(-1)) return psi.at(-1) * radii.at(-1) / r;
        const t = Math.log(r / radii[0]) / Math.log(radii[1] / radii[0]), i = Math.floor(t);
        return psi[i] + (psi[i + 1] - psi[i]) * (t - i);
    };

    return { radii, psi, force, at };
};

// distribution function of a component in the field: f(E) = 1/(√8 π²) d/dE ∫0^E dρ/dΨ dΨ / √(E - Ψ)
const eddington = (c, { radii, psi, force }) => {
    const lnPsi = [], lnSlope = []; // dρ/dΨ = ρ'(r) / Ψ'(r), by growing Ψ

    for (let i = radii.length - 1; i >= 0; i--) {
        lnPsi.push(Math.log(psi[i]));
        lnSlope.push(Math.log(5 * radii[i] * c.density(radii[i]) / (radii[i] ** 2 + c.scale ** 2) / force[i]));
    }

    const slope = p => { // log-log interpolation, ∝ Ψ⁴ beyond the table
        const l = Math.log(p), n = lnPsi.length;
        if (l <= lnPsi[0]) return Math.exp(lnSlope[0] + 4 * (l - lnPsi[0]));
        if (l >= lnPsi[n - 1]) return Math.exp(lnSlope[n - 1]);
        let a = 0, b = n - 1;

        while (b - a > 1) {
            const m = (a + b) >> 1;
            if (lnPsi[m] > l) b = m; else a = m;
        }

        return Math.exp(lnSlope[a] + (lnSlope[b] - lnSlope[a]) * (l - lnPsi[a]) / (lnPsi[b] - lnPsi[a]));
    };

    const energies = grid(1e-7 * psi[0], psi[0], 401), points = 257;

    const integrals = energies.map(e => { // with Ψ = E - t², the last point Ψ = 0 adds nothing
        const h = Math.sqrt(e) / (points - 1);
        let sum = 0;
        for (let i = 0; i < points - 1; i++) sum += simpson(i, points) * slope(e - (i * h) ** 2);
        return 2 * sum * h / 3;
    });

    const f = energies.map((_, k) => {
        const k0 = Math.max(0, k - 1), k1 = Math.min(energies.length - 1, k + 1);
        return (integrals[k1] - integrals[k0]) / (energies[k1] - energies[k0]) / (Math.sqrt(8) * Math.PI ** 2);
    });

    if (f.some(v => v < -1e-12 * Math.max(...f))) throw new Error(`No equilibrium for the stars of mass ${c.mass}: the segregation is too strong`);
    const lnE = energies.map(Math.log), lnF = f.map(v => Math.log(Math.max(v, Number.MIN_VALUE)));

    return e => { // log-log interpolation, ∝ E^3.5 for the least bound stars
        if (e <= energies[0]) return f[0] * (e / energies[0]) ** 3.5;
        if (e >= energies.at(-1)) return f.at(-1);
        const t = (Math.log(e) - lnE[0]) / (lnE[1] - lnE[0]), k = Math.floor(t);
        return Math.exp(lnF[k] + (lnF[k + 1] - lnF[k]) * (t - k));
    };
};

// the center of mass at rest at the origin
const center = stars => {
    let clusterMass = 0, clusterImpulse = calc.null(), clusterMoment = calc.null();

    for (const star of stars) {
        clusterMass += star.mass;
        clusterImpulse = calc.sum(clusterImpulse, calc.mul(star.velocity, star.mass));
        clusterMoment = calc.sum(clusterMoment, calc.mul(star.position, star.mass));
    }

    const clusterVelocity = calc.div(clusterImpulse, clusterMass), clusterCenter = calc.div(clusterMoment, clusterMass);

    for (const star of stars) {
        star.velocity = calc.minus(star.velocity, clusterVelocity);
        star.position = calc.minus(star.position, clusterCenter);
    }

    return stars;
};

export const generate = ({ capacity, radius, softening, segregation }) => {
    const masses = Array.from({ length: capacity }, () => Math.floor(Math.random() * 10) + 1); // mass distribution
    const clusterMass = masses.reduce((sum, mass) => sum + mass, 0), mean = clusterMass / capacity;

    const components = [...new Set(masses)].map(mass => ({
        mass,
        total: mass * masses.filter(m => m === mass).length,
        shrink: (mass / mean) ** -segregation // position distribution: Plummer scale ∝ mass^-segregation
    }));

    // the scales leave 95% of the mass within the radius
    const within = a => components.reduce((sum, c) => sum + c.total * radius ** 3 / (radius ** 2 + (a * c.shrink) ** 2) ** 1.5, 0);
    let low = 0, high = 10 * radius;

    for (let i = 0; i < 60; i++) {
        const a = (low + high) / 2;
        if (within(a) > 0.95 * clusterMass) low = a; else high = a;
    }

    for (const c of components) {
        c.scale = low * c.shrink;
        c.density = r => 3 * c.total * c.scale ** 2 / (4 * Math.PI * (r ** 2 + c.scale ** 2) ** 2.5);
    }

    const gravity = field(components, softening);
    const byMass = new Map(components.map(c => [c.mass, { scale: c.scale, f: eddington(c, gravity) }]));
    const fractions = Array.from({ length: 129 }, (_, i) => i / 128);

    const stars = masses.map(mass => {
        const { scale, f } = byMass.get(mass);
        let u;
        do u = Math.random(); while (u > 0.999); // the farthest 0.1% of the endless Plummer tail are cut
        const abs = scale / Math.sqrt(u ** (-2 / 3) - 1), psi = gravity.at(abs);

        // velocity distribution: speed = q · escape speed, with probability ∝ q² f(Ψ (1 - q²))
        const cdf = [0];
        for (let i = 1; i < fractions.length; i++) cdf.push(cdf[i - 1] + (fractions[i] ** 2 * f(psi * (1 - fractions[i] ** 2)) + fractions[i - 1] ** 2 * f(psi * (1 - fractions[i - 1] ** 2))) / 2);
        const x = Math.random() * cdf.at(-1);
        let i = 1;
        while (cdf[i] < x) i++;
        const q = fractions[i - 1] + (fractions[i] - fractions[i - 1]) * (x - cdf[i - 1]) / (cdf[i] - cdf[i - 1] || 1);

        return { mass, color: colors[mass - 1], position: sphere(abs), velocity: sphere(q * Math.sqrt(2 * psi)) };
    });

    return center(stars);
};

// the second cluster is put at (distance, gap) from the first and moves along X with the velocity relative to it
export const collide = (first, second, { distance, gap, velocity }) => {
    for (const star of second) {
        star.position = calc.sum(star.position, { x: distance, y: gap, z: 0 });
        star.velocity = calc.sum(star.velocity, { x: velocity, y: 0, z: 0 });
    }

    return center([...first, ...second]);
};
