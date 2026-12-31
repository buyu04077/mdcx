import { defineConfig } from "@rsbuild/core";
import { pluginReact } from "@rsbuild/plugin-react";
import { tanstackRouter } from "@tanstack/router-plugin/rspack";

export default defineConfig({
  plugins: [pluginReact()],
  html: {
    title: "MDCx Studio",
    meta: {
      viewport: "width=device-width, initial-scale=1.0, maximum-scale=1.0, viewport-fit=cover",
      "apple-mobile-web-app-capable": "yes",
      "mobile-web-app-capable": "yes",
      "apple-mobile-web-app-status-bar-style": "default",
    },
  },
  tools: {
    rspack: {
      plugins: [tanstackRouter({ target: "react", autoCodeSplitting: true })],
    },
  },
  performance: {
    chunkSplit: {
      strategy: "split-by-experience",
      forceSplitting: {
        "lib-mui": /[\\/]node_modules[\\/]@mui[\\/]/,
        "lib-rjsf": /[\\/]node_modules[\\/]@rjsf[\\/]/,
        "lib-ajv": /[\\/]node_modules[\\/]ajv/,
      },
    },
  },
  source: {
    define: {
      "import.meta.env.PUBLIC_DEV_API_URL": JSON.stringify(
        process.env.PUBLIC_DEV_API_URL ?? "http://localhost:8000",
      ),
      "import.meta.env.PUBLIC_DEV_WS_URL": JSON.stringify(
        process.env.PUBLIC_DEV_WS_URL ?? "ws://localhost:8000",
      ),
      "import.meta.env.PUBLIC_DEV_ENABLE_WS": JSON.stringify(
        process.env.PUBLIC_DEV_ENABLE_WS ?? "true",
      ),
    },
  },
  server: {
    port: 3010,
  },
});
