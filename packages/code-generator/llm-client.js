const LLM_TIMEOUT_MS = 300_000;
const DEFAULT_BASE_URL = "https://api.anthropic.com/v1";
const DEFAULT_MODEL = "claude-opus-5-5";

function messageText(message) {
  if (!message || typeof message !== "object") return "";
  const content = Array.isArray(message.content)
    ? message.content.map((part) => (part && typeof part.text === "string" ? part.text : "")).join("")
    : message.content;
  const parts = [content, message.reasoning_content, message.reasoning];
  return parts
    .map((p) => (typeof p === "string" ? p : ""))
    .filter(Boolean)
    .join("\n")
    .trim();
}

/**
 * One POST to {baseUrl}/chat/completions.
 * Returns { text, finishReason, refusal, usage, maxTokens }.
 */
async function chatOnce(baseUrl, apiKey, body) {
  const call = (payload) => fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
  });

  let response = await call(body);
  if (response.status === 400 && body.response_format) {
    const withoutJsonMode = Object.assign({}, body);
    delete withoutJsonMode.response_format;
    response = await call(withoutJsonMode);
  }
  if (!response.ok) {
    throw new Error(`LLM request failed: ${response.status} ${await response.text()}`);
  }
  const result = await response.json();
  const choice = (result.choices && result.choices[0]) || {};
  return {
    text: messageText(choice.message),
    finishReason: String(choice.finish_reason || ""),
    refusal: choice.message && choice.message.refusal ? String(choice.message.refusal) : "",
    usage: result.usage || {},
    maxTokens: body.max_tokens,
  };
}

function describeEmptyReply(reply, model) {
  const used = reply.usage && reply.usage.completion_tokens;
  const detail = [
    `finish_reason=${reply.finishReason || "none"}`,
    used != null ? `completion_tokens=${used}` : "",
    `max_tokens=${reply.maxTokens}`,
    `model=${model}`,
  ].filter(Boolean).join(", ");
  if (reply.finishReason === "length") {
    return `The model used its whole reply allowance on reasoning and wrote no answer (${detail}). Use a lighter model or a smaller task.`;
  }
  if (reply.refusal || /refus|content_filter|safety/i.test(reply.finishReason)) {
    return `The model declined this request and returned no text (${detail})${reply.refusal ? `: ${reply.refusal.slice(0, 300)}` : ""}.`;
  }
  return `The model returned an empty reply (${detail}).`;
}

async function chatText(baseUrl, apiKey, payload, messages) {
  const body = Object.assign({}, payload, { messages });
  let reply = await chatOnce(baseUrl, apiKey, body);
  if (!reply.text && reply.finishReason === "length") {
    const roomier = Math.min(Number(payload.max_tokens) * 2, 32000);
    if (roomier > payload.max_tokens) {
      reply = await chatOnce(baseUrl, apiKey, Object.assign({}, body, { max_tokens: roomier }));
    }
  }
  if (!reply.text) throw new Error(describeEmptyReply(reply, payload.model));
  return reply;
}

/**
 * Build the /chat/completions request body for the configured provider.
 */
function buildChatPayload(baseUrl, model, messages) {
  const isNvidia = /integrate\.api\.nvidia\.com/i.test(baseUrl) || /^nvidia\//i.test(String(model));
  const isAnthropicHost = /\/\/api\.anthropic\.com(?:[/:]|$)/i.test(baseUrl);
  const isClaudeModel = /(?:^|\/)claude-/i.test(String(model));

  const payload = { model, max_tokens: isAnthropicHost || isClaudeModel ? 16000 : 8192, messages };
  if (!isAnthropicHost && !isClaudeModel) payload.temperature = 0.2;

  if (isNvidia) {
    payload.chat_template_kwargs = { enable_thinking: false };
  } else if (!isAnthropicHost) {
    payload.response_format = { type: "json_object" };
  }
  return payload;
}

/**
 * Stream a chat completion. Yields text deltas as they arrive.
 * Falls back to a single chatOnce chunk when the provider does not stream.
 * Existing chatOnce callers are unchanged.
 */
async function* chatStream(baseUrl, apiKey, body) {
  const payload = Object.assign({}, body, { stream: true });
  let response;
  try {
    response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
    });
  } catch (err) {
    const once = await chatOnce(baseUrl, apiKey, body);
    if (once.text) yield once.text;
    return;
  }

  if (!response.ok) {
    throw new Error(`LLM stream failed: ${response.status} ${await response.text()}`);
  }

  const contentType = String(response.headers.get("content-type") || "");
  if (!contentType.includes("text/event-stream") || !response.body) {
    const result = await response.json();
    const choice = (result.choices && result.choices[0]) || {};
    const text = messageText(choice.message);
    if (text) yield text;
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const data = trimmed.slice(5).trim();
      if (data === "[DONE]") return;
      try {
        const parsed = JSON.parse(data);
        const delta = parsed.choices && parsed.choices[0] && parsed.choices[0].delta;
        const piece = delta && typeof delta.content === "string" ? delta.content : "";
        if (piece) yield piece;
      } catch (_) { /* skip malformed SSE chunks */ }
    }
  }
}

module.exports = {
  LLM_TIMEOUT_MS,
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  messageText,
  chatOnce,
  chatStream,
  describeEmptyReply,
  chatText,
  buildChatPayload,
};
