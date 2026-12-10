import { defineConfig } from 'tsdown'

// The bot is an application: one CommonJS bundle with the CLI as entry.
// Dependencies stay external (native addons can't be bundled).
export default defineConfig({
  entry: { cli: './src/app/cli.ts' },
  format: ['cjs'],
  dts: false,
  sourcemap: true,
  clean: true,
  hash: false,
})
