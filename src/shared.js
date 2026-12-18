// Shared memory layout of the main thread and the simulation workers

export const slot = { arrived: 0, generation: 1, request: 2, stop: 3, flags: 4 }; // Int32 control block
export const controlSize = Object.keys(slot).length * Int32Array.BYTES_PER_ELEMENT;

export const flag = { snapshot: 1, params: 2, stop: 4, record: 8 }; // what the sync point at the end of a step does

const fields = ['x', 'y', 'z', 'vx', 'vy', 'vz', 'ax', 'ay', 'az', 'mass', 'density', 'potential']; // one Float64 block per field

export const stateSize = count => fields.length * count * Float64Array.BYTES_PER_ELEMENT;

export const views = (buffer, count) => ({
    ...Object.fromEntries(fields.map((field, k) => [field, new Float64Array(buffer, k * count * Float64Array.BYTES_PER_ELEMENT, count)])),
    phase: new Float64Array(buffer, 0, 6 * count) // x, y, z, vx, vy, vz: what a snapshot carries
});

export const partialSize = (count, threads) => 2 * threads * 3 * count * Float64Array.BYTES_PER_ELEMENT;

// per thread, double-buffered by step parity: partial accelerations as x, y, z blocks
export const partials = (buffer, count, threads) => [0, 1].map(parity => Array.from({ length: threads }, (_, thread) =>
    new Float64Array(buffer, (parity * threads + thread) * 3 * count * Float64Array.BYTES_PER_ELEMENT, 3 * count)));
