import { defineConfig } from "@rsbuild/core";
import { pluginReact } from "@rsbuild/plugin-react";
import { tanstackRouter } from "@tanstack/router-plugin/rspack";

export default defineConfig({
  plugins: [pluginReact()],
  html: {
    title: "MDCx Studio",
  },
  tools: {
    rspack: {
      plugins: [tanstackRouter({ target: "react", autoCodeSplitting: true })],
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
