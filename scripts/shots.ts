/** Screenshots at named views: tsx scripts/shots.ts <outDir> <seed> <name:lat,lon,range[,tilt[,heading[,local]]]> …
 *  A place can stand in for coordinates: name:@volcano/2,range,… is the second volcano found.
 *  Flags: --ui, --no-clouds, --size=390x844, --quality=low */
import { mkdirSync } from 'node:fs';
import { goTo, openBrowser, openPage } from './browser';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const showUi = process.argv.includes('--ui');
const noClouds = process.argv.includes('--no-clouds');
const flag = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
const [width, height] = (flag('size') ?? '1280x800').split('x').map(Number);
const [out, seed, ...views] = args;
mkdirSync(out, { recursive: true });
const browser = await openBrowser();
const page = await openPage(browser, seed, width, height, flag('quality')).catch(async (e: Error) => {
  console.error(e.message);
  await browser.close();
  process.exit(1);
});
if (!showUi) await page.addStyleTag({ content: '#ui{display:none}' });
if (noClouds) await page.evaluate(() => { window.__earth!.engine.cloudsVisible = false; });
for (const v of views) {
  const [name, spec] = v.split(':');
  const fields = spec.split(',');
  if (fields[0].startsWith('@')) {
    const [kind, index] = fields[0].slice(1).split('/');
    const dir = await page.evaluate(([kind, index]) => window.__earth!.engine.world!.atlas.pois.filter((p) => p.kind === kind)[+(index ?? 1) - 1]?.dir, [kind, index]);
    if (!dir) {
      console.log(`${name}: no such place`);
      continue;
    }
    fields.splice(0, 1, String(Math.asin(dir[1]) * 57.29578), String(Math.atan2(dir[0], dir[2]) * 57.29578));
  }
  const [lat, lon, range, tilt, heading, local] = fields.map(Number);
  const ms = await goTo(page, { seed, lat, lon, range, tilt, heading, local }).catch((e) => `TIMEOUT ${String(e).slice(0, 80)}`);
  await page.screenshot({ path: `${out}/${name}.png` });
  const s = await page.evaluate(() => ({ ...window.__earth!.engine.world!.terrain.stats, ms: window.__earth!.engine.governor.frameMs, alt: window.__earth!.engine.nav!.altitude }));
  console.log(`${name}: settled ${ms} ms, ${s.drawn} drawn, ${s.resident} resident, tile ${s.meanTileMs.toFixed(0)} ms, frame ${s.ms.toFixed(1)} ms, alt ${(s.alt / 1000).toFixed(2)} km`);
}
await browser.close();
