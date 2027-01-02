# Procedural Earth

**[Explore it in your browser](https://tpeek.github.io/procedural-earth/)**

![The planet from space, half in sunlight](public/preview.jpg)

An Earth-like planet that has never existed, explorable in a browser from 60,000 km up to
standing height. Everything you see is computed from a text seed: there is no server, no
map data, no API key and no large download. The same seed always gives the same world.

![Mountain woods, a river valley, boreal forest, inside a rainforest, savanna, a palm shore](pictures/trees-and-canyons.jpg)

## Run it

Needs Node 22 or later, and a current Chrome, Firefox or Safari.

```bash
npm install
npm run dev        # development server; prints the address
npm run build      # type-check and build the static site into dist/
npm run preview    # serve that build locally
```

`dist/` is plain static files with relative paths, so it works from any folder of any
static host. For GitHub Pages, `.github/workflows/pages.yml` tests, builds and publishes
on each push to `main`; set **Settings → Pages → Source** to "GitHub Actions" once. When building
by hand for another host, give the address, or shared links will show no picture:

```bash
SITE_URL=https://example.org/earth npm run build
```

## Controls

| Action | Mouse and keyboard | Touch |
| --- | --- | --- |
| Move | Drag, or `W` `A` `S` `D` / arrows (`Shift` is faster) | Drag |
| Zoom toward a point | Scroll, `+` / `-` | Pinch |
| Turn and tilt | Right-drag or `Shift`-drag, `Q` `E`, `R` `F` | Two-finger twist and slide |
| Fly to a spot | Double-click | Double-tap |
| Random destination | `G` | Button |
| Return to orbit | `O` | Button |
| Discovery mode | `V` | Button |
| Face north, pause time, hide interface | `N`, `P`, `H` | Compass, settings |

A first visit opens with a short list of these. Settings repeats it, and holds the world seed,
local time, passage of time and quality. The address bar always describes the current seed, view
and time, so copying it shares the exact place.

## How it works

A planet is built in two stages, because rivers and rain need to know about whole
continents while a hillside must appear in milliseconds.

**1. The atlas (once per seed, about 5 s in a worker).** A coarse simulation on a cube grid
with cells about 40 km wide: plates and crust, uplift, volcanoes, river erosion, drainage,
winds, rainfall and temperature. It yields smooth fields plus lists of rivers, lakes and
places worth visiting. This is why rivers run downhill to the sea, deserts sit behind
mountains, and snow follows height and latitude.

**2. Tiles (on demand, in a pool of workers).** `Terrain.evaluate(direction, spacing)` returns
the ground at any point, at any sampling distance. It bends and samples the atlas, then
adds relief from 56 km down to about 2 m, with gullies that follow the fall line of the
larger slopes. Tiles depend only on the seed and their address, never on where you have
been. Below 0.6 m the ground shader adds texture. Tiles about 600 m wide also carry the trees.

The heavy arithmetic is written twice, in TypeScript as the reference and in WebAssembly for
speed:

| Step | Reference | WebAssembly |
| --- | --- | --- |
| Reading the atlas; benches, dunes, shores, lakes and rivers | `ground.ts` | `groundWasm.ts` |
| Noise and gullies | `octaves.ts` | `octavesWasm.ts` |
| Slope and colour of every texel | `texels.ts`, `surface.ts` | `texelsWasm.ts` |
| Smaller copies of the textures (mipmaps) | `mipmaps.ts` | `mipmapsWasm.ts` |

Both versions do the same operations in the same order, so they agree to the last bit, and
browsers that lack WebAssembly vector instructions show the same planet, only more slowly.
`kernel.ts` picks one; `?kernel=js` in the address forces the TypeScript version. Both work in
one block of memory, laid out in `layout.ts`, which also holds the worker's copy of the atlas
(`atlasMemory.ts`). Volcanoes, one arctangent per axis and the planting of trees (`trees.ts`) run
in TypeScript for both.

```
seed ─▶ atlas worker ─▶ Atlas ─▶ tile workers ─▶ TileData ─▶ GPU slots ─▶ frame
                          │                                      ▲
                          └▶ weather map, destinations   quadtree chooses tiles
```

| Folder | What lives there |
| --- | --- |
| `src/core` | Seeded random numbers, vectors, latitude/longitude, cube-sphere mapping |
| `src/world` | The planet itself. No rendering code, so it also runs in tests and scripts |
| `src/world/atlas` | Stage 1: tectonics, hydrology, climate |
| `src/terrain` | Choosing, loading, fading and recycling tiles |
| `src/workers` | Worker entry points and their message types |
| `src/render` | Materials, atmosphere, stars, exposure |
| `src/render/clouds` | The weather map, the shape of clouds, and drawing them as sheets from afar and as a volume from close by |
| `src/render/weather` | Haze, fog in the valleys, and raindrops and snowflakes around the camera |
| `src/render/water` | Swell and breakers, the shore they follow, and what water reflects |
| `src/render/trees` | Models of five kinds of tree, pictures of them, and drawing the woods |
| `src/render/cover` | What covers the ground near the eye: grass, flowers, stones, and the models of shrubs, ferns, reeds, fallen trunks and rocks |
| `src/nav` | Camera, input, flights, discovery mode |
| `src/ui`, `src/app` | Interface; engine loop, clock, quality, links |

Some decisions worth knowing before changing things:

- **The same planet everywhere, to the last bit.** Browsers round `Math.sin`, `exp`, `atan`,
  `hypot` and others differently in the last digit, which was enough to shift a river on some
  seeds. `src/core/exact.ts` replaces them, using only operations that all must round alike.
  Code that shapes the planet has to use it; `tests/exact.test.ts` fails if `src/core` or
  `src/world` calls the built-in ones, and `npm run same-world` compares three browsers.
- **Frame rate caps.** Safari draws 30 frames a second at most in Low Power Mode. The governor
  learns the display's own pace, so that it does not blur the picture for nothing.
- **Shaders are deleted late.** `retire.ts` waits until the graphics chip has passed a marker.
  Deleting them at once made Chrome log errors whenever the chip lagged behind. They also stay
  for five seconds, so a change of quality finds its shaders ready instead of compiling them again.
- **The worker pool finds its own size.** It starts with two workers fewer than there are cores.
  While views load, `poolTuner.ts` lets two neighbouring counts take turns and compares how many
  tiles reach the screen per second. A larger count must be at least 6 % faster, because every
  worker keeps a 20 MB copy of the planet. The result is saved for the next visit and checked
  again after more tiles. A clear answer takes about 15 seconds of loading, a close one a minute
  or two. The settings panel shows the count in use; `?workers=4` fixes it.
  A worker gets work only once it says it is ready, and one whose file fails to load is replaced,
  so a lost download no longer keeps the page waiting. If none can start, the page says so.
- **Precision.** The camera is always at the origin. Tiles store 32-bit offsets from a
  64-bit centre, and depth is a reversed float buffer (logarithmic where unsupported).
- **One shape for all clouds.** `shape.ts` says how thick the cloud is at any place, from the weather
  map and two kinds of noise. The sheet seen from orbit, the volume seen from nearby and the shadows
  on the ground all ask it, so a cloud stays where it is on the way down. Between 170 and 90 km up
  the volume takes over from the sheet.
- **The weather decides what kind of cloud.** One channel of the weather map runs from flat layers (over
  cool sea and under closed cover in middle latitudes) past heaps to thunderheads (in muggy air near the
  equator and along the squall lines of cyclones). `buildOf()` turns it into heights, and `climb()` says how
  strong a cloud has to be to reach a height, and how fast that falls at most on the way of a ray. Rays
  take long steps on that promise, so a new kind of cloud needs a promise that holds, or clouds get combed edges.
- **High veils are slices.** While the camera is below 30 km, `decks.ts` takes samples between 10.0 and 11.4 km, and
  trails hang from them. Between 30 and 60 km up the slices close to the single sheet seen from orbit.
- **A quarter of the clouds per frame.** `volume.ts` follows rays at half resolution, and only one in
  four of those per frame. The rest comes from earlier frames, moved along with the camera and the
  wind. Anything that changes there has to be looked at in motion, not only in a still picture:
  mistakes show as trails, as cloud in front of branches, or, where remembered distances fall behind
  the camera on a fast way down, as dark bars. `npm run check -- clouds` looks for all of them.
- **Clouds part.** A camera that comes to rest inside a cloud would see nothing, so the cloud thins out
  up to the place it looks at, within two and a half seconds.
- **It rains where the clouds are thick.** The weather map decides, so rain moves with its clouds and lies
  where one saw them from orbit. `rainfall()` and `lowCover()` exist twice, in `shape.ts` for the shaders
  and in `clouds/weather.ts` for the page, which reads a small copy of the map (`CoverMap`) to grey the air
  below a closed cover and to name the weather in the readout. Temperature turns rain into snow.
- **Waves turn toward the shore.** A tile cannot see a coast beyond its own edge, so a worker measures how
  far every spot is from the shore, which way that lies, and how open the water is (`shoreMap.ts`, about
  50 ms): 1 km around the camera in steps of 8 m, and 6 km in steps of 48 m. Breakers follow those
  distances in `water/waves.ts`. They spill over where the water is about as deep as they are high, and are
  high on open coasts, low in bays and absent on ponds. The swell offshore runs with the prevailing
  wind that also shaped the climate. Its phase is kept at the camera, because flat waves do not fit around
  a globe. Within 360 m the surface itself rises and falls; farther off only its light does.
- **Water mirrors the last picture.** `water/mirror.ts` keeps it at half size with its distances, and a reflected
  ray is followed through it. Only what rises above the waves counts, or the sea would mirror itself. What
  lies outside the picture gives way to what is at its edge, and farther off to an even sky. The rougher the
  water, the taller something nearby has to be to show in it, so the open sea need not search at all.
- **Noise has to join between tiles.** Each tile knows its place in a repeating noise, so a pattern only runs
  on where whole waves fit into that repeat. `fit()` gives the nearest wavelength that does; use it for every
  pattern that is read relative to a tile. Straight lines on the sea came from this, and
  `tests/water.test.ts` finds wavelengths without it.
- **Tiles leave out what they do not need.** Code slows a graphics chip down even where it does not run, so the
  ground shader comes in three versions: for tiles without water, for tiles with water seen from so high up
  that no wave shows, and in full. The worker says whether a tile is dry. All three compile while the page
  loads, and `npm run check -- water` compares their pictures.
- **Fog lies in valleys, and where those are is worked out from the ground.** Near the ground the page asks a
  worker for a map of 96 × 96 km (`fogMap.ts`, about 50 ms): the height of the valley floors, and how deep fog
  fills them. Both depend on the place only, so a valley looks the same from wherever the map was made.
  `fogHour()` in `world/weather.ts` lets fog gather at night and lift in the morning.
- **Fog and distant rain are part of the cloud pass.** `marchMist()` in `volume.ts` follows the same rays below
  the clouds. A block of pixels shares one ray, so at the edge of a leaf `COMPOSE` limits what may lie in
  front of a pixel to what the air up to there can hold. Without that, bits of sky stuck to the leaves.
  Drops and flakes near the eye are drawn one by one in `drops.ts`, in a box that repeats.
- **Haze follows the climate.** `haziness()` gives up to 22 times the clearest air over rainforest and
  hardly any over desert. The tables of the atmosphere know only clear air; `marchAir()` adds the haze
  between the eye and what it sees, and it fades out between 20 and 220 km up. Ground nearby takes fewer
  steps through the air than ground far away, which paid for half of the cost.
- **No cracks or pops.** Shared edges are sampled at bit-identical points. Each tile also
  carries its parent's shape and texture and blends toward them with distance. A parent
  stays on screen until all of its visible children are ready.
- **Loading order.** `select()` in `quadtree.ts` ranks a tile by how large it looks and how close
  it is to the middle of the screen. The tiles that replace one share a rank, since none shows
  before all are there. It asks up to three levels ahead, so that workers do not wait for one
  level at a time. Once the picture is complete, it also fetches large tiles just outside it.
  Without them, a turn of the view brought in one missing tile and its huge parent covered the
  screen for a frame or two.
- **Workers make the mipmaps.** Leaving it to the graphics card cost 1.1 to 1.8 ms of the picture's
  time per tile in Chrome and Firefox (M1, Low Power Mode), so eight new tiles filled most of a
  frame. `mipmaps.ts` and its port take 0.1 ms on a worker, and sending a finished tile now costs
  0.4 ms. Distant ground also came out a little crisper.
- **Low ground mixes hill sizes.** Gullies follow the slope. While the largest hills, 56 km across,
  set it, gullies ran straight away from every summit and dry plains filled with the same flower.
  On calm ground large hills are now lower, and those of 7 km and less some 40 % higher
  (`YIELD` in `ground.ts`, `mixHills` and `mixPeaks` in `octaves.ts`). Mountains keep their shape,
  and so do shores, which owe their bays and islands to large hills.
  `tests/hills.test.ts` measures how strongly valleys point at one spot, and that hills remain.
- **Lakes end at contour lines.** On the 40 km grid rivers run straight, so they decide only how
  large a lake is. `fillLakes()` in `hydrology.ts` lets water rise from the deepest place on the
  river until the lake has that size, and `routeWater()` then lays the rivers out again, into the
  lake and out of it. When lakes were strips along their rivers, they looked like rulers.
- **Desert lakes are as large as their rivers can keep full.** `evaporation()` in `climate.ts` says
  what the air takes from open water. A lake grows only until that equals what flows in; then
  nothing leaves it, and its rivers end there. Lakes with an outlet pass on what is left. Around a
  closed lake lies a salt flat, limited to a rim: whole dry beds came to 300,000 km², thirty times
  the largest on Earth. The rims still reach 60,000 km², since cells are 40 km wide.
  The atlas keeps the salt as `CH.salt`, the height above the lake up to which the ground is salty.
  `ground.ts` levels the hills there and `saltFlat()` in `surface.ts` colours it.
- **Rivers find their level in the real ground.** The atlas knows heights every 40 km, but mountain
  detail moves the ground by more than a kilometre in between. Rivers that kept the atlas level ran
  along the top of walls or at the bottom of shafts. `riverLevels.ts` gives every point of a river, 8 km
  apart, a level of its own. It looks at the ground there, and every kilometre in between for inlets,
  lakes and deep hollows, and lowers the water where needed, never below the lake or sea it feeds. When
  it looked only at the points and drew straight lines between the grid's vertices, one stretch in 20
  crossed other water on a dam, up to a kilometre high. A river runs uphill in one case only: a lake further on
  lies higher than an inlet on the way, so the lake drains back toward the inlet. Looking this closely makes
  the page load 0.8 s later, 5.5 s instead of 4.7 s in Chrome on battery. The river part of `land()` in
  `ground.ts` then widens deep valleys until nearly all sides stay below 70°, and lets every river
  nearby shape the ground, so that valleys meet without steps. `tests/valleys.test.ts` holds the limits.
- **The atlas draws the axis of a river, the ground its course.** An atlas river has a point every 8 km
  or so. Along it runs a phase that grows by one per bend, and each point says how freely the river
  swings, how far it is split, how much of its fall it takes in steps, and whether it builds land into the
  sea. `meander.ts` turns that into bends. `land()` in `ground.ts` finds the nearest place on them and
  adds sandbars inside the bends, braids, falls and the plains of deltas. Bends belong to flat land,
  braids to steep rivers full of rubble, falls to hard steps. Waterfalls lie at the same heights
  everywhere, so rivers that meet agree on where they are.
- **Banks slope over 6 m.** A step from one sample to the next turns a diagonal bank into a staircase, and a
  strip of ground thinner than a sample into dashes. So banks run down to 15 cm above the water, and
  the bars of a river that hardly splits stay below it.
- **Deltas are more rivers.** Where a large river reaches the sea, `traceRivers()` in `buildAtlas.ts` ends it
  some way inland and adds up to five arms from there. Each builds a strip of land with an uneven
  edge, which is there whichever river is nearest. Other mouths widen toward the sea.
- **Every cell of the atlas lists the rivers that can shape its ground.** `findPassing()` in `passing.ts`
  makes these lists once. Before, each grid vertex held one river and a point looked at the vertices
  around it, so long arms of deltas ended at a ruler-straight line. `tests/rivers.test.ts` walks across
  rivers and halves every jump of the ground until half a metre is left: a slope shrinks, a cut stays.
- **Trees grow where the ground is painted as forest.** `trees.ts` reads the colours of the finished
  tile, so the woods seen from the air are those met on the way down. Climate picks the kind:
  broadleaf, conifer, rainforest giant, acacia or palm. Up to 90 m away on High they are models; beyond
  that, each is a picture from the nearest of 32 sides, taken of the models at start-up. With distance
  fewer are drawn, and the last ones take on the colour of the ground, which hides the edge of the
  woods at 3 to 4 km. No image or model is downloaded: leaves are drawn by `twigTexture.ts`.
- **Undergrowth is planted like the trees, on the finest tiles.** `undergrowth.ts` places bushes, heath,
  desert scrub, ferns, reeds, fallen trunks, boulders and crags by climate, slope and the ground's colours,
  exactly on the triangles that are drawn there. The same `Forest` class draws them. A family of plants
  (`plantKinds.ts`) says what differs: its kinds, their size, and how they sway. Every kind of plant has two
  shapes. Kind and shape share a byte with the direction, so a family has eight kinds at most.
- **Reeds** stand along fresh, quiet water, from 60 cm deep to 45 cm above it, in belts with gaps. The sea,
  salt lakes and rapids have none. Each patch has one sort, common reed or bulrush. The models reach below
  the water, but their pictures end at it: a picture stands a little before its plant, so the water there
  would not hide the foot.
- **Fallen trunks** lie only where the floor is painted as forest and damp enough, and in whichever of 16
  directions the ground fits them best. Where an end would hang in the air or sink in, there is none. They
  have no pictures, of which a trunk would fill only a thin strip. Instead, their models are drawn four times
  as far away as those of shrubs. One shape was torn out with its roots, the
  other broke and lies under moss.
- **Grass, flowers and small stones are not stored anywhere.** `plots.ts` finds the squares of the mesh near
  the eye on which something grows, and the shaders in `coverMaterial.ts` work out every blade, flower and
  stone from the number of its square. A tile only says how many flowers its climate allows (`bloomOf()`),
  and noise gathers seven sorts of them into drifts. They read the height, colour and shade of the ground there, so grass takes on
  the colour of the meadow it stands in. It thins out up to 80 m away on High, while the ground below
  loses the shade between the blades at the same rate, which hides the edge.
- **Buffers that change every frame go through `StreamAttribute`.** Updating a small buffer in place made
  Chrome wait for the picture before, which cost 3 to 6 ms. Fresh memory each time costs nothing.
- **New shaders are rehearsed.** `rehearse.ts` has the browser compile them while the planet loads. Before,
  the first grass of a descent stopped the picture for 0.15 s.
- **Mountains throw shadows through nested maps.** `shadows.ts` keeps up to nine square maps around
  the camera, each twice as wide as the one before, the largest 2,100 km to each side. For every
  spot they hold how high the shadow reaches above the ground there, once for the lower and once
  for the upper edge of the sun. That gives the half-shadow, wider the further its cause is away,
  and tells trees apart whose foot is in the shade but not their crown. The heights come from the
  tiles that are already loaded, so workers and tile data know nothing of shadows. A map is drawn
  anew when the sun or the camera has moved or better tiles have come, one per frame at most;
  in between, the shader moves the shadows on with the sun. `shadowFrames.ts` decides where maps
  lie and which tiles go into them. It has no graphics in it and is tested on its own. The plane
  that all maps lie on must touch the planet near the camera. After a flight halfway around it,
  the ground would otherwise stand on that plane like a wall and lie in its own shadow.
- **Trees throw shadows with their portraits.** Seen from the sun, a tree is one of the pictures it has
  anyway, so a map of thousands costs two triangles each. `treeShadows.ts` keeps four nested squares, 64 m
  to 4 km to each side, that look along the sun's rays, and uses three at a time. For every spot they hold
  how densely trees cover it and how far up the ray the topmost stands. `treeShade.ts` looks that up for the
  ground, the water and the trees themselves, whose crowns and trunks lie in the shade of others.
  Three things kept shadows from flickering: pictures fade into each other as the sun moves, the
  edge of a square follows the camera and not the last drawing, and on crowns shade sets in over half
  a tree's height. `treeFrames.ts` decides where the squares lie and when one is out of date.
- **Rivers and destinations live in warped space.** Atlas positions are not ground positions;
  use `Terrain.unwarp()` to convert. `places.ts` then finds the ground that is meant: a lake is
  looked at from its nearest shore, across the water, and an island from as far as its size asks for.
- **The graphics chip can go away.** Browsers take it back, above all from pages in the background,
  and everything on it is lost. `Engine` then drops all of it and builds the world again from the
  atlas. So whatever is drawn once and kept must be made by `World` or by `Engine.equip()`.
- **Changing generation changes every world.** Bump `GENERATOR_VERSION` in
  `src/world/config.ts` when published links should stop pretending to match.
- **Change ground, noise and colours in both places.** Each reference in the table above must
  stay in step with its port. `npm test` compares them bit by bit and fails at the smallest
  difference. There is no compiler to install: `src/core/wasm.ts` assembles the module while
  the planet is generated.
- **World variants** are a `WorldPreset` (radius, crust, relief, temperature, moisture…). Only
  the Earth-like one is tuned and exposed.

## Tests and tools

```bash
npm test                       # generation, exact functions, WebAssembly against TypeScript, tile edges, dry hills, valleys, rivers, trees, undergrowth, grass, shadows, lakes and salt flats, cloud noise, climate, hours and places of fog, distances to the shore, waves, mipmaps, loading order, worker pool, deleting shaders, navigation, links
npm run check -- ui            # real browser: every control, links, a new seed, a busy graphics chip
npm run check -- controls      # keys let go late, other keyboards, stray fingers, Escape, long names, the address while loading
npm run check -- recover       # the planet comes back after the browser takes the graphics chip away
npm run check -- zoom          # orbit to ground and back, with frame times and clearance
npm run check -- frames        # steady frame time at five heights
npm run check -- shadows       # shadow maps against rays followed to the sun, through the terrain and past trees, and after long flights
npm run check -- plants        # grass, flowers, stones, shrubs, reeds and fallen trunks where they belong, moving in the wind, without piling up memory
npm run check -- clouds        # near clouds match far ones, stay behind trees, end softly at slopes, leave no trails, stay closed on the way down, part around a resting camera
npm run check -- sky           # thunderheads over warm sea and flat layers over cool, high veils from every height, clouds in the shadow of mountains and by moonlight
npm run check -- weather       # fog at dawn and not at noon, haze by climate, rain and snow under thick cloud only
npm run check -- water         # waves break on open beaches only, rivers mirror the woods beside them, every version of the ground shader draws the same
npm run check -- soak          # accelerated discovery; watches memory and clearance
npm run check -- touch         # real multi-touch events on a phone-sized page (Chrome only)
npm run same-world             # is it the same planet in three browsers, in WebAssembly and in TypeScript?
npm run shots -- out meridian "peak:@summit/1,22000,68"    # screenshots of named places
npm run maps -- meridian       # diagnostic maps of the atlas
npm run bench                  # atlas and tile generation times, WebAssembly against TypeScript
npm run profile                # frame cost with cloud sheets, near clouds, shadows and terrain switched off
```

`check`, `shots` and `profile` drive an installed Google Chrome. Start the server first with
`npm run dev -- --port 5183`, or set `EARTH_URL` to another address. Run them one at a time, on
an otherwise idle computer: anything else that is busy distorts the timings.

| Variable | Effect |
| --- | --- |
| `EARTH_BROWSER=firefox` or `webkit` | Uses Firefox or Safari's engine, as packaged by Playwright (`npx playwright-core install firefox webkit`) |
| `EARTH_LACKS=EXT_clip_control,readPixels` | Hides graphics features, to run the paths taken by devices without them |
| `EARTH_DPR=2` | Imitates a high-density screen |
| `EARTH_QUALITY=low`, `medium` or `ultra` | Checks another quality than High |

## Measured performance

On an Apple M1 (8 cores), 1280 × 800 window at standard density, High quality, December 2026,
on battery in Low Power Mode. Expect better when plugged in. WebKit is Safari's engine; it
stops at 30 fps in Low Power Mode even on an empty page.

| | Chrome | Firefox | WebKit |
| --- | --- | --- | --- |
| First view of the default planet | 6 to 7 s | 8 to 9 s | 6 s |
| That view fully sharp | 9 to 10 s | 12 to 13 s | 8 s |
| Steady median, at all five heights tested | 60 fps | 60 fps | 30 fps (its cap) |
| Scrolling from orbit to 2 m above the ground: median | 16.7 ms | 16.7 ms | 34 ms |
| The same: 99 % of frames within | 83 ms | 67 ms | 58 to 112 ms |
| Sharp again after a jump | 2 to 8 s | 3 to 8 s | 2 to 5 s |

Making one tile on the same Mac on mains power, one worker busy (Firefox and WebKit report whole
milliseconds only):

| | Chrome | Firefox | WebKit |
| --- | --- | --- | --- |
| Ordinary ground, levels 8 and 11 | 7 ms | 7 to 8 ms | 8 ms |
| Whole continents and regions, levels 2 to 6 | 7 to 9 ms | 7 to 10 ms | 7 to 10 ms |
| Along a large river, levels 8 and 12 (before rivers had bends) | 8 to 9 ms | 9 to 10 ms | 9 to 10 ms |

In Node, bends, braids and deltas made tiles along large rivers 20 to 25 % slower, and the coarsest tiles of
all, level 2, 45 %; ordinary ground stayed the same. In TypeScript the same tiles take 17 to 26 ms (measured in Node). Low Power Mode made every tile
about 1.6 times slower when last measured, before the ground steps moved to WebAssembly.

How long a view of a new place takes to become sharp also depends on the number of workers. Mains
power, 14 places, each loaded once with either count, measured while tiles still took a third longer:

| | Chrome | Firefox | WebKit |
| --- | --- | --- | --- |
| Six workers, the first guess | 1.57 s | 1.70 s | 2.02 s |
| Eight workers | 1.39 s | 1.66 s | 1.74 s |
| Count the pool chose by itself | 8 | 6 | 8 |

The page takes in up to eight finished tiles per frame. On mains power a new place is then sharp
after 0.9 to 1.0 s in Chrome and 1.1 s in Firefox and WebKit. In Low Power Mode it takes 2.1 to
2.8 s with the six workers that the pool picks there; eight were clearly faster only in WebKit, by 13 %.

Frames during three long flights in Low Power Mode, before and after workers made the mipmaps
(WebKit stops at 30 fps there and was not compared):

| Share of frames | Chrome before | Chrome now | Firefox before | Firefox now |
| --- | --- | --- | --- | --- |
| Longer than 25 ms | 13 % | 9 % | 30 % | 22 % |
| Longer than 40 ms | 5.3 % | 3.0 % | 9.9 % | 2.5 % |

The middle of the picture comes first. Time until the middle third is sharp after a jump, on
average over six or nine places, not counting the 0.45 s in which new detail fades in:

| | Before | With the middle first |
| --- | --- | --- |
| Chrome, 1280 × 800, 8 workers | 0.6 s | 0.3 s |
| Chrome, 1280 × 800, 2 workers | 1.3 s | 0.6 s |
| Chrome, 1728 × 1000, 4 workers | 1.1 to 1.5 s | 0.6 to 0.7 s |
| Firefox and WebKit, 1280 × 800, 4 workers | 0.8 to 0.9 s | 0.4 s |

The slowest single jump took 1.0 s, or 1.2 s while the Mac was busy with something else. The whole
picture takes about as long as before.

The best count changes with whatever else the computer is doing, so expect other results on
other days.

In Chrome only:

| | |
| --- | --- |
| Discovery on fast-forward, 5 to 15 simulated minutes | script memory stays level; the tile cache keeps to its limit within 8 tiles, with eight workers (once it was 43 over on High, with room for 560) |
| Download | about 0.8 MB before compression |

On a high-density (Retina) screen, High draws 1.5 pixels per CSS pixel. On the same Mac on mains
power, one frame at full resolution takes this long in Chrome; 60 fps allows 16.7 ms:

| Window | Orbit | 2,500 km | Valley | Eye level |
| --- | --- | --- | --- | --- |
| 1280 × 800 | 10 ms | 14 ms | 13 ms | 15 ms |
| 1728 × 1000 | 14 ms | 22 ms | 23 ms | 28 ms |

Where that is too long, the frame governor lowers the resolution, in the larger window to 80 or
90 %, so the picture is softer. Turn off "Lower resolution when slow" in settings to trade speed
for sharpness. Low Power Mode has not been measured since these numbers improved.

Trees cost little, because they hide ground that is dearer to draw. One frame in Chrome, High,
1280 × 800, on battery in Low Power Mode while other programs were busy:

| View | Trees drawn | With trees | Without |
| --- | --- | --- | --- |
| Rainforest from 2 km | 58,000 | 20 ms | 21 ms |
| Rainforest from 300 m | 83,000 | 14 ms | 16 ms |
| Standing in a boreal forest | 98,000 | 21 ms | 17 ms |
| Savanna at eye level | 2,000 | 20 ms | 19 ms |

At twice the density no view was more than 1 ms slower with trees.

Shadows of mountains cost 1.2 to 1.5 ms of a frame near the ground, 0.6 ms from 600 km up and
nothing from orbit (Chrome, High, 1280 × 800, on battery in Low Power Mode, switched on and off in
turns within one page). Drawing one map takes about 1 ms. With the clock at its usual speed that
happens up to 30 times a second, and the frame rate was the same with and without.

Shadows of trees cost another 0.5 ms in a savanna and 1.0 ms above dense forest, and 1.6 ms there on
Ultra. That was switched on and off in turns too, but on mains power; Low Power Mode has not been
measured. Drawing one map takes 0.1 to 0.8 ms, up to ten times a second in a still view.

Grass, stones, shrubs, a second shape per tree, wind and finer soil together make a frame at eye level
1 to 3 ms longer. Chip time of whole frames, the published version before them against this one, in
turns (Chrome, High, 1280 × 800, on battery in Low Power Mode while other programs were busy):

| View from 2 m up | Before | With ground cover |
| --- | --- | --- |
| Grassland | 15 ms | 16 to 17 ms |
| Desert | 15 ms | 16 ms |
| Tundra | 15 ms | 18 ms |
| Forest | 23 ms | 25 to 26 ms |

Neither version held 60 frames a second in these views in that mode. On mains power (January 2027, with
reeds, flowers and trunks, at full resolution) grassland, desert, tundra and a lake shore hold 60, and
dense forest 45 to 51. There the governor lowers the resolution for visitors.

Reeds make a frame on a lake shore 2.6 ms longer, because they fill a part of the view that was empty. In a
mountain meadow full of flowers, among fallen trunks in a wood and above a river with reeds, the
difference was less than 1 ms (Chrome, High, 1280 × 800, in turns with the version before, on mains power
while other programs were busy).

Clouds with depth make a frame up to 2.4 ms longer, most of all from close above them. Whole frames,
the version with two flat sheets of cloud against this one (Chrome, High, 1280 × 800, on mains power):

| View | Before | With volume |
| --- | --- | --- |
| Beside a cloud bank, 2.3 km up | 14.8 ms | 17.2 ms |
| Above broken clouds, 10 km up | 13.5 ms | 13.4 ms |
| Plain with clouds in the sky | 16.4 ms | 17.5 ms |
| Straight down from 100 km | 8.5 ms | 10.0 ms |

With the governor on, as visitors have it, both versions ran at 59 to 60 frames a second in the first
three views, and at 46 to 60 on a high-density screen. In Low Power Mode the first view takes 26 ms
instead of 23.

Kinds of cloud, veils with depth and mountain shadows on clouds (January 2027) add up to 1.1 ms to that in
seven of eight views: among and above thunderheads, over flat layers and heaps, under and above veils, and in
a rainy forest. From 14 km up over water it is 3.8 ms (20.2 to 23.8), because the version before drew no
veils there by mistake (Chrome, High, 1280 × 800, in turns with that version, on battery).

Weather makes a frame 1 to 3.5 ms longer in Low Power Mode. Whole frames, the version before it against
this one, in turns (Chrome, High, 1280 × 800, on battery in Low Power Mode, other programs running):

| View | Before | With weather |
| --- | --- | --- |
| Orbit, no weather to see | 13.8 ms | 14.9 ms |
| Mountain valley at eye level | 25.9 ms | 27.2 ms |
| Just above thick fog | 29.8 ms | 32.2 ms |
| Valley full of fog, 3.7 km up | 23.6 ms | 27.1 ms |
| Rainforest in the rain | 31.1 ms | 33.4 ms |
| Tundra in falling snow | 23.4 ms | 25.9 ms |

At eye level neither version reaches 60 frames a second at full resolution in that mode, so
`npm run check -- frames` can fail there.

Water makes a frame up to 4.5 ms longer, most of all where a coast fills the view. Whole frames, the version
before it against this one, in turns (Chrome, High, 1280 × 800, on mains power, other programs running):

| View | Before | With waves and reflections |
| --- | --- | --- |
| Orbit | 10.8 ms | 10.2 ms |
| Mountain slope at eye level, no water near | 18.4 ms | 19.5 ms |
| Valley with a river, 4 km away | 18.0 ms | 20.1 ms |
| River that mirrors a forest, eye level | 18.4 ms | 21.0 ms |
| Open sea, 60 m up | 16.7 ms | 20.1 ms |
| Rocky cove with surf, eye level | 17.4 ms | 21.6 ms |
| Forest coast, 1.5 km away | 21.2 ms | 25.6 ms |

These frames wait for the graphics chip to finish, which takes longer than drawing them one after another.
With the governor on, as visitors have it, the cove ran at 60 frames a second in both versions, and the forest
coast at 49 instead of 54, at 90 % of the resolution.

## Current limitations

- **Plants repeat.** Every kind of tree, shrub and rock has two shapes, turned, stretched and scaled.
  Grass is of one kind everywhere, and flowers are of the same seven sorts on every continent. Shadows do
  not sway with the plants.
- **Grass ends** 32 to 110 m away, depending on the quality, and shrubs at about 300 to 900 m. Low, flat
  light can still show where. Flowers end with the grass, and fallen trunks 48 to 180 m away. Nothing grows
  below water or floats on it, and no driftwood or shells lie on beaches.
- **Shadows of trees** are the outlines of pictures from eight sides and four heights, so up close they
  do not match every branch. During a fast descent they follow new trees with a delay of up to a tenth
  of a second. They fade out with the trees, on High between about 1 and 2.5 km, where a pattern
  darkens the floor of a forest instead. Mountains shade clouds, but neither they nor trees shade haze, and
  trees do not shade clouds.
- **Clouds** have depth below about 170 km, and the high veils below 60 km. On the way down between 170 and
  120 km, soft edges turn firm and small gaps can close. In fast flight their edges are a little softer.
  Each cloud keeps its kind and size: heaps do not grow into thunderheads during the day. Where a flat
  cloud meets a slope it ends in a sharp line, like a lake at its shore.
- **Weather** is a matter of place and hour: rain falls below every thick cloud and nowhere else, without
  thunder, wind or a front passing. Fog lies only in valleys; there is none over the sea. Rain and fog in
  sight reach 170 km at most. Wet ground, puddles and fresh snow appear and vanish with the cloud above,
  and snow settles on the ground but not on trees, grass or rocks. Rivers and lakes do not freeze or swell.
- **Water** reflects only what is in the picture: looking down at a lake, it shows an even sky instead of the
  mountains behind you. Rough water mirrors the sky and the horizon but nothing nearby, and Low quality has no
  reflections. Waves rise only within 360 m of the camera and pass through rocks without a splash. There are
  no tides and no whitecaps on the open sea.
- **Rivers** wind, split, fall and build deltas, but there are no oxbow lakes, no mist over waterfalls, and
  their water does not visibly flow. Every braid has the same kind of pattern. About one river stretch in
  200 still crosses a narrow hollow or a crater on a dam.
- **Dry hills** can still show a faint star of gullies here and there from about 200 km up.
- **Tiles sharpen gradually.** After a long jump the middle is sharp within about a second on the
  Mac above, fade included, but the edges take up to twice as long with few workers or in large
  windows. A quick turn of the view can still show coarse ground for a frame.
- **Safari's engine pauses once** for about 0.3 s on most long descents. The cause is not known yet.
- **Sea ice, lakes and seasons** do not change with time. Night has moonlight but no moon.
- **Tested on one Mac only.** Chrome, Firefox and WebKit (the engine inside Safari) pass the
  same checks there. Safari itself, Windows, Android and iPhone are untested; phone layout,
  touch and missing graphics features were only imitated in Chrome.

See [BACKLOG.md](BACKLOG.md) for what comes next.

## Licences

This project is under the [MIT licence](LICENSE).

The site contains three.js (MIT) and the typeface Instrument Sans (SIL Open Font License 1.1). The
build collects their licence texts in `licences.txt`, which Settings links to; a new entry under
`dependencies` in `package.json` is included by itself.
