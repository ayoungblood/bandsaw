# bandsaw

A transcription helper: slow audio down without changing pitch, loop sections, scrub tiny slices, read the pitch at any
point, find the tempo, notes and chords, and separate stems. Everything runs in the browser; files never leave the device.

Built with [Astro](https://astro.build/) and vanilla TypeScript. Requirements and design notes are in `docs/`.

## Development

Requires Node.js 22.12 or newer.

```sh
npm install
npm run dev     # http://localhost:4321/bandsaw/
npm run check   # Astro and TypeScript diagnostics
npm test        # Unit tests
npm run build   # Static site in dist/
npm run preview # Serve dist/ locally
```

Browser tests use an installed Google Chrome plus project-local Playwright Firefox and WebKit, and start their own dev
server on port 4399:

```sh
PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install firefox webkit  # once
npm run test:browser
```

## Hosting (GitHub Pages)

`.github/workflows/deploy.yml` tests, builds and deploys `dist/` on every push to `main`. In the repository settings, set
Pages > Source to "GitHub Actions". The site is served from `https://<user>.github.io/<repo>/`, so `base` in
`astro.config.mjs` must match the repository name (currently `/bandsaw`).

Stem separation's multithreaded WASM needs cross-origin isolation, and GitHub Pages can't send the COOP/COEP headers.
`public/coi-serviceworker.js` adds them with a service worker: the first visit registers it and reloads once. A hard
refresh (Shift-reload) bypasses the worker, so that load runs non-isolated (single-threaded WASM) until the next normal
load. Safari doesn't support COEP `credentialless`, so it stays single-threaded either way. The dev and preview servers
send the headers directly.

## License

The code is released under the [MIT License](LICENSE).

The fonts in `fonts/` (Baar Metanoia, Baar Antropos and Baar Philos) are third-party freeware and are **not** covered by the MIT
license; see the `info.txt` beside each. The stem separation models are not part of this repository: they are downloaded
at runtime from Hugging Face and carry their own licenses (Demucs itself is MIT).
