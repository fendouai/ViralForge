# ViralForge MCP server

零依赖的 MCP stdio server（newline-delimited JSON-RPC 2.0）。

```json
{
  "mcpServers": {
    "viralforge": {
      "command": "node",
      "args": ["/absolute/path/to/viralforge/mcp/server.mjs"]
    }
  }
}
```

Tools: `list_cases`, `get_case`, `analyze_video`, `build_project`, `publish_variant`。

`publish_variant`（可选）：通过 [Upload-Post](https://www.upload-post.com) 发布一个已渲染的变体，用于真实平台 A/B 测试。
不带 `confirm: true` 时只返回预览；密钥只在服务端环境变量中（`UPLOAD_POST_API_KEY`、`UPLOAD_POST_USER`），
未设置时不影响其他工具。每条发布都带 AI 生成标识（`is_ai_generated=true`），变体 ID 作为 `external_id`。

```bash
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"cli","version":"1"}}}' \
  | node mcp/server.mjs
```
