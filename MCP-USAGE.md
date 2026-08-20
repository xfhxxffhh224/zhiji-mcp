# 知己记忆 MCP Server — 第三方使用文档

> 版本:v0.4.0(9 工具 + HTTP transport + TLS 同源端点 + 对外发布加固)| 更新:2026-07-10
> 适用:任何支持 MCP(Model Context Protocol)的客户端 —— Claude Desktop / Claude Code / Cursor / Cline / Cherry Studio / LobeChat / 通义灵码 / Trae 等
> 定位:把知己 AI 的**类脑长期记忆**(11 阶段混合搜索 + 7 层 37 维用户画像 + 工作空间组装)以标准 MCP 工具形式提供给你的 AI 客户端,让任何 LLM"记得并懂得"你的用户。
> 本版只暴露**经过消融测试验证的稳定能力**;睡眠巩固/涌现等实验性能力暂不开放(见文末路线图)。
>
> **累计能力(v0.4.0)**:**9 工具 / 2 资源 / 1 提示**(定义在 `zhiji-mcp-core.mjs`,stdio 与 HTTP 两入口复用)。
> - **v0.2**:Streamable HTTP transport(`npm run mcp:http`,端口 3003)+ `zhiji_prospective_due`(前瞻到期,第 7 工具);
> - **v0.3**:`zhiji_feedback`(显式反馈 → 自演化奖励闭环,第 8 工具);
> - **v0.4**:`zhiji_ingest_file`(多模态文件入记忆,第 9 工具)+ **对外发布加固**——TLS 同源端点 `https://<域名>/mcp`(继承主站证书)、`MCP_REQUIRE_KEY` 强制鉴权、Key 发放只认 JWT、跨用户隔离硬测。

---

## 目录

