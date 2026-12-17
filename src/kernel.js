// Softened gravity of a star [[ G = 1 ]]: a cubic spline (Monaghan & Lattanzio 1985, as in GADGET), smoothed out
// within the radius h and exactly Newtonian beyond it; the potential and the force have no jumps anywhere

export const kernel = h => {
    const h2 = h * h, h3 = h2 * h;

    return {
        // the acceleration toward a unit mass at the squared distance r2 is its offset times pull(r2)
        pull: r2 => {
            if (r2 >= h2) return 1 / (r2 * Math.sqrt(r2)); // r2 ** -1.5 is several times slower
            const u = Math.sqrt(r2) / h, u2 = u * u, u3 = u2 * u;
            return (u < 0.5 ? 32 / 3 - 192 / 5 * u2 + 32 * u3 : 64 / 3 - 48 * u + 192 / 5 * u2 - 32 / 3 * u3 - 1 / (15 * u3)) / h3;
        },

        // depth of the potential of a unit mass at the distance d, 2.8 / h at the center
        potential: d => {
            if (d >= h) return 1 / d;
            const u = d / h, u2 = u * u;
            return (u < 0.5 ? 14 / 5 - 16 / 3 * u2 + 48 / 5 * u2 * u2 - 32 / 5 * u2 * u2 * u : 16 / 5 - 1 / (15 * u) - 32 / 3 * u2 + 16 * u2 * u - 48 / 5 * u2 * u2 + 32 / 15 * u2 * u2 * u) / h;
        },

        // ∫0^d x · potential(x) dx: the average potential of a thin shell is a difference of two of these
        shell: d => {
            const u = d / h, u2 = u * u, u4 = u2 * u2;
            if (u >= 1) return d - 93 / 420 * h;
            return h * (u < 0.5 ? 7 / 5 * u2 - 4 / 3 * u4 + 8 / 5 * u4 * u2 - 32 / 35 * u4 * u2 * u : 1 / 140 + 8 / 5 * u2 - u / 15 - 8 / 3 * u4 + 16 / 5 * u4 * u - 8 / 5 * u4 * u2 + 32 / 105 * u4 * u2 * u);
        }
    };
};
