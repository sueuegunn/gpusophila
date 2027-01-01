<p align="center">
  <img src="assets/icon.svg" width="200" alt="">
</p>
<h1 align="center">gpusophila</h1>

**WebGPU rendering library implemented with TypeScript.**

Pronounced as **"Gypsophila"** ( dʒɪpˈsɒfɪlə / ジプソフィラ ).

The name is a play on *Gypsophila*, the flower known as baby's breath (カスミソウ), with its beginning replaced by **GPU**. The spelling changes, but the pronunciation stays the same.

Built on top of [mathue](https://github.com/sueuegunn/mathue).

## Documents

- [Guide](docs/guide.md): how to use it, and the rules for speed
- Examples: [a box](examples/box/main.ts) and [glTF models](examples/fox/main.ts)

## Development

Requires [Bun](https://bun.sh), and [Node.js](https://nodejs.org) to measure memory allocation.

```bash
bun install
bun run check # typecheck, test, build and measure memory allocation
bun run check:browser # check what is drawn in Chrome
bun run example # serve the examples
```
