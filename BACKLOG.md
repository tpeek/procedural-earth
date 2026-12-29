# Backlog

Ordered by value for effort within each priority. Each item says where to start and what
"done" means. Before starting, run `npm test`; after finishing, also run the six
`npm run check` modes and look at screenshots from orbit, 2,500 km, 40 km, 3 km and 30 m.
A feature that renders is not finished until it looks right at all of them.

## Since publishing

The site is at https://tpeek.github.io/procedural-earth/ since December 2026.

- **Open it on a real phone** and paste its link into a chat to see the preview. So far it has only
  been checked on one Mac, in Chrome, Firefox and Safari's engine.

## P0: make the foundation solid

1. **Test on real devices.** Chrome, Firefox and Safari's engine pass on one Mac (December
   2026). Still to do: Safari itself, a Windows laptop with integrated graphics, one Android
   phone, one iPhone. Phones get Low quality at one pixel per CSS pixel, which may be softer
   than a recent phone needs. *Done when* each reaches the ground without errors and
   `suggestQuality()` picks a level that holds 30 fps or better.
2. **Smoother flights on battery.** On the M1 in Low Power Mode 22 % of the frames of a flight in
   Firefox still take more than 25 ms, and 9 % in Chrome (December 2026; the README has the
   numbers). New tiles are no longer the main reason: in Firefox 16 % of the frames without any
   are slow too. Probably the six workers and the page compete for the same cores. *Start:* let
   `TileWorkerPool` use fewer workers while the camera moves, and check that the ground stays as
   sharp. Taking in three tiles per frame instead of eight is not the answer: it was hardly
   smoother and the view was sharp 0.25 s later after landing. *Still to check:* how many workers
   the pool picks on phones. *Done when* fewer than 10 % are slow in both browsers. Close other
   pages that draw the planet first, and measure one browser at a time.
3. **Cheaper pixels, what is left.** On a Retina M1 on mains power (December 2026), High holds
   60 fps at 1.5 pixels per CSS pixel in a window of 1280 × 800, but not in one of 1728 × 1000:
   there a frame takes 22 ms from 2,500 km, 23 in the valley and 28 at eye level, and the governor
   goes down to 80 or 90 % resolution. Terrain shading is the largest part. Cloud shadows cost 1.5
   to 2.4 ms in the small window and vary over 120 m or more, so tiles close to the camera could
   work them out per vertex instead of per pixel. *Still to check:* Low Power Mode.
   *Start:* `EARTH_DPR=2 npm run profile`. *Done when* the larger window holds 60 fps at 95 %
   resolution or better from 2,500 km down to eye level.

Small: changing the seed sometimes logs a burst of `glGetProgramiv: Program object expected`
warnings. Nothing visibly breaks. Probably shaders of the old world being released while the
new one compiles; start at `Engine.load()`.

Small: turning the view quickly can still show ground four or five levels too coarse for a frame,
in windows of 1728 × 1000 also more. A parent replaces everything below it as soon as one visible
child is missing. Tried without gain: fetching neighbours several levels deep. Fetching them
before the picture is complete halves the flashes in large windows but slows every jump by 0.05 s
or more. A cure would let a parent fill in only the quarter that is missing.

Small: Safari's engine stops drawing once for 0.25 to 0.4 s on most long descents, usually after
some 900 to 1,050 tiles. It is older than the WebAssembly port, which only reaches that many tiles
sooner. The page is waiting for the browser's graphics process. Ruled out: garbage collection,
the engine's late optimiser, code of ours on the page, and reusing tile textures too early
(resting them for 20 frames changed nothing). Next: record it with Xcode's Metal system trace.

Small: `npm run same-world` once hung in Chrome with nothing busy (December 2026) and passed twice
since. Cause unknown. Every step now has a time limit and says which one got stuck.

Small: nothing handles a lost graphics context (`webglcontextlost`), which phones cause when a page
sits in the background. The pictures of the trees would have to be taken again.

Small: a dotted dark line runs along diagonal river banks from close by, where texels of river bed
and sand alternate; and rivers under polar ice show as a dark green stripe (−81.67, −149.48).

Small: where a river bends, a dead straight cut can run across the side of its valley, for example
1.5 km north-east of −37.887, −98.325. It is in the ground itself, and shadows make it easier to see.
*Start:* `land()` in `ground.ts`, where one stretch of river takes over from the next.

## P1: Phase 3 and 4, realism near the ground

4. **Shadows of trees.** Mountains cast shadows (December 2026), trees do not, so lone ones seem to
   float. The maps in `src/render/shadows.ts` are too coarse for trees: their finest texel is 2 m.
   Probably one more map for the nearest few hundred metres, drawn from the sun's side with the
   portraits of the trees. *Done when* a lone tree stands firmly at any time of day, and it costs
   less than 1.5 ms.
5. **Shrubs, grass and rocks.** Trees are done (December 2026). Undergrowth and boulders could
   follow the same way: placed by `trees.ts`, on finer tiles. Also two or three shapes per kind of
   tree, and wind. *Done when* open ground looks right from 2 m up at 60 fps.
6. **Volumetric clouds** near and inside the cloud layer, driven by the existing weather map so
   that the view from orbit still matches. *Start:* `src/render/clouds.ts`.
7. **River character.** Valley sides and river levels are done (December 2026). Left: bends on long
   straight reaches, varying width, bars, braids, waterfalls at steep steps, proper deltas.
   *Start:* the river part of `land()` in `ground.ts`, with the same change in `shapeValleys` in
   `groundWasm.ts`.
8. **Weather at ground level.** Valley fog, rain, snowfall, haze that follows humidity.
9. **Water.** Shore breakers, swell from wind direction, reflections of nearby terrain.
10. **Glaciers and volcanoes.** Flow bands, crevasses and moraines; lava fields and calderas.

## P2: Phase 5, discovery

11. **Smarter discovery.** Choose light as well as place (sunrise on summits, low sun on
    dunes) and follow rivers and coasts instead of hovering. *Start:* `src/nav/discovery.ts`.
12. **Search and browse destinations** by kind, with names generated from the seed.
13. **Moon and seasons.** Axial tilt over the year, moving snow line and sea ice.
14. **Soundscape** by biome, height and wind; off by default.

## P3: Phase 6 and variants

15. **World variants.** Expose `WorldPreset` in settings and links: ice age, ocean world,
    desert planet, larger or smaller. The parameters exist; each needs tuning and tests.
16. **Civilization.** A third generation stage that reads the atlas: score sites by water, slope,
    climate and harbours; grow a settlement hierarchy; route roads by terrain cost; draw
    night lights from orbit first, then towns and fields as tile features. Keep it a separate
    module that `Terrain` consults, so an uninhabited world stays available.
17. **WebGPU renderer** with compute-generated tiles, once support is broad enough.
