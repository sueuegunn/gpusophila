// Serves the demo. Set PORT to change the port.
import {join, normalize, sep} from 'node:path';
import index from './index.html';

const MODELS = join(import.meta.dir, 'models');

const serveModel = async (request: Request): Promise<Response> => {
  const path = normalize(join(MODELS, decodeURIComponent(new URL(request.url).pathname).slice('/models'.length)));
  const file = Bun.file(path);
  if (!path.startsWith(MODELS + sep) || !await file.exists()) {
    return new Response('Not found', {status: 404});
  }
  return new Response(file);
};

const server = Bun.serve({
  port: process.env.PORT ?? 3000,
  // only this computer can open it
  hostname: 'localhost',
  routes: {'/': index, '/models/*': serveModel},
  // rebuilds when the page is reloaded, without keeping a connection to the page
  development: {hmr: false},
});
console.log(`Demo: ${server.url}`);
