// Draws the scenes of test/browser/scenes.ts in Chrome, and checks the colors of the pixels.
// Set CHROME_PATH if Chrome is not found.
import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

type Result = {
  readonly checks: readonly {readonly name: string; readonly actual: unknown; readonly expected: unknown}[];
  readonly errors: readonly string[];
};

const FOX = join(import.meta.dir, '../examples/models/fox');
const TIMEOUT = 30_000;
const CHROME_PATHS = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
];

const findChrome = (): string => {
  const path = CHROME_PATHS.find((candidate) => candidate && existsSync(candidate));
  if (!path) {
    throw new Error('Chrome was not found. Set its path to CHROME_PATH.');
  }
  return path;
};

const bundleScenes = async (): Promise<string> => {
  const {outputs} = await Bun.build({entrypoints: [join(import.meta.dir, '../test/browser/scenes.ts')], target: 'browser'});
  return outputs[0].text();
};

/** The child processes of Chrome hold its files for a while after it exits */
const removeProfile = async (path: string): Promise<void> => {
  for (let attempt = 0; attempt < 25; attempt++) {
    try {
      rmSync(path, {recursive: true, force: true});
      return;
    } catch {
      await Bun.sleep(200);
    }
  }
  console.warn(`Could not delete ${path}`);
};

const runInChrome = async (script: string): Promise<Result> => {
  const {promise, resolve, reject} = Promise.withResolvers<Result>();
  const server = Bun.serve({
    port: 0,
    routes: {
      '/': new Response('<!DOCTYPE html><body><script type="module" src="/scenes.js"></script>', {headers: {'content-type': 'text/html'}}),
      '/scenes.js': new Response(script, {headers: {'content-type': 'text/javascript'}}),
      '/Fox.gltf': new Response(Bun.file(join(FOX, 'Fox.gltf'))),
      '/Fox.bin': new Response(Bun.file(join(FOX, 'Fox.bin'))),
      '/Texture.png': new Response(Bun.file(join(FOX, 'Texture.png'))),
      '/result': async (request) => {
        resolve(await request.json() as Result);
        return new Response();
      },
    },
    fetch: () => new Response(null, {status: 404}),
  });
  const profile = mkdtempSync(join(tmpdir(), 'gpusophila-chrome-'));
  const chrome = Bun.spawn([
    findChrome(), '--headless=new', '--no-first-run', '--enable-unsafe-webgpu', '--force-device-scale-factor=2',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, server.url.href,
  ], {stdout: 'ignore', stderr: 'ignore'});
  const timer = setTimeout(() => reject(new Error(`Chrome sent no result in ${TIMEOUT / 1000} seconds`)), TIMEOUT);

  try {
    return await promise;
  } finally {
    clearTimeout(timer);
    chrome.kill();
    await chrome.exited;
    await server.stop(true);
    await removeProfile(profile);
  }
};

const {checks, errors} = await runInChrome(await bundleScenes());
const failed = checks.filter(({actual, expected}) => !Bun.deepEquals(actual, expected));
for (const {name, actual, expected} of failed) {
  console.error(`✗ ${name}\n    expected ${JSON.stringify(expected)}\n    actual   ${JSON.stringify(actual)}`);
}
for (const error of errors) {
  console.error(`✗ ${error}`);
}
if (failed.length > 0 || errors.length > 0 || checks.length === 0) {
  process.exitCode = 1;
} else {
  console.log(`All ${checks.length} checks passed in Chrome`);
}
