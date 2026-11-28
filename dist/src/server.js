"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const node_http_1 = require("node:http");
const server = (0, node_http_1.createServer)((request, response) => {
    const send = (status, body) => {
        response.writeHead(status, { "Content-Type": "application/json" });
        response.end(JSON.stringify(body));
    };
    if (request.method === "GET" && request.url === "/health") {
        send(200, { ok: true });
        return;
    }
    if (request.method !== "POST") {
        send(404, { error: "not found" });
        return;
    }
    let body = "";
    request.on("data", chunk => { body += chunk; });
    request.on("end", () => {
        try {
            const input = JSON.parse(body || "{}");
            switch (request.url) {
                case "/reset":
                    send(200, { ok: true });
                    break;
                case "/message":
                    if (!("message" in input))
                        throw new Error("missing message");
                    send(200, { ok: true });
                    break;
                case "/answer":
                    if (!("question" in input))
                        throw new Error("missing question");
                    send(200, { answer: "", evidence: [], trace: [] });
                    break;
                case "/act":
                    if (!("request" in input))
                        throw new Error("missing request");
                    send(200, { reply: "", trace: [] });
                    break;
                default: send(404, { error: "not found" });
            }
        }
        catch {
            send(500, { error: "invalid request" });
        }
    });
});
server.listen(Number(process.env.PORT || 8000), "0.0.0.0");
