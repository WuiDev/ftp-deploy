// Bundles the action into a single CommonJS file that GitHub runs directly.
import { build } from "esbuild";

await build({
  entryPoints: ["src/main.ts"],
  outfile: "dist/index.cjs",
  bundle: true,
  platform: "node",
  target: "node24",
  format: "cjs",
  legalComments: "external",
  logLevel: "info",
});
