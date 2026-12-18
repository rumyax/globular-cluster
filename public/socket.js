export const socket = {
    data: {
        meta: { mass: 0, time: 0, densityCenter: { x: 0, y: 0, z: 0 }, halfMassRadius: 0, escaped: { count: 0, mass: 0 }, virial: 0, energy: 0 },
        display: { scale: 0, cell: 0, x: 0, y: 0, grid: true },
        colors: [],
        positions: new Float32Array(), // x, y of every star in a row
        radial: new Float32Array(), // or, for a page that asked for it, the distance and the radial velocity of every star in a row
        escapedStars: [], // the indices of the escaped stars
        profile: { start: null, now: null }, // [distance, density, dispersion, anisotropy] at the start of the run and now, each the mean of 10 updates
        escapes: [], // [time, count, mass] of the escaped stars whenever they change
        radii: [], // [time, radii with 10%, 50% and 90% of the bound mass] evenly over the run and the latest, each the mean of 10 updates
        segregation: [], // [time, half-mass radii of the bound stars of masses 1–3, 4–7 and 8–10] the same way
        virials: [] // [time, virial ratio of the bound stars, the least and the most of the raw ones since the point before] the same way
    },

    init: (fun, { radial = false } = {}) => {
        const ws = new WebSocket(`ws://${location.host}/${radial ? '?radial' : ''}`);
        ws.binaryType = 'arraybuffer';

        ws.onmessage = msg => {
            if (typeof msg.data === 'string') Object.assign(socket.data, JSON.parse(msg.data)); // meta, display, colors
            else socket.data[radial ? 'radial' : 'positions'] = new Float32Array(msg.data);
            if (fun) fun();
        };
    }
};
