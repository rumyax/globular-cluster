export const socket = {
    data: {
        meta: { mass: 0, time: 0, densityCenter: { x: 0, y: 0, z: 0 }, halfMassRadius: 0 },
        display: { scale: 0, cell: 0, x: 0, y: 0, grid: true },
        colors: [],
        positions: new Float32Array() // x, y of every star in a row
    },

    init: fun => {
        const ws = new WebSocket(`ws://${location.host}/`);
        ws.binaryType = 'arraybuffer';

        ws.onmessage = msg => {
            if (typeof msg.data === 'string') Object.assign(socket.data, JSON.parse(msg.data)); // meta, display, colors
            else socket.data.positions = new Float32Array(msg.data);
            if (fun) fun();
        };
    }
};
