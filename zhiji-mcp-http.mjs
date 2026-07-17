#!/usr/bin/env node
/**
 * 知己 AI 类脑记忆 MCP Server — Streamable HTTP 入口(v0.2,远程网络接入)
 *
 * 模式 C:独立进程 HTTP(默认端口 3003),让远程 MCP 客户端通过网络连接,而不必在
 * 客户端本机拉起 stdio 子进程。无状态(stateless)模式:每个 POST /mcp 请求新建一个
 * McpServer + transport,处理完即释放——薄桥无会话状态,天然适合。
 *
 * ★鉴权透传(关键安全设计):每个请求自带的 `Authorization: Bearer mb-xxx` 会被原样
 *   注入到对 memory-bridge 的调用。memory-bridge 的 auth 中间件据此把 userEmail 强制
 *   绑定为该 agent Key 所属用户(后端按 Key 强制绑定 userEmail),因此:
 *     - 多用户/对外:每个客户端用自己的 agent Key,互相看不到对方记忆(隔离由后端强制);
 *     - 单用户/私有:不带 Key 时回退到环境变量 MB_API_KEY / MB_USER_EMAIL。
 *   →「能任意切 userEmail 的越权」在带 Key 时被后端物理堵死。
 *
 * 环境变量:
 *   MB_BASE_URL    memory-bridge 地址(默认 http://localhost:80,与生产同机)
 *   MB_USER_EMAIL  无 Key 时的默认用户
 *   MB_API_KEY     无请求级 Authorization 时的兜底 agent Key
 *   MB_TIMEOUT_MS  单请求超时(默认 60000)
 *   MCP_HTTP_PORT  监听端口(默认 3003)
 *   MCP_HTTP_HOST  监听地址(默认 0.0.0.0)
 *
 * 用法:node zhiji-mcp-http.mjs   (或 npm run mcp:http)
 * 客户端(支持 Streamable HTTP 的):URL = http://<host>:3003/mcp
 */
import http from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createZhijiServer, VERSION } from "./zhiji-mcp-core.mjs";

const BASE = (process.env.MB_BASE_URL || "http://localhost:80").replace(/\/+$/, "");
const DEFAULT_USER = process.env.MB_USER_EMAIL || "";
const ENV_API_KEY = process.env.MB_API_KEY || "";
// 附录 E · B2:置 true 时,无 Bearer mb- 的请求一律 401(远程/公网端点须每客户端带自己的 Key)。
// stdio / LAN 明文端点可保持 false 便利单用户。默认 false(向后兼容);A1 的 443 /mcp 公网入口应置 true。
const REQUIRE_KEY = process.env.MCP_REQUIRE_KEY === "true";
const TIMEOUT = Number(process.env.MB_TIMEOUT_MS) > 0 ? Number(process.env.MB_TIMEOUT_MS) : 60_000;
const PORT = Number(process.env.MCP_HTTP_PORT) > 0 ? Number(process.env.MCP_HTTP_PORT) : 3003;
const HOST = process.env.MCP_HTTP_HOST || "0.0.0.0";
const MAX_BODY = 4 * 1024 * 1024; // 4MB 上限,防滥用

function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Mcp-Session-Id, MCP-Protocol-Version");
  res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id");
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { "Content-Type": "application/json" });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error("body too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve(undefined);
      try { resolve(JSON.parse(raw)); } catch (e) { reject(e); }
    });
    req.on("error", reject);
  });
}

// 请求头本身是否带了 agent Key(不含环境兜底)——用于 B2 强制鉴权判定
function requestHasKey(req) {
  const h = req.headers["authorization"] || "";
  if (typeof h === "string" && /^Bearer\s+mb-/i.test(h)) return true;
  const xk = req.headers["x-api-key"];
  if (typeof xk === "string" && xk.startsWith("mb-")) return true;
  return false;
}

// 从请求头取 agent Key(优先),否则用环境兜底
function resolveApiKey(req) {
  const h = req.headers["authorization"] || "";
  if (typeof h === "string" && /^Bearer\s+mb-/i.test(h)) return h.replace(/^Bearer\s+/i, "").trim();
  const xk = req.headers["x-api-key"];
  if (typeof xk === "string" && xk.startsWith("mb-")) return xk.trim();
  return ENV_API_KEY;
}

const httpServer = http.createServer(async (req, res) => {
  setCors(res);
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }

  // 健康检查
  if (req.method === "GET" && url.pathname === "/health") {
    sendJson(res, 200, { ok: true, service: "zhiji-mcp-http", version: VERSION, base: BASE });
    return;
  }

  if (url.pathname !== "/mcp") { sendJson(res, 404, { error: "not found; MCP endpoint is /mcp" }); return; }

  // 无状态模式只接受 POST(JSON-RPC 消息);GET(SSE 流)/DELETE(结束会话)在无会话下不适用
  if (req.method === "GET" || req.method === "DELETE") {
    sendJson(res, 405, {
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method Not Allowed: 本端点为无状态模式,仅支持 POST" },
      id: null,
    });
    return;
  }
  if (req.method !== "POST") { sendJson(res, 405, { error: "method not allowed" }); return; }

  // 附录 E · B2:强制鉴权模式下,无 Bearer mb- 的请求直接 401(远程端点无匿名访问)
  if (REQUIRE_KEY && !requestHasKey(req)) {
    sendJson(res, 401, {
      jsonrpc: "2.0",
      error: { code: -32001, message: "Unauthorized: 本端点须提供 agent API Key(Authorization: Bearer mb-...)" },
      id: null,
    });
    return;
  }

  let body;
  try {
    body = await readBody(req);
  } catch (e) {
    sendJson(res, 400, { jsonrpc: "2.0", error: { code: -32700, message: `Parse error: ${e.message}` }, id: null });
    return;
  }

  // 每请求新建 server(闭包绑定该请求的 apiKey)+ transport(无 sessionId)
  const server = createZhijiServer({
    base: BASE,
    defaultUser: DEFAULT_USER,
    apiKey: resolveApiKey(req),
    timeout: TIMEOUT,
  });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });

  res.on("close", () => {
    try { transport.close(); } catch {}
    try { server.close(); } catch {}
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (e) {
    console.error("[zhiji-mcp-http] handleRequest error:", e instanceof Error ? e.message : e);
    if (!res.headersSent) {
      sendJson(res, 500, { jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null });
    }
  }
});

httpServer.listen(PORT, HOST, () => {
  console.log(`[zhiji-mcp-http] v${VERSION} listening on http://${HOST}:${PORT}/mcp | base=${BASE} | defaultUser=${DEFAULT_USER || "(none)"} | envApiKey=${ENV_API_KEY ? "set" : "none"}`);
});
