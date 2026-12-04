import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

describe('Calendar cold-start dependency', () => {
  it('exposes Calendar and JWT without loading the full Google API registry', () => {
    const entry = createRequire(import.meta.url).resolve('googleapis/build/src/apis/calendar/index.js');
    const output = execFileSync(process.execPath, ['-e', `
      const google = require(process.argv[1]);
      const calendar = google.calendar({ version: 'v3' });
      console.log(JSON.stringify({
        eventsList: typeof calendar.events.list,
        jwt: typeof google.auth.JWT,
        fullRegistryLoaded: Object.keys(require.cache).some(path =>
          /googleapis\\/build\\/src\\/(index|googleapis)\\.js$/.test(path)),
      }));
    `, entry], { encoding: 'utf8', timeout: 15_000 });
    expect(JSON.parse(output)).toEqual({
      eventsList: 'function',
      jwt: 'function',
      fullRegistryLoaded: false,
    });
  });
});
