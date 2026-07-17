/**
 * 知己 AI 类脑记忆 MCP — 共享核心(工具/资源/提示注册)
 *
 * 被两个入口复用:
 *   - zhiji-mcp-server.mjs  (stdio,本地/桌面客户端按需拉起)
 *   - zhiji-mcp-http.mjs    (Streamable HTTP,远程网络接入,v0.2)
 *
 * createZhijiServer({ base, defaultUser, apiKey, timeout }) 返回一个已注册全部
 * 工具/资源/提示的 McpServer。apiKey 走参数(而非全局环境)——HTTP 入口可为每个
 * 请求注入该请求自带的 Authorization,从而让 memory-bridge 按 agent Key 强制绑定
 * userEmail(防越权);stdio 入口则注入固定的 MB_API_KEY。
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";

export const VERSION = "0.4.0";

/**
 * @param {{ base: string, defaultUser?: string, apiKey?: string, timeout?: number }} opts
 * @returns {McpServer}
 */
export function createZhijiServer(opts) {
  const BASE = (opts.base || "http://localhost:3001").replace(/\/+$/, "");
  const DEFAULT_USER = opts.defaultUser || "";
  const API_KEY = opts.apiKey || "";
  const TIMEOUT = Number(opts.timeout) > 0 ? Number(opts.timeout) : 60_000;

  // ── REST 桥 ────────────────────────────────────────────────────────────────
  async function api(method, path, body) {
    const headers = {};
    if (body) headers["Content-Type"] = "application/json";
    if (API_KEY) { headers["X-API-Key"] = API_KEY; headers["Authorization"] = `Bearer ${API_KEY}`; }
    const res = await fetch(BASE + path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`memory-bridge ${res.status} ${res.statusText}: ${text.slice(0, 300)}`);
    }
    try { return text ? JSON.parse(text) : {}; } catch { return { raw: text }; }
  }

  // multipart/form-data 桥(供文件抽取用):不要手动设 Content-Type,交给 fetch 从
  // FormData 推导 boundary。transcription/OCR 可能很慢,超时单独给足。
  async function apiForm(path, formData, timeoutMs) {
    const headers = {};
    if (API_KEY) { headers["X-API-Key"] = API_KEY; headers["Authorization"] = `Bearer ${API_KEY}`; }
    const res = await fetch(BASE + path, {
      method: "POST",
      headers,
      body: formData,
      signal: AbortSignal.timeout(timeoutMs > 0 ? timeoutMs : TIMEOUT),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`memory-bridge ${res.status} ${res.statusText}: ${text.slice(0, 300)}`);
    }
    try { return text ? JSON.parse(text) : {}; } catch { return { raw: text }; }
  }

  function requireUser(userEmail) {
    const u = (userEmail || DEFAULT_USER || "").trim();
    if (!u) {
      throw new Error(
        "缺少用户标识:请在工具参数里传 userEmail,或启动时设置环境变量 MB_USER_EMAIL。知己的记忆按用户隔离,没有用户就没有记忆空间。",
      );
    }
    return u;
  }

  function jsonContent(obj) {
    return { content: [{ type: "text", text: JSON.stringify(obj, null, 2) }] };
  }
  function errContent(e) {
    return { content: [{ type: "text", text: `[zhiji-mcp error] ${e instanceof Error ? e.message : String(e)}` }], isError: true };
  }

  const server = new McpServer({ name: "zhiji-memory", version: VERSION });

  // 工具 1:统一上下文组装(旗舰能力:画像+记忆+事实+推论/反事实/涌现 hints 一次拿全)
  server.tool(
    "zhiji_workspace_assemble",
    "组装知己的统一记忆上下文(工作空间):对一个查询返回相关记忆片段(memoryContext)、用户画像摘要(profile)、事实(factContext)、推论提示(inferenceHints)、反事实推演(counterfactualHint)、跨域联想(emergenceHint)等。这是把'懂用户'注入任何 LLM 对话的一站式入口。注意:慢思考查询(假设/对比类)因触发 LLM 推演,延迟可达 10-15 秒。",
    {
      query: z.string().min(1).describe("当前用户消息/查询,用于检索与推理"),
      userEmail: z.string().optional().describe("用户标识(邮箱格式);缺省用 MB_USER_EMAIL"),
      maxResults: z.number().int().min(1).max(20).optional().describe("记忆片段条数上限,默认 6"),
    },
    async ({ query, userEmail, maxResults }) => {
      try {
        const j = await api("POST", "/api/workspace", {
          query,
          userEmail: requireUser(userEmail),
          maxResults: maxResults ?? 6,
        });
        const keep = {};
        for (const [k, v] of Object.entries(j)) {
          if (v === "" || v == null || (Array.isArray(v) && v.length === 0)) continue;
          keep[k] = v;
        }
        return jsonContent(keep);
      } catch (e) { return errContent(e); }
    },
  );

  // 工具 2:混合搜索(11 阶段管线)
  server.tool(
    "zhiji_memory_search",
    "在用户的长期记忆中做混合搜索(全文 trigram + 向量语义 + 时间衰减加权的 11 阶段管线),返回带来源与评分的记忆片段。比 workspace_assemble 轻量,适合只要召回不要推理的场景。",
    {
      query: z.string().min(1).describe("检索词(中英文均可)"),
      userEmail: z.string().optional().describe("用户标识;缺省用 MB_USER_EMAIL"),
      maxResults: z.number().int().min(1).max(50).optional().describe("返回条数,默认 8"),
    },
    async ({ query, userEmail, maxResults }) => {
      try {
        const u = requireUser(userEmail);
        const j = await api(
          "GET",
          `/api/search?q=${encodeURIComponent(query)}&maxResults=${maxResults ?? 8}&userEmail=${encodeURIComponent(u)}`,
        );
        return jsonContent(j);
      } catch (e) { return errContent(e); }
    },
  );

  // 工具 3:写入对话记忆
  server.tool(
    "zhiji_memory_ingest",
    "把一轮对话写入用户的长期记忆。写入后系统异步完成:向量嵌入、画像提取、事实抽取、重要度评分等。messages 必须成对提供 user 与 assistant 发言(至少一条 user)。⚠️ 本工具只收文本;音频/录音/图片/PDF/Word/Excel/视频等文件请改用 zhiji_ingest_file(经既有抽取管线转写/OCR/解析后进记忆)。",
    {
      userEmail: z.string().optional().describe("用户标识;缺省用 MB_USER_EMAIL"),
      conversationId: z.string().min(1).describe("会话 ID(同一会话多轮共用同一 ID,会追加)"),
      botId: z.string().optional().describe("机器人/助手标识,默认 mcp"),
      messages: z
        .array(
          z.object({
            author: z.enum(["user", "bot"]).describe("发言者:user=用户,bot=助手"),
            text: z.string().min(1).describe("发言内容"),
          }),
        )
        .min(1)
        .describe("按时间顺序的发言列表;⚠️ 字段名必须是 author/text"),
    },
    async ({ userEmail, conversationId, botId, messages }) => {
      try {
        const j = await api("POST", "/api/ingest", {
          userEmail: requireUser(userEmail),
          conversationId,
          botId: botId || "mcp",
          messages,
        });
        return jsonContent({ ok: true, result: j });
      } catch (e) { return errContent(e); }
    },
  );

  // 工具 4:用户画像(7 层 36 维文本摘要)
  server.tool(
    "zhiji_profile_get",
    "获取用户画像的文本摘要(7 层 36 维:基础身份/自传体记忆/思维准则/行为方式/内感知状态/动态状态/涌现洞察)。返回适合直接注入系统提示词的自然语言摘要。",
    {
      userEmail: z.string().optional().describe("用户标识;缺省用 MB_USER_EMAIL"),
    },
    async ({ userEmail }) => {
      try {
        const u = requireUser(userEmail);
        const j = await api("GET", `/api/profile?userEmail=${encodeURIComponent(u)}`);
        return jsonContent(j);
      } catch (e) { return errContent(e); }
    },
  );

  // 工具 5:事实清单
  server.tool(
    "zhiji_facts_get",
    "获取从对话中抽取的结构化事实清单(主体归属、置信度、冲突状态)。适合需要精确事实而非叙述性记忆的场景(如核对姓名/日期/数量)。",
    {
      userEmail: z.string().optional().describe("用户标识;缺省用 MB_USER_EMAIL"),
    },
    async ({ userEmail }) => {
      try {
        const u = requireUser(userEmail);
        const j = await api("GET", `/api/facts?userEmail=${encodeURIComponent(u)}`);
        return jsonContent(j);
      } catch (e) { return errContent(e); }
    },
  );

  // 工具 6:服务状态
  server.tool(
    "zhiji_status",
    "查询 memory-bridge 服务健康状态与规模(文件数/记忆块数/FTS 可用性)。用于连通性诊断。",
    {},
    async () => {
      try {
        const j = await api("GET", "/api/status");
        return jsonContent(j);
      } catch (e) { return errContent(e); }
    },
  );

  // 工具 7(v0.2 新增):前瞻到期提醒
  server.tool(
    "zhiji_prospective_due",
    "查询用户当前窗口内到期/临期的前瞻性意图(待办、承诺、计划)。返回描述、触发条件、到期时间。适合 agent 在对话开始时主动提醒用户'该做某事了'。数据来自知己前瞻监控(prospective-monitor)。",
    {
      userEmail: z.string().optional().describe("用户标识;缺省用 MB_USER_EMAIL"),
      hours: z.number().int().min(1).max(720).optional().describe("向前扫描的小时数窗口,默认 24"),
    },
    async ({ userEmail, hours }) => {
      try {
        const u = requireUser(userEmail);
        const j = await api(
          "GET",
          `/api/prospective/upcoming?hours=${hours ?? 24}&userEmail=${encodeURIComponent(u)}`,
        );
        return jsonContent(j);
      } catch (e) { return errContent(e); }
    },
  );

  // 工具 8(hardening 新增):显式反馈 → 自演化奖励
  server.tool(
    "zhiji_feedback",
    "对知己最近一次记忆召回/回答的质量提交显式反馈(点赞/点踩)。反馈会进入知己的自演化奖励信号(implicitPositiveRate),并对最近检索到的记忆块做 Q 值强化(赞)或惩罚(踩)——这是让 agent 的使用效果反哺记忆系统、使其越用越懂用户的闭环入口。rating=up 表示记忆/回答有帮助且准确,down 表示记错/答非所问。⚠️ 若希望反馈精确落到具体记忆块(而非仅计入全局奖励),请在同一会话里先调用 zhiji_workspace_assemble 或 zhiji_memory_search,再调用本工具。",
    {
      rating: z.enum(["up", "down"]).describe("up=有帮助/准确(+1);down=记错/答非所问(-1)"),
      userEmail: z.string().optional().describe("用户标识;缺省用 MB_USER_EMAIL"),
      weak: z.boolean().optional().describe("弱信号:置 true 则强度减半(±0.5),用于'基本对/有点偏'这类不确定反馈"),
      query: z.string().optional().describe("本次反馈针对的查询/话题(便于归因,可选)"),
      note: z.string().optional().describe("附加说明(可选)"),
    },
    async ({ rating, userEmail, weak, query, note }) => {
      try {
        const base = rating === "up" ? 1 : -1;
        const value = weak ? base * 0.5 : base;
        const j = await api("POST", "/api/evolution/explicit-feedback", {
          userEmail: requireUser(userEmail),
          value,
          query,
          note,
        });
        return jsonContent({ ok: true, rating, value, result: j });
      } catch (e) { return errContent(e); }
    },
  );

  // 工具 9:多模态文件入记忆(音视频/图片/文档 → 既有抽取管线 → 长期记忆)
  server.tool(
    "zhiji_ingest_file",
    "把一个文件(音频/录音/图片/PDF/Word/Excel/视频等)经知己既有抽取管线(Whisper 语音转写 / Tesseract OCR / 文档解析)转成文本后写入长期记忆——这是让音视频与文档'进记忆'的入口(zhiji_memory_ingest 只收文本)。来源三选一:path=MCP 服务器本机可读的文件路径(适合 stdio 本地客户端);url=http(s) 链接(桥接可下载);base64=内联字节(适合远程 HTTP 客户端的小文件)。⚠️ 音视频转写在 CPU 上可能耗时数分钟,请把客户端超时调大并耐心等待。★音视频还会做声学情绪分析(音量/语速/声纹情绪)存入情绪库;isUserVoice=true(确认是用户本人的录音/视频)时,声学情绪进一步汇入用户画像「声学情绪基调」——非用户本人的音频(播客/他人声音)务必留默认 false,否则会污染画像。",
    {
      userEmail: z.string().optional().describe("用户标识;缺省用 MB_USER_EMAIL"),
      path: z.string().optional().describe("MCP 服务器本机可读的文件绝对路径(与 url/base64 三选一)"),
      url: z.string().optional().describe("文件的 http(s) URL(与 path/base64 三选一)"),
      base64: z.string().optional().describe("文件内容的 base64(与 path/url 三选一);大文件不建议内联"),
      filename: z.string().optional().describe("原始文件名(含扩展名,用于识别类型;判定音视频也靠它)"),
      conversationId: z.string().optional().describe("归属会话 ID;缺省自动生成 mcp-file-<时间戳>"),
      isUserVoice: z.boolean().optional().describe("音视频专用:true=确认这段录音/视频是用户本人的声音→声学情绪汇入其画像;默认 false=不确定/他人声音,只存情绪库不进画像(防污染)"),
    },
    async ({ userEmail, path: filePath, url, base64, filename, conversationId, isUserVoice }) => {
      try {
        const u = requireUser(userEmail);

        // 1) 取字节 + 文件名
        let bytes, name;
        if (filePath) {
          bytes = await readFile(filePath);
          name = filename || basename(filePath);
        } else if (url) {
          const r = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT) });
          if (!r.ok) throw new Error(`下载失败 ${r.status} ${r.statusText}: ${url}`);
          bytes = Buffer.from(await r.arrayBuffer());
          name = filename || basename(new URL(url).pathname) || "download";
        } else if (base64) {
          bytes = Buffer.from(base64, "base64");
          name = filename || "upload.bin";
        } else {
          throw new Error("必须提供 path、url 或 base64 之一");
        }
        if (!bytes || bytes.length === 0) throw new Error("文件为空或无法读取");

        // 音视频判定(靠扩展名):音视频时让 extract-text 顺带做声学情绪(存 audio_emotions)
        const dotExt = (name.match(/\.[^.]+$/)?.[0] || "").toLowerCase();
        const isAV = [".mp3", ".wav", ".ogg", ".m4a", ".flac", ".webm", ".mp4", ".avi", ".mov", ".mkv"].includes(dotExt);

        // 2) 既有抽取管线(Whisper/OCR/文档解析)+ 音视频声学情绪 —— 转写/声学可能很慢,超时给足
        const form = new FormData();
        form.append("file", new Blob([bytes]), name);
        form.append("originalName", name);
        if (isAV) {
          form.append("analyzeAcoustic", "true");
          form.append("source", isUserVoice ? "recorded" : "uploaded");
          form.append("userEmail", u); // 无 Key 宽松模式的 getUserEmail 兜底;有 Key 时后端按 Key 绑定忽略此值
        }
        const ext = await apiForm("/api/extract-text", form, Math.max(TIMEOUT, 300_000));
        const acoustic = ext?.acoustic; // extract-text 内已把声学情绪存入 audio_emotions
        const text = ext && typeof ext.text === "string" ? ext.text.trim() : "";
        if (!text) {
          // 转写为空(静音/扫描件)——但音视频声学情绪可能已捕获入库
          return jsonContent({ ok: false, reason: "抽取文本为空(扫描件无字/静音/不支持)", fileType: ext?.fileType, fileName: name, ...(acoustic ? { acoustic } : {}) });
        }

        // 3) 写入永久记忆(/api/ingest 用 key 强绑定 userEmail,防越权)
        const cid = conversationId || `mcp-file-${Date.now()}`;
        const ing = await api("POST", "/api/ingest", {
          userEmail: u,
          conversationId: cid,
          botId: "mcp-file",
          messages: [{ author: "user", text }],
        });

        // 4) 声学情绪进画像:仅当确认是用户本人录音(isUserVoice→recorded)。
        //    汇入「声学情绪基调」L2(需累积够信号才写,单条常返回信号不足)
        let profileAggregate;
        if (isAV && isUserVoice) {
          try { profileAggregate = await api("POST", "/api/audio-emotion/aggregate-to-profile", { userEmail: u }); }
          catch (e) { profileAggregate = { error: e instanceof Error ? e.message : String(e) }; }
        }

        return jsonContent({ ok: true, fileName: name, fileType: ext?.fileType, chars: text.length, conversationId: cid, ...(acoustic ? { acoustic } : {}), ...(profileAggregate ? { profileAggregate } : {}), result: ing });
      } catch (e) { return errContent(e); }
    },
  );

  // 资源 1:画像维度 schema
  server.resource(
    "zhiji-schema-dimensions",
    "zhiji://schema/dimensions",
    { description: "知己用户画像 7 层 36 维权威 schema(维度名/层归属)", mimeType: "application/json" },
    async (uri) => {
      const j = await api("GET", "/api/profile/dimensions");
      return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(j, null, 2) }] };
    },
  );

  // 资源 2:服务状态
  server.resource(
    "zhiji-server-status",
    "zhiji://server/status",
    { description: "memory-bridge 服务实时状态", mimeType: "application/json" },
    async (uri) => {
      const j = await api("GET", "/api/status");
      return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(j, null, 2) }] };
    },
  );

  // 提示模板:把工作空间编织成个性化系统提示词
  server.prompt(
    "personal-context",
    "为当前查询生成一段'懂这个用户'的系统提示词:调用知己工作空间,把画像+相关记忆+事实组装为可直接前置到任何 LLM 对话的上下文块。",
    {
      query: z.string().describe("用户当前的问题/消息"),
      userEmail: z.string().optional().describe("用户标识;缺省用 MB_USER_EMAIL"),
    },
    async ({ query, userEmail }) => {
      const j = await api("POST", "/api/workspace", {
        query,
        userEmail: requireUser(userEmail),
        maxResults: 6,
      });
      const parts = [];
      if (j.profile) parts.push(`【用户画像】\n${j.profile}`);
      if (j.factContext) parts.push(`【已确认事实】\n${j.factContext}`);
      if (j.memoryContext) parts.push(`【相关记忆】\n${j.memoryContext}`);
      if (j.inferenceHints) parts.push(`【行为推论】\n${j.inferenceHints}`);
      if (j.counterfactualHint) parts.push(`【假设推演】\n${j.counterfactualHint}`);
      if (j.emergenceHint) parts.push(`【跨域联想】\n${j.emergenceHint}`);
      const block = parts.join("\n\n") || "(该用户暂无记忆)";
      return {
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `以下是关于当前用户的长期记忆上下文,请在回答时自然地运用(不要复述"根据记忆"字样):\n\n${block}\n\n用户的问题是:${query}`,
            },
          },
        ],
      };
    },
  );

  return server;
}
