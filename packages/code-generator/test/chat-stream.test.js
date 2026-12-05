const test = require("node:test");
const assert = require("node:assert/strict");
const { chatStream } = require("../llm-client");

test("chatStream yields deltas from an SSE body", async () => {
  const realFetch = global.fetch;
  global.fetch = async () => {
    const chunks = [
      "data: {\"choices\":[{\"delta\":{\"content\":\"Hello\"}}]}\n\n",
      "data: {\"choices\":[{\"delta\":{\"content\":\" world\"}}]}\n\n",
      "data: [DONE]\n\n",
    ];
    let i = 0;
    return {
      ok: true,
      status: 200,
      headers: { get: () => "text/event-stream" },
      body: {
        getReader() {
          return {
            async read() {
              if (i >= chunks.length) return { done: true, value: undefined };
              const value = new TextEncoder().encode(chunks[i++]);
              return { done: false, value };
            },
          };
        },
      },
    };
  };
  try {
    const parts = [];
    for await (const piece of chatStream("https://example.test/v1", "key", {
      model: "x",
      messages: [],
    })) {
      parts.push(piece);
    }
    assert.deepEqual(parts, ["Hello", " world"]);
  } finally {
    global.fetch = realFetch;
  }
});
