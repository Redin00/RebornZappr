const USER_AGENT =
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Range",
};

const PROXY_PATH = "/api/hls-proxy";

const isBlockedHostname = (hostname) => {
    const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!h || h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) {
        return true;
    }
    if (h === "::1" || h === "0.0.0.0" || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80:")) {
        return true;
    }
    const ipv4 = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
    if (ipv4) {
        const [, a, b] = ipv4.map(Number);
        if (
            a === 10 ||
            a === 127 ||
            a === 0 ||
            (a === 169 && b === 254) ||
            (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 168) ||
            (a === 100 && b >= 64 && b <= 127)
        ) {
            return true;
        }
    }
    return false;
};

const toProxyUrl = (absUrl) => `${PROXY_PATH}?url=${encodeURIComponent(absUrl)}`;

const isPlaylistUrl = (urlStr) => {
    try {
        const p = new URL(urlStr).pathname.toLowerCase();
        return p.endsWith(".m3u8") || p.endsWith(".m3u");
    } catch {
        return false;
    }
};

const resolveRelative = (rawUri, baseUrl) => {
    try {
        return new URL(rawUri.trim(), baseUrl).toString();
    } catch {
        return rawUri;
    }
};

const rewriteTagUri = (line, baseUrl) => {
    const uriMatch = line.match(/URI="([^"]+)"/);
    if (!uriMatch) return line;

    const abs = resolveRelative(uriMatch[1], baseUrl);
    const shouldProxy =
        line.startsWith("#EXT-X-KEY") ||
        ((line.startsWith("#EXT-X-MEDIA") || line.startsWith("#EXT-X-I-FRAME-STREAM-INF")) &&
            isPlaylistUrl(abs));

    const replacement = shouldProxy ? toProxyUrl(abs) : abs;
    return line.replace(`URI="${uriMatch[1]}"`, `URI="${replacement}"`);
};

const rewriteM3u8Manifest = (text, baseUrl) => {
    const lines = text.split(/\r?\n/);
    const out = [];
    let nextLineIsStreamPlaylist = false;

    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) {
            out.push(line);
            continue;
        }
        if (trimmed.startsWith("#")) {
            nextLineIsStreamPlaylist = trimmed.startsWith("#EXT-X-STREAM-INF");
            if (trimmed.includes('URI="')) {
                out.push(rewriteTagUri(trimmed, baseUrl));
            } else {
                out.push(line);
            }
            continue;
        }

        const abs = resolveRelative(trimmed, baseUrl);
        if (nextLineIsStreamPlaylist || isPlaylistUrl(abs)) {
            out.push(toProxyUrl(abs));
        } else {
            out.push(abs);
        }
        nextLineIsStreamPlaylist = false;
    }

    return out.join("\n");
};

const buildUpstreamHeaders = (targetUrl) => {
    const headers = {
        "User-Agent": USER_AGENT,
        Accept: "*/*",
    };
    try {
        const host = new URL(targetUrl).hostname.toLowerCase();
        if (host.endsWith("pluto.tv") || host === "jmp2.uk") {
            headers.Origin = "https://pluto.tv";
            headers.Referer = "https://pluto.tv/";
        }
    } catch {
        // Ignore malformed hostname
    }
    return headers;
};

export const handleHlsProxyRequest = async (requestUrl, method = "GET") => {
    if (method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const parsedReq = new URL(requestUrl);
    const targetParam = parsedReq.searchParams.get("url");
    if (!targetParam) {
        return new Response("Missing url query parameter", { status: 400, headers: CORS_HEADERS });
    }

    let targetUrl;
    try {
        targetUrl = new URL(targetParam);
    } catch {
        return new Response("Invalid url parameter", { status: 400, headers: CORS_HEADERS });
    }

    if (targetUrl.protocol !== "http:" && targetUrl.protocol !== "https:") {
        return new Response("Unsupported URL scheme", { status: 400, headers: CORS_HEADERS });
    }
    if (isBlockedHostname(targetUrl.hostname)) {
        return new Response("Blocked target host", { status: 403, headers: CORS_HEADERS });
    }

    try {
        const upstream = await fetch(targetUrl.toString(), {
            method: method === "HEAD" ? "HEAD" : "GET",
            headers: buildUpstreamHeaders(targetUrl.toString()),
            redirect: "follow",
        });

        const finalUrl = upstream.url || targetUrl.toString();
        const contentType = upstream.headers.get("content-type") || "";
        const respHeaders = new Headers(CORS_HEADERS);
        respHeaders.set("Cache-Control", "no-store");

        if (method === "HEAD") {
            if (contentType) respHeaders.set("Content-Type", contentType);
            return new Response(null, { status: upstream.status, headers: respHeaders });
        }

        const isManifestType =
            contentType.toLowerCase().includes("mpegurl") || isPlaylistUrl(finalUrl);

        if (isManifestType) {
            const text = await upstream.text();
            if (text.trimStart().startsWith("#EXTM3U")) {
                const rewritten = rewriteM3u8Manifest(text, finalUrl);
                respHeaders.set("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
                return new Response(rewritten, { status: upstream.status, headers: respHeaders });
            }
            respHeaders.set("Content-Type", contentType || "text/plain; charset=utf-8");
            return new Response(text, { status: upstream.status, headers: respHeaders });
        }

        const rawBuf = await upstream.arrayBuffer();
        const preview = new TextDecoder().decode(rawBuf.slice(0, 16));
        if (preview.trimStart().startsWith("#EXTM3U")) {
            const fullText = new TextDecoder().decode(rawBuf);
            const rewritten = rewriteM3u8Manifest(fullText, finalUrl);
            respHeaders.set("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
            return new Response(rewritten, { status: upstream.status, headers: respHeaders });
        }

        if (contentType) respHeaders.set("Content-Type", contentType);
        return new Response(rawBuf, { status: upstream.status, headers: respHeaders });
    } catch (err) {
        return new Response(`Proxy fetch failed: ${err?.message || err}`, {
            status: 502,
            headers: CORS_HEADERS,
        });
    }
};
