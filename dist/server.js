"use strict";

// src/server.ts
var import_node_http = require("node:http");
var server = (0, import_node_http.createServer)((request, response) => {
  const send = (status, body) => {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body));
  };
  const abstention = "I don't know yet.";
  if (request.method === "GET" && request.url === "/health") {
    send(200, { ok: true });
    return;
  }
  if (request.method !== "POST") {
    send(404, { error: "not found" });
    return;
  }
  const chunks = [];
  request.on("data", (chunk) => {
    chunks.push(chunk);
  });
  request.on("end", () => {
    try {
      const input = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      switch (request.url) {
        case "/reset":
          send(200, { ok: true });
          break;
        case "/message":
          if (!("message" in input)) throw new Error("missing message");
          send(200, { ok: true });
          break;
        case "/answer":
          if (!("question" in input)) throw new Error("missing question");
          send(200, { answer: abstention, evidence: [], trace: [] });
          break;
        case "/act":
          if (!("request" in input)) throw new Error("missing request");
          send(200, { reply: abstention, trace: [] });
          break;
        default:
          send(404, { error: "not found" });
      }
    } catch {
      if (request.url === "/answer") {
        send(200, { answer: abstention, evidence: [], trace: [] });
      } else if (request.url === "/act") {
        send(200, { reply: abstention, trace: [] });
      } else {
        send(400, { error: "invalid request" });
      }
    }
  });
});
server.listen(Number(process.env.PORT || 8e3), "0.0.0.0");
