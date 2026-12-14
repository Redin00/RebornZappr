import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import topLevelAwait from "vite-plugin-top-level-await";
import { handleHlsProxyRequest } from "./scripts/hls-proxy.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));

const attachHlsProxyMiddleware = (middlewares) => {
    middlewares.use("/api/hls-proxy", async (req, res) => {
        const fullUrl = `http://localhost${req.originalUrl || req.url}`;
        const webResp = await handleHlsProxyRequest(fullUrl, req.method || "GET");
        res.statusCode = webResp.status;
        webResp.headers.forEach((value, key) => res.setHeader(key, value));
        if (req.method === "HEAD" || webResp.status === 204) {
            res.end();
            return;
        }
        const buf = Buffer.from(await webResp.arrayBuffer());
        res.end(buf);
    });
};

const hlsProxyPlugin = () => ({
    name: "hls-proxy-middleware",
    configureServer(server) {
        attachHlsProxyMiddleware(server.middlewares);
    },
    configurePreviewServer(server) {
        attachHlsProxyMiddleware(server.middlewares);
    },
});

export default {
    server: {
        host: '0.0.0.0',
        port: 10000,
        allowedHosts: true
    },
    preview: {
        host: '0.0.0.0',
        port: 4173,
        allowedHosts: true
    },
    build: {
        target: "chrome51",
        rollupOptions: {
            input: {
                main: resolve(__dirname, "index.html"),
                offlinePWA: resolve(__dirname, "offline-pwa.html"),
                privacy: resolve(__dirname, "privacy.html"),
            },
        }
    },
    plugins: [
        hlsProxyPlugin(),
        topLevelAwait()
    ]
}
