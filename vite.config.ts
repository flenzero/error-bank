import vinext from "vinext";
import { defineConfig } from "vite";
import hostingConfig from "./.openai/hosting.json";
import { sites } from "./build/sites-vite-plugin";

const SITE_CREATOR_PLACEHOLDER_DATABASE_ID =
  "00000000-0000-4000-8000-000000000000";

const { d1, r2 } = hostingConfig;

// macOS Seatbelt blocks FSEvents, so Codex previews need polling for HMR.
const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === "seatbelt";
const WORKER_VAR_NAMES = [
  "AI_PROVIDER",
  "AI_TEXT_PROVIDER",
  "AI_IMAGE_PROVIDER",
  "DEEPSEEK_BASE_URL",
  "DEEPSEEK_MODEL",
  "OPENAI_MODEL",
  "GEMINI_MODEL",
] as const;

function getD1DatabaseConfig(binding: string) {
  return {
    binding,
    database_name: process.env.CLOUDFLARE_D1_DATABASE_NAME ?? "site-creator-d1",
    database_id:
      process.env.CLOUDFLARE_D1_DATABASE_ID ??
      SITE_CREATOR_PLACEHOLDER_DATABASE_ID,
  };
}

function getWorkerVars() {
  return Object.fromEntries(
    WORKER_VAR_NAMES.flatMap((name) => {
      const value = process.env[name];
      return value ? [[name, value]] : [];
    }),
  );
}

const localBindingConfig = {
  main: "./worker/index.ts",
  vars: getWorkerVars(),
  // Keep Gemini calls out of blocked Cloudflare colos (e.g. HKG).
  placement: {
    hostname: "generativelanguage.googleapis.com",
  },
  routes: process.env.CLOUDFLARE_WORKER_CUSTOM_DOMAIN
    ? [
        {
          pattern: process.env.CLOUDFLARE_WORKER_CUSTOM_DOMAIN,
          custom_domain: true,
        },
      ]
    : [],
  ai: {
    binding: "AI",
  },
  d1_databases: d1
    ? [getD1DatabaseConfig(d1)]
    : [],
  r2_buckets: r2
    ? [
        {
          binding: r2,
          bucket_name: "site-creator-r2",
        },
      ]
    : [],
};

export default defineConfig(async () => {
  // Keep Wrangler and Miniflare state project-local. These are non-secret tool
  // settings; application environment belongs in ignored `.env*` files.
  process.env.WRANGLER_WRITE_LOGS ??= "false";
  process.env.WRANGLER_LOG_PATH ??= ".wrangler/logs";
  process.env.MINIFLARE_REGISTRY_PATH ??= ".wrangler/registry";

  // Wrangler snapshots its log path while the Cloudflare plugin is imported.
  const { cloudflare } = await import("@cloudflare/vite-plugin");

  // One id per build, compiled into both the browser bundle and the worker
  // (lib/buildId.ts), so a page open since an earlier deploy notices it.
  const buildId = process.env.APP_BUILD_ID || new Date().toISOString();

  return {
    define: {
      __APP_BUILD_ID__: JSON.stringify(buildId),
    },
    server: isCodexSeatbeltSandbox
      ? { watch: { useFsEvents: false, usePolling: true } }
      : undefined,
    // Use ORT's non-bundled build so the ~26MB WASM is fetched from CDN
    // (ppu-paddle-ocr sets jsDelivr wasmPaths). Bundling it exceeds CF's 25MiB asset limit.
    resolve: {
      conditions: ["onnxruntime-web-use-extern-wasm"],
    },
    optimizeDeps: {
      exclude: ["ppu-paddle-ocr", "onnxruntime-web"],
    },
    ssr: {
      external: ["ppu-paddle-ocr", "onnxruntime-web"],
      resolve: {
        conditions: ["onnxruntime-web-use-extern-wasm"],
      },
    },
    plugins: [
      vinext(),
      sites(),
      cloudflare({
        viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
        config: localBindingConfig,
      }),
      {
        name: "strip-ort-wasm-assets",
        generateBundle(_options, bundle) {
          for (const fileName of Object.keys(bundle)) {
            if (/\.wasm$/i.test(fileName) && /ort-wasm/i.test(fileName)) {
              delete bundle[fileName];
            }
          }
        },
      },
    ],
  };
});