1. [它能做什么(30 秒版)](#1-它能做什么30-秒版)
2. [架构与前置条件](#2-架构与前置条件)
3. [接入方式](#3-接入方式)
4. [环境变量配置](#4-环境变量配置)
5. [客户端接入示例](#5-客户端接入示例)
6. [工具参考(9 个)](#6-工具参考9-个)
7. [资源与提示模板](#7-资源与提示模板)
8. [用户隔离与鉴权](#8-用户隔离与鉴权)
9. [性能预期](#9-性能预期)
10. [故障排查](#10-故障排查)
11. [FAQ](#11-faq)
12. [版本与路线图](#12-版本与路线图)

---

## 1. 它能做什么(30 秒版)

接入后,你的 AI 客户端多出 9 个工具:

| 你对 AI 说 | AI 会调用 | 效果 |
|-----------|----------|------|
| "记住:我下周三要去北京出差" | `zhiji_memory_ingest` | 写入长期记忆,自动抽取事实/更新画像 |
| "把这段录音/这份 PDF 记住" | `zhiji_ingest_file` | 音视频/图片/文档经抽取管线(转写/OCR/解析)进记忆 |
| "我上次说的那家餐厅叫什么?" | `zhiji_memory_search` | 11 阶段混合搜索(全文+语义+时间衰减)召回 |
| "根据你对我的了解,帮我规划周末" | `zhiji_workspace_assemble` | 一次取回画像+相关记忆+事实+行为推论 |
| "你觉得我是个什么样的人?" | `zhiji_profile_get` | 7 层 37 维画像摘要(价值观/行为方式/自我认知…) |
| (核对姓名/日期/数量) | `zhiji_facts_get` | 结构化事实清单(含置信度与冲突状态) |
| "我最近有什么该做的事?" | `zhiji_prospective_due` | 前瞻到期提醒(待办/承诺/计划,来自前瞻监控) |
| "刚才那条记错了/很准" | `zhiji_feedback` | 显式反馈进自演化奖励,强化/惩罚对应记忆 |
| (连接诊断) | `zhiji_status` | 服务健康与记忆规模 |

**与 Mem0 / Zep 类记忆 MCP 的区别**:知己不只存取向量——工作空间会附带**思维准则/行为方式约束、事实核对上下文、行为推论**,且全链路中文优化(trigram 全文 + bge-large-zh 语义)。

---

## 2. 架构与前置条件

```
┌──────────────┐  stdio(JSON-RPC)  ┌─────────────────────┐   HTTP/REST   ┌──────────────────┐
│ MCP 客户端    │ ◄───────────────► │ zhiji-mcp-server.mjs │ ◄───────────► │ 知己后端          │
│ (Claude 等)  │                    │ (轻量桥,无状态)      │               │ (ai-know.me)      │
└──────────────┘                    └─────────────────────┘               └──────────────────┘
```

本仓是**无状态薄桥**:不落任何数据,把 MCP 工具调用翻译为知己后端的 REST 调用。记忆全部存在知己后端(托管于 `ai-know.me`)。

**前置条件**:

| 项 | 要求 |
|----|------|
| 知己账号 + agent Key | 在 <https://ai-know.me/memory?tab=api> 注册并建一把 `mb-` 前缀 Key |
| Node.js(仅 Option B 本机 stdio 需要) | **≥ 22.12.0** |
| 依赖(仅 Option B) | `@modelcontextprotocol/sdk` + `zod`(本仓 `npm install` 安装) |

---

## 3. 接入方式

两种:**A 直连托管端点(零安装,推荐)** / **B 本机跑薄桥(stdio)**。

### 3.1 Option A — 直连托管端点(零安装,推荐)

不需要本仓任何文件,任意支持 Streamable HTTP 的客户端填入端点即可:

```
https://ai-know.me/mcp        # 带请求头 Authorization: Bearer mb-你的Key
```

各客户端具体配置见 §5;端点默认要求 agent Key(无 `Bearer mb-` 的公网请求 401),每客户端带自己的 Key → 后端强制隔离 userEmail(见 §8)。

### 3.2 Option B — 本机跑薄桥(stdio)

想让薄桥作为本地 stdio 进程(如桌面客户端自动拉起它)、连接托管的知己后端时:

```bash
npm install                          # 只装 @modelcontextprotocol/sdk + zod
MB_BASE_URL=https://ai-know.me MB_API_KEY=mb-你的Key node zhiji-mcp-server.mjs
```

> stdio 模式通常由 MCP **客户端进程按需拉起**,你一般不手动跑;手动启动只用于调试(启动横幅打在 stderr)。客户端配置见 §5。

### 3.3 验证(stdio)

```bash
# 官方 MCP Inspector(可视化调试器),应看到 9 工具 / 2 资源 / 1 提示
npx @modelcontextprotocol/inspector node zhiji-mcp-server.mjs
```

---

## 4. 环境变量配置

| 变量 | 必需 | 默认 | 说明 |
|------|------|------|------|
| `MB_BASE_URL` | 否 | `http://localhost:3001` | memory-bridge 地址。生产环境通常是 `http://localhost:80` 或 `https://你的域名` |
| `MB_USER_EMAIL` | **推荐** | (空) | 默认用户标识(邮箱格式)。**知己按用户隔离记忆**;不设则每次工具调用必须显式传 `userEmail`,否则报错 |
| `MB_API_KEY` | 否 | (空) | agent API Key(`mb-` 前缀 48 位十六进制)。设置后以 `X-API-Key` + `Authorization: Bearer` 随请求发送;memory-bridge 开启 agent 鉴权时必须 |
| `MB_TIMEOUT_MS` | 否 | `60000` | 单请求超时。工作空间组装含 LLM 推演,慢查询(假设/对比类)可达 15 秒,不建议低于 30000 |

**单用户个人使用**(最常见):只需设 `MB_USER_EMAIL=you@example.com`,所有记忆都归属这个身份。

**多用户/代理服务**:不设默认用户,由上层应用每次调用显式传 `userEmail`(见 §8 隔离说明)。

---

## 5. 客户端接入示例

### 5.1 Claude Desktop

编辑 `claude_desktop_config.json`(Windows: `%APPDATA%\Claude\`;macOS: `~/Library/Application Support/Claude/`):

```json
{
  "mcpServers": {
    "zhiji-memory": {
      "command": "node",
      "args": ["/absolute/path/to/zhiji-mcp/zhiji-mcp-server.mjs"],
      "env": {
        "MB_BASE_URL": "http://localhost:3001",
        "MB_USER_EMAIL": "you@example.com"
      }
    }
  }
}
```

重启 Claude Desktop,对话框工具图标里应出现 `zhiji_*` 9 个工具。

### 5.2 Claude Code(CLI)

```bash
claude mcp add zhiji-memory \
  -e MB_BASE_URL=http://localhost:3001 \
  -e MB_USER_EMAIL=you@example.com \
  -- node /absolute/path/to/zhiji-mcp/zhiji-mcp-server.mjs
```

### 5.3 Cursor / Cline / Windsurf

在各自的 MCP 配置(如 Cursor 的 `.cursor/mcp.json`)中:

```json
{
  "mcpServers": {
    "zhiji-memory": {
      "command": "node",
      "args": ["/absolute/path/to/zhiji-mcp/zhiji-mcp-server.mjs"],
      "env": { "MB_BASE_URL": "http://localhost:3001", "MB_USER_EMAIL": "you@example.com" }
    }
  }
}
```

### 5.4 Cherry Studio

设置 → MCP 服务器 → 添加:
- 类型:`stdio`
- 命令:`node`
- 参数:`/absolute/path/to/zhiji-mcp/zhiji-mcp-server.mjs`
- 环境变量:按 §4 填写

### 5.5 LobeChat / 其他支持 stdio 的客户端

同上模式:`command=node`,`args=[路径/zhiji-mcp-server.mjs]`,env 按 §4。

> **Windows 路径注意**:JSON 里使用正斜杠 `C:/...` 或转义反斜杠 `C:\\...`。

### 5.6 远程接入:HTTP transport(TLS 同源端点,对外推荐)

当客户端**不在** memory-bridge 本机、或你要**对外提供服务**时,用 HTTP transport——客户端只填一个 URL + 一个 Key,无需在本机装 `.mjs`。

- **对外端点(公网)**:`https://ai-know.me/mcp` —— 挂在主服务 443、继承站点 HTTPS 证书;公网请求**必须带 agent Key**(`MCP_REQUIRE_KEY`,无 Key → 401)。
- **内网/LAN 便利端点**:`http://<服务器>:3003/mcp` —— 明文、免 Key,**仅限可信网络**。

**先建 Key**:知己前端「API 及 MCP」→「API 接口管理」建一个 agent Key(`mb-` 前缀,绑定你的 userEmail);对外调用一律带 `Authorization: Bearer mb-xxxx`,后端据此**强制隔离**到该用户(见 §8)。

**Claude Code(CLI)**:

```bash
claude mcp add zhiji-memory --transport http \
  --url https://ai-know.me/mcp \
  --header "Authorization: Bearer mb-你的Key"
```

**Cursor / Cherry Studio / LobeChat 等(URL 型配置)**:

```json
{
  "mcpServers": {
    "zhiji-memory": {
      "url": "https://ai-know.me/mcp",
      "headers": { "Authorization": "Bearer mb-你的Key" }
    }
  }
}
```

**字节扣子(Coze)工作流 → MCP 工具节点**:

```yaml
transport: streamable_http
url: https://ai-know.me/mcp
headers:
  Authorization: Bearer mb-你的Key
```

> 一个 Key 绑一个 userEmail,多人各建各的 Key 即天然隔离(§8)。无状态:每个请求独立,无需会话握手。

### 5.7 编程接入(LangChain / OpenAI Agents SDK)

**LangChain(Python)**:

```python
from langchain_mcp_adapters.client import MultiServerMCPClient

client = MultiServerMCPClient({
    "zhiji-memory": {
        "transport": "streamable_http",
        "url": "https://ai-know.me/mcp",
        "headers": {"Authorization": "Bearer mb-你的Key"},
    }
})
tools = await client.get_tools()   # 知己 9 个工具以 LangChain Tool 形式可用
```

**OpenAI Agents SDK(TypeScript)**:

```typescript
import { Agent, run } from "@openai/agents";
import { MCPServerStreamableHttp } from "@openai/agents";

const zhiji = new MCPServerStreamableHttp({
  url: "https://ai-know.me/mcp",
  headers: { Authorization: "Bearer mb-你的Key" },
});
const agent = new Agent({ name: "assistant", mcpServers: [zhiji] });
// agent 运行时自动列出知己 9 工具并按需调用
```

---

## 6. 工具参考(9 个)

### 6.1 `zhiji_workspace_assemble` — 统一上下文组装(旗舰)

对一个查询一次性取回"懂这个用户"所需的全部上下文。**在回答涉及用户个人情况的问题前调用它**。

**参数**:

| 参数 | 类型 | 必需 | 说明 |
|------|------|------|------|
| `query` | string | ✅ | 当前用户消息(用于检索与推理) |
| `userEmail` | string | 否 | 缺省用 `MB_USER_EMAIL` |
| `maxResults` | int 1-20 | 否 | 记忆片段上限,默认 6 |

**返回字段**(空字段自动省略):

| 字段 | 内容 |
|------|------|
| `memoryContext` | 相关记忆片段(带来源会话与日期,通常占返回主体) |
| `profile` | 用户画像摘要(7 层 37 维中的相关部分) |
| `factContext` | 已确认的结构化事实 |
| `inferenceHints` | 行为模式推论 |
| `counterfactualHint` | 假设推演(仅当查询含"假如/如果…"等反事实意图时出现) |
| `emergenceHint` | 跨域联想(罕见) |
| `thinkingSpeed` | 本次路由档位:`fast`/`medium`/`slow` |
| `memoryConfidence` | 记忆置信度 |

**调用示例**:

```json
{ "query": "根据我的锻炼习惯,帮我排下周训练计划", "maxResults": 6 }
```

**使用建议**:返回的各段直接拼入你发给 LLM 的系统提示词;`counterfactualHint`/`emergenceHint` 是启发性内容,建议以"参考"口吻使用而非当作事实。

### 6.2 `zhiji_memory_search` — 混合搜索

只要召回、不要推理时用它(比 workspace 快且轻)。

| 参数 | 类型 | 必需 | 说明 |
|------|------|------|------|
| `query` | string | ✅ | 检索词,中英文均可 |
| `userEmail` | string | 否 | 缺省用默认用户 |
| `maxResults` | int 1-50 | 否 | 默认 8 |

返回:`results[]`,每条含 `snippet`(片段)、`path`(来源)、`score`。搜索管线 = FTS trigram 全文 + bge-large-zh 1024 维向量余弦 + 时间衰减 + 访问强化 + 去重排序(11 阶段)。

### 6.3 `zhiji_memory_ingest` — 写入记忆

把对话写入长期记忆。写入后异步完成:向量嵌入、画像提取、事实抽取、重要度评分。

| 参数 | 类型 | 必需 | 说明 |
|------|------|------|------|
| `conversationId` | string | ✅ | 会话 ID;同一会话多轮用同一 ID(追加) |
| `messages` | array | ✅ | 发言列表,**字段名必须是 `author`(`user`/`bot`)和 `text`** |
| `userEmail` | string | 否 | 缺省用默认用户 |
| `botId` | string | 否 | 默认 `mcp` |

**调用示例**:

```json
{
  "conversationId": "trip-2026-07",
  "messages": [
    { "author": "user", "text": "我下周三要去北京出差,住国贸附近" },
    { "author": "bot", "text": "记下了,北京出差,下周三,国贸附近。" }
  ]
}
```

> ⚠️ 两个高频坑:①字段名写成 `role`/`content` 会返回 200 但**静默产生 0 条记忆**;②只有 user 一条发言时建议补一条简短 bot 确认,转换器按对话回合解析。

### 6.4 `zhiji_profile_get` — 用户画像

无参数(除可选 `userEmail`)。返回 7 层画像的自然语言摘要:基础身份 / 自传体记忆 / 思维准则(价值观、决策逻辑、自我认知) / 行为方式(冲突处理、表达风格、压力行为) / 内感知状态 / 动态状态 / 涌现洞察。

新用户画像为空是正常的——画像随 `ingest` 逐步累积(深层维度需跨会话重复出现才会确认,防一次性误判)。

### 6.5 `zhiji_facts_get` — 事实清单

无参数(除可选 `userEmail`)。返回结构化事实(带主体归属与置信度)。与 `memory_search` 的区别:facts 是**蒸馏后的原子事实**(如"用户的猫叫桃酥"),适合精确核对;search 返回**原始对话片段**,适合还原语境。

### 6.6 `zhiji_prospective_due` — 前瞻到期提醒(v0.2)

查询用户当前窗口内到期/临期的前瞻性意图(待办、承诺、计划)。适合 agent 在对话开始时主动提醒"该做某事了"。数据来自知己前瞻监控(prospective-monitor)。

| 参数 | 类型 | 必需 | 说明 |
|------|------|------|------|
| `userEmail` | string | 否 | 缺省用默认用户 |
| `hours` | int 1-720 | 否 | 向前扫描的小时窗口,默认 24 |

返回 `{ enabled, windowHours, count, reminders[] }`;每条含 `description`、`triggerCondition`、`status`、`dueAt`、`dueAtText`。前瞻监控未启用时返回 `enabled:false, reminders:[]`。

### 6.7 `zhiji_status` — 服务状态

无参数。返回 `files`/`chunks`/`ftsAvailable` 等。接入后第一件事建议调它验证连通。

---

### 6.8 `zhiji_ingest_file` — 多模态文件入记忆(音视频/图片/文档)

`zhiji_memory_ingest` 只收文本。要把**音频/录音、图片、PDF/Word/Excel、视频**等文件的内容写进记忆,用本工具:它先经知己既有抽取管线(Whisper 语音转写 / Tesseract OCR / 文档解析)转成文本,再走 `/api/ingest` 永久入库(向量嵌入/画像/事实抽取一并异步触发)。

**文件来源三选一**(+ 可选元信息):

| 参数 | 类型 | 说明 |
|------|------|------|
| `path` | string | MCP **服务器本机**可读的文件绝对路径(适合 stdio 本地客户端) |
| `url` | string | 文件的 http(s) URL(桥接可下载) |
| `base64` | string | 文件内容的 base64(适合远程 HTTP 客户端的小文件) |
| `filename` | string | 原始文件名(含扩展名,用于识别类型;base64/url 时建议提供) |
| `userEmail` | string | 缺省用默认用户 |
| `conversationId` | string | 归属会话;缺省自动生成 `mcp-file-<时间戳>` |
| `isUserVoice` | bool | 音视频专用:`true`=确认是用户本人录音/视频 → 声学情绪汇入其画像「声学情绪基调」;默认 `false`=他人/不确定,只存情绪库不进画像(防污染) |

返回 `{ ok, fileName, fileType, chars, conversationId }`;抽取为空(扫描件无文字/静音/不支持格式)时返回 `{ ok:false, reason }`。

**给用户的话术**:直接说"帮我把这段录音/这份文档记住"即可,AI 会调用本工具。客户端与文件都在**本机**时用 `path` 最省事;跨机器(HTTP transport)用 `url` 或 `base64`。

> ⚠️ **耗时**:音视频转写走 CPU,大文件可能数分钟——请把客户端 MCP 超时调足够大(音视频建议 ≥ 300s),否则中途超时。
> ℹ️ 音视频还会做**声学情感分析**(音量/语速/声纹情绪)存入情绪库;仅当 `isUserVoice=true` 时才汇入用户画像——**非用户本人的音频(播客/他人声音)务必留默认 `false`,否则污染画像**。

---

### 6.9 `zhiji_feedback` — 显式反馈 → 自演化奖励(v0.3)

对知己最近一次记忆召回/回答的质量提交点赞/点踩。反馈进入知己的**自演化奖励信号**,并对最近检索到的记忆块做 Q 值强化(赞)或惩罚(踩)——让 agent 的使用效果反哺记忆系统,越用越懂用户。

| 参数 | 类型 | 必需 | 说明 |
|------|------|------|------|
| `rating` | `up`/`down` | ✅ | up=有帮助/准确(+1);down=记错/答非所问(−1) |
| `weak` | bool | 否 | 弱信号:置 true 强度减半(±0.5),用于"基本对/有点偏"类不确定反馈 |
| `query` | string | 否 | 本次反馈针对的查询/话题(便于归因) |
| `note` | string | 否 | 附加说明 |
| `userEmail` | string | 否 | 缺省用默认用户 |

> ⚠️ 若希望反馈**精确落到具体记忆块**(而非仅计入全局奖励),请在同一会话里**先**调用 `zhiji_workspace_assemble` 或 `zhiji_memory_search`,**再**调用本工具。

---

## 7. 资源与提示模板

### 资源(Resources)

| URI | 内容 |
|-----|------|
| `zhiji://schema/dimensions` | 7 层 37 维画像 schema(维度 id/名称/层归属),供客户端理解画像结构 |
| `zhiji://server/status` | 服务实时状态(同 `zhiji_status`) |

### 提示模板(Prompts)

**`personal-context`** — 参数 `query`(+可选 `userEmail`)。服务端组装工作空间并编织成一段可直接使用的用户消息:"以下是关于当前用户的长期记忆上下文…用户的问题是:{query}"。适合不想自己拼上下文的客户端一键个性化。

---

## 8. 用户隔离与鉴权

- **隔离模型**:所有数据按 `userEmail` 硬隔离(存储路径、检索、画像互不可见)。MCP 层不做用户校验,`userEmail` 是**命名空间**而非凭证。
- **个人/单机场景**:设 `MB_USER_EMAIL` 即可,无需鉴权。
- **多用户/对外服务场景**:
  1. memory-bridge 侧为每个接入方签发 agent API Key(`POST /api/agents`,`mb-` 前缀),配置权限与速率限制;
  2. MCP server 设 `MB_API_KEY`,所有请求携带;
  3. **不要把可跨任意 userEmail 的 MCP 直接暴露给终端用户**——应由你的后端持有 Key 并在调用时注入正确的 `userEmail`(MCP server 是薄桥,不阻止调用方换 userEmail)。
- **数据位置**:托管模式下记忆存于 ai-know.me 服务端;自部署模式下存于你自己的知己后端。删除用户数据:`DELETE /api/user-data?email=<你的邮箱>` —— 需**登录带 Bearer JWT**、**只能删自己**(跨用户 403;agent Key 无删除权,返回 403)。前端"删除账号"按钮走此端点。

---

## 9. 性能预期

基于生产同构环境实测(2026-07):

| 操作 | 典型延迟 | 说明 |
|------|---------|------|
| `zhiji_status` / `facts_get` / `profile_get` | < 500ms | 纯读 |
| `zhiji_memory_search` | 0.5-2s | 含向量检索 |
| `zhiji_memory_ingest` | 1-3s(同步部分) | 嵌入/画像提取为异步,写入即返回 |
| `zhiji_workspace_assemble`(fast/medium 路由) | 3-8s | 常规个人问题 |
| `zhiji_workspace_assemble`(slow 路由) | **10-15s** | 触发假设推演/跨域联想等 LLM 合成 |

- 上下文体量:workspace 返回约 8-16KB 文本,其中记忆片段占 ~85%,各类 hints 合计仅 2-4%。
- 建议客户端把 MCP 工具超时设为 ≥ 60s(慢思考路由 + 首次冷缓存)。
- 写入后 ~10-20 秒嵌入完成才能被语义检索命中(全文检索即时可用)。

---

## 10. 故障排查

| 症状 | 原因 | 处理 |
|------|------|------|
| 工具列表为空/服务器启动失败 | Node < 22.12 或 SDK 未安装 | `node -v` 检查;`npm install @modelcontextprotocol/sdk` |
| 每次调用都报"缺少用户标识" | 未设 `MB_USER_EMAIL` 且未传 `userEmail` | 按 §4 设置 |
| `memory-bridge 4xx/5xx` 或连接拒绝 | `MB_BASE_URL` 指错端口/服务未启动 | `curl http://localhost:3001/api/status` 验证;注意开发 3001 / 生产 80 |
| 搜索永远返回空 | ①userEmail 与写入时不一致 ②嵌入未完成 ③连的不是存数据那个实例/库 | 先调 `zhiji_status` 看 chunks 数;确认同一 `MB_BASE_URL`+`userEmail` 写读 |
| ingest 返回 200 但搜不到任何东西 | messages 字段名用了 `role`/`content` | 改为 `author`/`text`(见 §6.3 警告) |
| workspace 偶发超时 | slow 路由 LLM 推演 + 上游 LLM 抖动 | 调大 `MB_TIMEOUT_MS` 到 90000;重试一次 |
| 中文乱码(Windows) | 终端编码非 UTF-8 | MCP stdio 本身是 UTF-8 JSON,乱码通常只影响调试输出;客户端内不受影响 |
| 客户端提示 schema 不识别 | 个别国产客户端 MCP 实现滞后 | 本 server 未用任何实验性 schema 字段;升级客户端到近期版本 |

调试利器:`npx @modelcontextprotocol/inspector node zhiji-mcp-server.mjs` 可视化逐工具调试。

---

## 11. FAQ

**Q:必须公网部署吗?**
A:不必。可直连托管的 ai-know.me;也可自部署知己后端 + 本机 MCP,数据留在你自己的部署里。

**Q:能同时接多个客户端吗?**
A:能。每个客户端各拉起一个 MCP 进程(无状态),共享同一 memory-bridge;同一 `MB_USER_EMAIL` 即共享同一份记忆——在 Cursor 里存的,Claude Desktop 里能想起来。

**Q:AI 什么时候会自动用这些工具?**
A:多数客户端由模型自主决定。经验上:含"记住/上次/我说过/我是谁"类语句会触发 search/workspace;要更稳可在客户端系统提示词里加一句"涉及用户个人信息时,先调用 zhiji_workspace_assemble"。

**Q:workspace 返回里的 `counterfactualHint` 可靠吗?**
A:它是启发性推演而非事实。实测其对最终答案无净危害(事实上下文占主导),但建议按"参考视角"使用。

**Q:和 memory-bridge 的 REST API 什么关系?**
A:MCP 是 REST 之上的标准化薄封装,便于各 AI 客户端零代码接入;程序化集成仍可直接用 REST(178 个端点)。

**Q:支持英文吗?**
A:支持(检索/画像均中英双语),但中文场景优化最深(trigram 分词 + bge-large-zh)。

---

## 12. 版本与路线图

| 版本 | 内容 | 状态 |
|------|------|------|
| v0.1.0 | 6 工具 + 2 资源 + 1 提示,stdio transport,模式 B 独立进程 | ✅ 已验证 |
| v0.2.0 | +Streamable HTTP transport(远程接入,模式 C 独立进程 PM2);+`zhiji_prospective_due`(共 7 工具);鉴权透传隔离 | ✅ 已验证 |
| v0.3.0 | +`zhiji_feedback`(显式反馈 → 自演化奖励闭环,共 8 工具) | ✅ 已验证 |
| **v0.4.0(当前)** | +`zhiji_ingest_file`(多模态文件入记忆,共 9 工具);**对外发布加固**——TLS 同源端点 `https://<域名>/mcp`(继承主站证书,模式 A 同进程)、`MCP_REQUIRE_KEY` 强制鉴权、Key 发放只认 JWT、跨用户隔离硬测 | ✅ 已验证(stdio 冒烟 11/11 + HTTP 8/8 + 隔离 10/10) |
| v0.5(计划) | 推论列表工具;资源订阅(profile/timeline 变化推送);agent Key 细粒度权限透传 | 规划中 |
| 暂不开放 | 睡眠巩固/梦境回放/涌现触发类工具 | 消融显示其产出接地性尚待结构级改进,达标后再暴露 |

**变更策略**:工具名与参数 schema 保持向后兼容;破坏性变更升 minor 版本并在本文档头部公告。

---

*知己 AI · MCP integration — 完整接入与在线文档见 <https://ai-know.me/mcp>*
