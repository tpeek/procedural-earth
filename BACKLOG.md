# Backlog

Ordered by value for effort within each priority. Each item says where to start and what
"done" means. Before starting, run `npm test`; after finishing, also run the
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
   goes down to 80 or 90 % resolution. Terrain shading is the largest part. Cloud shadows cost 1.3
   to 1.5 ms in the small window, although their broad part is worked out per vertex already. Clouds
   themselves add up to 2.5 ms from close above. These frame times are from before clouds had depth.
   *Still to check:* Low Power Mode.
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
since. Every step now has a time limit and says which one got stuck. Chrome sometimes starts without a
process for a page; `openBrowser()` in `scripts/browser.ts` notices that and starts it again (January 2027).

Small: by moonlight the ground toward the horizon turns orange, because the air takes light away but sends no
moonlight of its own (−37.5, −47.7 at one in the morning). *Start:* `throughAir()` in `atmosphere.ts`.

Small: whether a real phone gives the graphics chip back as browsers on a computer do is not checked. The page then
rebuilds the planet from its atlas, which stays in memory (`lose()` and `recover()` in `engine.ts`).

Small: rivers under polar ice show as a dark green stripe (74.359, −34.391, from 8 km), because rivers and
lakes do not freeze. *Start:* `isSeaIce()` and `frozenSea` in `surface.ts`, which freeze only the sea, with the
same change in `texelsWasm.ts`.

Small: the sides of a deep, straight valley can look planed, as a straight band of bare rock, for example
1.5 km north-east of −37.887, −98.325. The jumps where one stretch of river took over from the next are
nearly gone (December 2026); what is left is the even slope itself. *Start:* `steep` and `rise` in `land()` in
`ground.ts`.

Small: 0.5 % of river stretches still cross a hollow on a dam, about 20 places per planet more than 20 m high
(0.143, 90.244, 838 m); it was 5 % (December 2026). The hollows left are craters or narrower than the
kilometre between two looks. *Start:* `PLACES` and `descend()` in `riverLevels.ts`.

## P1: Phase 3 and 4, realism near the ground

4. **Ground cover, the rest.** Grass, stones, shrubs, ferns, rocks, wind, two shapes per plant (December
   2026), reeds, flowers and fallen trunks (January 2027) are done. From 2 m up on mains power open
   ground and shores hold 60 fps, dense forest only 45 to 51 at full resolution. Left: 60 fps in forest
   too, which belongs to item 3; grass and flowers that differ by region; water lilies; driftwood on
   beaches. The undergrowth has all eight kinds that fit in its byte, so more kinds need a second family
   or a wider `look`. *Start:* `src/world/undergrowth.ts` and `src/render/cover/undergrowthModels.ts`.
5. **Clouds, the rest.** Depth near and inside the low layer (December 2026), kinds of cloud by weather, depth
   for the high veils and shadows of mountains on clouds (January 2027) are done. Left: heaps that grow into
   thunderheads during the day, clouds that hang on summits, a middle layer between the low clouds and the
   veils. *Start:* the kind of cloud in `src/render/clouds/weather.ts`, then `buildOf()` and `climb()` in
   `shape.ts`.
6. **River character, the rest.** Bends, varying width, bars, braids, waterfalls and deltas are done
   (December 2026). Left: oxbow lakes and old channels beside winding rivers, mist and moving water at
   falls, currents that show which way a river flows. *Start:*
   `meander.ts` and `land()` in `ground.ts`, with the same change in `groundWasm.ts`; for moving water,
   the water part of `src/render/terrainMaterial.ts`.
7. **Weather, the rest.** Haze by climate, valley fog around dawn, rain, snowfall, wet ground and fresh snow
   are done (December 2026). Left: snow on trees and rocks, fog banks over cold sea, rainbows, storms with
   lightning, wind that follows the weather, and arriving at places while their weather is worth seeing (with
   item 10). *Start:* `marchMist()` in `src/render/clouds/volume.ts` and `src/render/weather/`.
8. **Water, the rest.** Swell by wind, breakers that follow the shore, wet sand, light on the bed and
   reflections are done (December 2026), and the straight edges between tiles on the sea are gone. Left:
   whitecaps in strong wind, spray on rocks, tides, reflections of what lies outside the picture, and reefs
   and weed on the bed. *Start:* `src/render/water/`.
9. **Glaciers and volcanoes.** Flow bands, crevasses and moraines; lava fields and calderas.

## P2: Phase 5, discovery

10. **Smarter discovery.** Choose light as well as place (sunrise on summits, low sun on
    dunes) and follow rivers and coasts instead of hovering. *Start:* `src/nav/discovery.ts`.
11. **Search and browse destinations** by kind, with names generated from the seed.
12. **Moon and seasons.** Axial tilt over the year, moving snow line and sea ice.
13. **Soundscape** by biome, height and wind; off by default.

## P3: Phase 6 and variants

14. **World variants.** Expose `WorldPreset` in settings and links: ice age, ocean world,
    desert planet, larger or smaller. The parameters exist; each needs tuning and tests.
15. **Civilization.** A third generation stage that reads the atlas: score sites by water, slope,
    climate and harbours; grow a settlement hierarchy; route roads by terrain cost; draw
    night lights from orbit first, then towns and fields as tile features. Keep it a separate
    module that `Terrain` consults, so an uninhabited world stays available.
16. **WebGPU renderer** with compute-generated tiles, once support is broad enough.
