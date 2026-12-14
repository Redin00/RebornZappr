import { handleHlsProxyRequest } from "../../scripts/hls-proxy.mjs";

export const onRequestOptions = async (context) =>
    handleHlsProxyRequest(context.request.url, "OPTIONS");

export const onRequestGet = async (context) =>
    handleHlsProxyRequest(context.request.url, context.request.method);
