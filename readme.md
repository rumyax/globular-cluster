# :milky_way: Globular Cluster

## :sparkles: Star Dance Simulation

Create `data/conf.json` before using.<br>
Use `data/conf.template.json` as an example.<br>
Create `data/server.env` before using.<br>
Use `data/server.template.env` as an example.

***Model:*** the stars of every mass are spread as a Plummer sphere of their own, the heavier the smaller,
and move with the velocity distribution that keeps every sphere stationary in the common gravity of all the stars,
so the cluster starts in equilibrium.

***`data/conf.json`:***
- `capacity` — number of stars
- `radius` — optional, size of the cluster: 95% of the mass is within it (default: 10000)
- `softening` — optional, distance within which the gravity of two stars is smoothed out, beyond it gravity is exactly Newtonian; it slows down the aging of the cluster; needs `radius` set too (default: radius / 12, for a collision the smaller radius / 12)
- `segregation` — optional, how much the heavier stars gather to the center: the size of the sphere of each mass ∝ mass<sup>−segregation</sup>; 0 is none, beyond ~0.4 the lightest stars have no equilibrium (default: 0.35)
- `threads` — optional, number of simulation threads (default: CPU cores − 1)
- `collision` — optional, the second cluster for a collision: `capacity` and `radius` (default: as of the first), `distance` and `gap` — where it is relative to the first along X and Y, `velocity` — its velocity relative to the first along X (negative for a positive `distance` to approach); the whole system starts centered by mass and momentum

***How to use:***
```bash
# Run on localhost
npm install
npm run server

# Run via Docker
docker compose --env-file "./data/server.env" build
docker compose --env-file "./data/server.env" up --detach

# Cleanup Docker
docker compose --env-file "./data/server.env" rm --stop --force
docker compose --env-file "./data/server.env" down --rmi "all"
```

***UI:*** http://localhost:1357/

***Admin UI:*** http://localhost:1357/admin.html

Export saves the run as `{ time, softening, stars }`, import goes on with it from that time and with that softening.<br>
Cluster and collision start over with a fresh cluster or a collision, reading `data/conf.json` anew, so it can be edited while the server runs.

![Globular Cluster](./cluster.png)
