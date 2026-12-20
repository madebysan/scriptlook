// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/extract-screenplay/route";

// This route uses Node HTTPS directly. Replace the transport before loading it.
const postJson = vi.hoisted(() => vi.fn());
vi.mock("@/lib/http-json", () => ({
  postJson,
  ReplyTimeoutError: class extends Error {},
}));

const marker = "SYNTHETIC_PRIVATE_SCENE";
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = {
      stream: () => ({
        finalMessage: async () => ({
          stop_reason: "end_turn",
          content: [{ type: "text", text: marker }],
        }),
      }),
    };
  },
}));

afterEach(() => {
  postJson.mockReset();
  vi.restoreAllMocks();
});

function request(provider: string) {
  return new NextRequest("http://localhost/api/extract-screenplay", {
    method: "POST",
    body: JSON.stringify({ text: marker, apiKey: "dummy", apiProvider: provider }),
  });
}

it.each(["openai", "anthropic"])("keeps malformed %s replies out of logs", async (provider) => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  postJson.mockResolvedValue(Response.json({
    choices: [{ finish_reason: "stop", message: { content: marker } }],
  }));
  const reply = await POST(request(provider));
  expect(reply.status).toBe(422);
  expect(JSON.stringify(log.mock.calls)).not.toContain(marker);
  expect(await reply.text()).not.toContain(marker);
});

it("does not log raw provider exceptions", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  postJson.mockRejectedValue(new Error(marker));
  const reply = await POST(request("openai"));
  expect(await reply.text()).not.toContain(marker);
  expect(log.mock.calls.flat().map(String).join(" ")).not.toContain(marker);
});
