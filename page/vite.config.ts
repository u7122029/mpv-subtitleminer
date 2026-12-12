import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { viteSingleFile } from 'vite-plugin-singlefile'
import { readFileSync } from 'node:fs'

// The page shows its version (and compares it with the server's and the latest release), so
// take it from Cargo.toml, the one place the version is set.
const cargoToml = readFileSync(new URL('../Cargo.toml', import.meta.url), 'utf8')
const version = /^version\s*=\s*"([^"]+)"/m.exec(cargoToml)?.[1] ?? '0.0.0'

export default defineConfig({
  plugins: [vue(), viteSingleFile()],
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    // The bundled Anki note types live in ../anki.
    fs: { allow: ['..'] },
  },
})
