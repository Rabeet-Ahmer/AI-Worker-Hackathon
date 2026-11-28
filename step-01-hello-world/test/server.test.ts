import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: unknown;
  error?: { code: number; message: string };
}

async function postMcp(
  method: string,
  params: Record<string, unknown> = {},
  id: number | string = 1,
): Promise<{ status: number; body: JsonRpcResponse }> {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params,
    }),
  });

  const contentType = response.headers.get("content-type") ?? "";
  let body: JsonRpcResponse;
  if (contentType.includes("text/event-stream")) {
    const raw = await response.text();
    const dataLine = raw
      .split(/\r?\n/)
      .find((line) => line.startsWith("data: "));
    if (!dataLine) {
      throw new Error(`Expected SSE data event, received: ${raw}`);
    }
    body = JSON.parse(dataLine.slice("data: ".length)) as JsonRpcResponse;
  } else {
    body = (await response.json()) as JsonRpcResponse;
  }

  return { status: response.status, body };
}

describe("learn-mcp-step-01", () => {
  it("returns 404 for routes other than /mcp", async () => {
    const response = await exports.default.fetch("http://localhost/");
    expect(response.status).toBe(404);
  });

  it("lists greet and get_time tools", async () => {
    const { status, body } = await postMcp("tools/list");
    expect(status).toBe(200);
    expect(body.error).toBeUndefined();

    const result = body.result as { tools: Array<{ name: string }> };
    const names = result.tools.map((tool) => tool.name).sort();
    expect(names).toEqual(["get_time", "greet"]);
  });

  it("returns current time in UTC by default, formats valid timezones, and handles invalid timezones", async () => {
    const utc = await postMcp("tools/call", {
      name: "get_time",
      arguments: {},
    });
    expect(utc.status).toBe(200);
    const utcResult = utc.body.result as {
      isError?: boolean;
      structuredContent: { timezone: string; iso: string; formatted: string };
    };
    expect(utcResult.isError).toBeUndefined();
    expect(utcResult.structuredContent.timezone).toBe("UTC");
    expect(Date.parse(utcResult.structuredContent.iso)).not.toBeNaN();

    const valid = await postMcp("tools/call", {
      name: "get_time",
      arguments: { timezone: "America/New_York" },
    });
    expect(valid.status).toBe(200);
    const validResult = valid.body.result as {
      isError?: boolean;
      structuredContent: { timezone: string; iso: string; formatted: string };
    };
    expect(validResult.isError).toBeUndefined();
    expect(validResult.structuredContent.timezone).toBe("America/New_York");
    expect(Date.parse(validResult.structuredContent.iso)).not.toBeNaN();

    const invalid = await postMcp("tools/call", {
      name: "get_time",
      arguments: { timezone: "Mars/Olympus_Mons" },
    });
    expect(invalid.status).toBe(200);
    const invalidResult = invalid.body.result as {
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
    };
    expect(invalidResult.isError).toBe(true);
    expect(invalidResult.content[0]?.text).toContain("Invalid IANA timezone");
  });

  it("handles 20 concurrent greet calls without leaking state between requests", async () => {
    const requests = Array.from({ length: 20 }, (_, index) => {
      const name = `Learner-${index}`;
      return postMcp(
        "tools/call",
        {
          name: "greet",
          arguments: { name },
        },
        index + 1,
      ).then((res) => ({ index, name, res }));
    });

    const responses = await Promise.all(requests);

    for (const { index, name, res } of responses) {
      expect(res.status).toBe(200);
      expect(res.body.id).toBe(index + 1);
      expect(res.body.error).toBeUndefined();

      const result = res.body.result as {
        content: Array<{ type: string; text: string }>;
        structuredContent: { greeting: string; name: string };
      };

      expect(result.structuredContent.name).toBe(name);
      expect(result.structuredContent.greeting).toContain(`Hello, ${name}!`);
      expect(result.content[0]?.text).toContain(`Hello, ${name}!`);
    }
  });
});
