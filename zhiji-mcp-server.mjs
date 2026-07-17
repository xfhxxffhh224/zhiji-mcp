#!/usr/bin/env node
/**
 * 知己 AI 类脑记忆 MCP Server — stdio 入口(模式 B:独立进程 stdio,零侵入)
 *
 * 由 MCP 客户端(Claude Desktop / Cursor / 通义灵码 …)按需拉起。工具/资源/提示
 * 的定义在 zhiji-mcp-core.mjs,本文件只负责读环境变量 + 接 stdio transport。
 * 远程网络接入见 zhiji-mcp-http.mjs(Streamable HTTP,v0.2)。
 *
 * 环境变量:
 *   MB_BASE_URL    memory-bridge 地址(默认 http://localhost:3001)
 *   MB_USER_EMAIL  默认用户(工具未显式传 userEmail 时使用;记忆按用户隔离)
 *   MB_API_KEY     可选,agent API Key(mb-{48hex});设置后 memory-bridge 会按其
 *                  绑定的 userEmail 强制隔离(防越权),此时工具传的 userEmail 被忽略
 *   MB_TIMEOUT_MS  单请求超时(默认 60000;workspace 组装含 LLM 合成,慢查询可到 15s+)
 *
 * 用法:node zhiji-mcp-server.mjs   (或 npm run mcp)
 * 文档:MCP-USAGE.md
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createZhijiServer, VERSION } from "./zhiji-mcp-core.mjs";

const BASE = (process.env.MB_BASE_URL || "http://localhost:3001").replace(/\/+$/, "");
const DEFAULT_USER = process.env.MB_USER_EMAIL || "";
const API_KEY = process.env.MB_API_KEY || "";
const TIMEOUT = Number(process.env.MB_TIMEOUT_MS) > 0 ? Number(process.env.MB_TIMEOUT_MS) : 60_000;

const server = createZhijiServer({ base: BASE, defaultUser: DEFAULT_USER, apiKey: API_KEY, timeout: TIMEOUT });
const transport = new StdioServerTransport();
await server.connect(transport);
// stdio 模式下 stdout 是协议通道,启动横幅只能走 stderr
console.error(`[zhiji-mcp] v${VERSION} stdio ready | base=${BASE} | defaultUser=${DEFAULT_USER || "(未设,须每次传 userEmail)"} | apiKey=${API_KEY ? "set" : "none"}`);
