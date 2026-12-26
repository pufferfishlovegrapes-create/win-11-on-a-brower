import { createServer, request } from "node:http";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const root = resolve(process.env.UNKERNEL_ROOT || "../web-luix-thing");
const requireWisp = createRequire(resolve(root, "wisp-server/package.json"));
const {server: wisp} = requireWisp("@mercuryworkshop/wisp-js/server");
Object.assign(wisp.options, {
    allow_private_ips: false, allow_loopback_ips: false,
    stream_limit_per_host: 64, stream_limit_total: 256
});
const port = Number(process.env.PORT || 8080);
const backend = Number(process.argv[2]);
const domain = process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN || "app.github.dev";
const preview = process.env.CODESPACE_NAME && process.env.CODESPACE_NAME + "-" + port + "." + domain;
const local = new Set(["localhost:" + port, "127.0.0.1:" + port]);
function allowed(host) {
    return local.has(host) || (preview && host === preview);
}
const server = createServer((req, res) => {
    if (!allowed(req.headers.host) || req.method !== "GET") return res.writeHead(403).end();
    const upstream = request({hostname: "127.0.0.1", port: backend, path: req.url}, response => {
        res.writeHead(response.statusCode, response.headers);
        response.pipe(res);
    });
    upstream.on("error", () => res.writeHead(502).end());
    res.on("close", () => upstream.destroy());
    upstream.end();
});
server.on("upgrade", (req, socket, head) => {
    const {host, origin} = req.headers;
    const sameSite = (local.has(host) && origin === "http://" + host) ||
        (preview && origin === "https://" + preview);
    if (req.url !== "/wisp/" || !allowed(host) || !sameSite) {
        socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        return;
    }
    wisp.routeRequest(req, socket, head);
});
server.listen(port, "127.0.0.1", () => console.log("Windows ARM64 and Wisp on port", port));
