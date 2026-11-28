import { createServer } from "node:http";
import { PrivacyService } from "./privacy";
import { MemoryStore } from "./store";
import { Ingestor } from "./ingest";
import { ABSTAIN, Answerer } from "./answer";
import { Actioner } from "./act";

const memory = new MemoryStore();
const privacy = new PrivacyService(memory);
const ingestor = new Ingestor(memory, privacy);
const answerer = new Answerer(memory, privacy);
const actioner = new Actioner(memory, privacy);
const server = createServer((request, response) => {
  const send = (status: number, body: object) => {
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
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => { chunks.push(chunk); });
  request.on("end", async () => {
    try {
      const input = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      switch (request.url) {
        case "/reset": privacy.reset(); send(200, { ok: true }); break;
        case "/message":
          if (!("message" in input)) throw new Error("missing message");
          if (!input.message || typeof input.message !== "object" || Array.isArray(input.message)) throw new Error("invalid message");
          if ((input.message as { type?: unknown }).type === "chat" || Array.isArray((input.message as { turns?: unknown }).turns) || (input.message as { type?: unknown }).type === "event") await ingestor.ingest(input.message as Record<string, unknown>);
          else throw new Error("invalid message type");
          send(200, { ok: true }); break;
        case "/answer":
          if (!("question" in input)) throw new Error("missing question");
          send(200, await answerer.answer(String(input.question))); break;
        case "/act":
          if (!("request" in input)) throw new Error("missing request");
          send(200, await actioner.act(String(input.request), {
            toolsUrl: typeof input.tools_url === "string" ? input.tools_url : undefined,
            mcpUrl: typeof input.mcp_url === "string" ? input.mcp_url : undefined,
          })); break;
        default: send(404, { error: "not found" });
      }
    } catch {
      if (request.url === "/answer") {
        send(200, { answer: ABSTAIN, evidence: [], trace: [] });
      } else if (request.url === "/act") {
        send(200, { reply: abstention, trace: [] });
      } else {
        send(400, { error: "invalid request" });
      }
    }
  });
});
server.listen(Number(process.env.PORT || 8000), "0.0.0.0");
