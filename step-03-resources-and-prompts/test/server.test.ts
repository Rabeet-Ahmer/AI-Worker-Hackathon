import { env, exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { mcpHandler } from "../src/index.js";

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string | null;
  result?: unknown;
  error?: { code: number; message: string };
}

interface ToolErrorResult {
  isError?: boolean;
  content: Array<{ type: string; text: string }>;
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

function expectRecoverableToolError(res: { status: number; body: JsonRpcResponse }): string {
  expect(res.status).toBe(200);
  expect(res.body.error).toBeUndefined();
  const result = res.body.result as ToolErrorResult;
  expect(result.isError).toBe(true);
  const text = result.content[0]?.text ?? "";
  expect(text.length).toBeGreaterThan(0);
  return text;
}

describe("learn-mcp-step-03", () => {
  it("returns 404 for routes other than /mcp", async () => {
    const response = await exports.default.fetch("http://localhost/");
    expect(response.status).toBe(404);
  });

  it("lists the four notes tools with required annotations", async () => {
    const { status, body } = await postMcp("tools/list");
    expect(status).toBe(200);
    expect(body.error).toBeUndefined();

    const result = body.result as {
      tools: Array<{
        name: string;
        annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; title?: string };
      }>;
    };
    const byName = new Map(result.tools.map((tool) => [tool.name, tool]));
    expect([...byName.keys()].sort()).toEqual([
      "create_note",
      "delete_note",
      "get_note",
      "list_notes",
    ]);

    expect(byName.get("list_notes")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("get_note")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("create_note")?.annotations?.readOnlyHint).toBe(false);
    expect(byName.get("delete_note")?.annotations?.destructiveHint).toBe(true);
  });

  it("persists notes in KV across create, list, get, and delete requests", async () => {
    const created = await postMcp("tools/call", {
      name: "create_note",
      arguments: {
        title: "Karachi Foods price list",
        body: "Called Ali at Karachi Foods; wants a price list on Friday.",
        category: "follow_up",
      },
    });
    expect(created.status).toBe(200);
    expect(created.body.error).toBeUndefined();

    const createdResult = created.body.result as {
      isError?: boolean;
      structuredContent: {
        id: string;
        title: string;
        category: string;
        body: string;
        createdAt: string;
      };
    };
    expect(createdResult.isError).toBeUndefined();
    const noteId = createdResult.structuredContent.id;
    expect(createdResult.structuredContent.category).toBe("follow_up");

    const listed = await postMcp("tools/call", {
      name: "list_notes",
      arguments: { category: "follow_up" },
    });
    expect(listed.status).toBe(200);
    const listedResult = listed.body.result as {
      structuredContent: {
        notes: Array<{ id: string; title: string; category: string }>;
        count: number;
      };
    };
    expect(listedResult.structuredContent.count).toBeGreaterThanOrEqual(1);
    expect(listedResult.structuredContent.notes.some((n) => n.id === noteId)).toBe(true);

    const fetched = await postMcp("tools/call", {
      name: "get_note",
      arguments: { id: noteId },
    });
    expect(fetched.status).toBe(200);
    const fetchedResult = fetched.body.result as {
      isError?: boolean;
      structuredContent: { id: string; title: string; body: string; category: string };
    };
    expect(fetchedResult.isError).toBeUndefined();
    expect(fetchedResult.structuredContent.body).toContain("Karachi Foods");

    const deleted = await postMcp("tools/call", {
      name: "delete_note",
      arguments: { id: noteId },
    });
    expect(deleted.status).toBe(200);
    const deletedResult = deleted.body.result as {
      isError?: boolean;
      structuredContent: { deleted: boolean; id: string; title: string };
    };
    expect(deletedResult.isError).toBeUndefined();
    expect(deletedResult.structuredContent).toEqual({
      deleted: true,
      id: noteId,
      title: "Karachi Foods price list",
    });

    const missingAfterDelete = await postMcp("tools/call", {
      name: "get_note",
      arguments: { id: noteId },
    });
    const missingText = expectRecoverableToolError(missingAfterDelete);
    expect(missingText).toContain("was not found");
    expect(missingText).toContain("list_notes");
  });

  it("filters notes by category and returns recoverable errors for missing notes, bad inputs, bad cursors, and corrupted records", async () => {
    const pricing = await postMcp("tools/call", {
      name: "create_note",
      arguments: {
        title: "Q4 wholesale tier",
        body: "Review 5% discount for bulk orders.",
        category: "pricing",
      },
    });
    const pricingId = (
      pricing.body.result as { structuredContent: { id: string } }
    ).structuredContent.id;

    const issueOnly = await postMcp("tools/call", {
      name: "list_notes",
      arguments: { category: "issue" },
    });
    const issueResult = issueOnly.body.result as {
      structuredContent: { notes: Array<{ id: string }> };
    };
    expect(issueResult.structuredContent.notes.some((n) => n.id === pricingId)).toBe(false);

    const missingDelete = await postMcp("tools/call", {
      name: "delete_note",
      arguments: { id: "00000000-0000-4000-8000-000000000000" },
    });
    const missingDeleteText = expectRecoverableToolError(missingDelete);
    expect(missingDeleteText).toContain("was not found");
    expect(missingDeleteText).toContain("list_notes");

    const invalidUuid = await postMcp("tools/call", {
      name: "get_note",
      arguments: { id: "not-a-uuid" },
    });
    const invalidUuidText = expectRecoverableToolError(invalidUuid);
    expect(invalidUuidText).toContain("UUID");
    expect(invalidUuidText).toContain("list_notes");

    const invalidCreate = await postMcp("tools/call", {
      name: "create_note",
      arguments: { title: "   ", body: "Missing title" },
    });
    const invalidCreateText = expectRecoverableToolError(invalidCreate);
    expect(invalidCreateText).toContain("Title");

    const invalidLimit = await postMcp("tools/call", {
      name: "list_notes",
      arguments: { limit: 999 },
    });
    const invalidLimitText = expectRecoverableToolError(invalidLimit);
    expect(invalidLimitText).toContain("50");

    const invalidCategory = await postMcp("tools/call", {
      name: "list_notes",
      arguments: { category: "billing" },
    });
    const invalidCategoryText = expectRecoverableToolError(invalidCategory);
    expect(invalidCategoryText).toContain("account");

    const corruptedId = "11111111-1111-4111-8111-111111111111";
    await env.NOTES.put(`note:${corruptedId}`, "{not-valid-json");
    const corruptedGet = await postMcp("tools/call", {
      name: "get_note",
      arguments: { id: corruptedId },
    });
    const corruptedText = expectRecoverableToolError(corruptedGet);
    expect(corruptedText).toContain("not valid JSON");
    expect(corruptedText).toContain("list_notes");
  });

  it("exposes notes as note://{id} resources across templates/list, resources/list, and resources/read", async () => {
    const templatesRes = await postMcp("resources/templates/list");
    expect(templatesRes.status).toBe(200);
    expect(templatesRes.body.error).toBeUndefined();
    const templatesResult = templatesRes.body.result as {
      resourceTemplates: Array<{ name: string; uriTemplate: string; mimeType?: string }>;
    };
    expect(templatesResult.resourceTemplates).toEqual([
      expect.objectContaining({
        name: "note",
        uriTemplate: "note://{id}",
        mimeType: "text/plain",
      }),
    ]);

    const created = await postMcp("tools/call", {
      name: "create_note",
      arguments: {
        title: "Lahore Mart restock",
        body: "Confirm 40 cartons of cooking oil by Tuesday.",
        category: "account",
      },
    });
    const noteId = (
      created.body.result as { structuredContent: { id: string } }
    ).structuredContent.id;
    const noteUri = `note://${noteId}`;

    const listRes = await postMcp("resources/list");
    expect(listRes.status).toBe(200);
    expect(listRes.body.error).toBeUndefined();
    const listResult = listRes.body.result as {
      resources: Array<{ uri: string; name: string; mimeType?: string }>;
    };
    expect(listResult.resources).toContainEqual(
      expect.objectContaining({
        uri: noteUri,
        name: "Lahore Mart restock",
        mimeType: "text/plain",
      }),
    );

    const readRes = await postMcp("resources/read", { uri: noteUri });
    expect(readRes.status).toBe(200);
    expect(readRes.body.error).toBeUndefined();
    const readResult = readRes.body.result as {
      contents: Array<{ uri: string; mimeType?: string; text?: string }>;
    };
    expect(readResult.contents).toHaveLength(1);
    expect(readResult.contents[0]?.uri).toBe(noteUri);
    expect(readResult.contents[0]?.mimeType).toBe("text/plain");
    expect(readResult.contents[0]?.text).toContain("Lahore Mart restock");
    expect(readResult.contents[0]?.text).toContain("Confirm 40 cartons of cooking oil by Tuesday.");

    await postMcp("tools/call", {
      name: "delete_note",
      arguments: { id: noteId },
    });

    const listAfterDelete = await postMcp("resources/list");
    const afterDeleteResources = (
      listAfterDelete.body.result as { resources: Array<{ uri: string }> }
    ).resources;
    expect(afterDeleteResources.some((r) => r.uri === noteUri)).toBe(false);

    const missingRead = await postMcp("resources/read", { uri: noteUri });
    expect(missingRead.status).toBe(200);
    expect(missingRead.body.error?.code).toBe(-32602);
    expect(missingRead.body.error?.message).toContain("was not found");

    const invalidUuidRead = await postMcp("resources/read", { uri: "note://not-a-uuid" });
    expect(invalidUuidRead.status).toBe(200);
    expect(invalidUuidRead.body.error?.code).toBe(-32602);
    expect(invalidUuidRead.body.error?.message).toContain("Invalid note resource URI");
  });

  it("advertises resources.listChanged and calls handler.notify.resourcesChanged() on create and delete", async () => {
    const initRes = await postMcp("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "vitest", version: "1.0.0" },
    });
    expect(initRes.status).toBe(200);
    const initResult = initRes.body.result as {
      capabilities?: { resources?: { listChanged?: boolean } };
    };
    expect(initResult.capabilities?.resources?.listChanged).toBe(true);

    const resourcesChangedSpy = vi.spyOn(mcpHandler.notify, "resourcesChanged");
    try {
      const created = await postMcp("tools/call", {
        name: "create_note",
        arguments: {
          title: "Quetta Traders quote",
          body: "Send updated rice wholesale tier.",
          category: "pricing",
        },
      });
      const noteId = (
        created.body.result as { structuredContent: { id: string } }
      ).structuredContent.id;
      expect(resourcesChangedSpy).toHaveBeenCalledTimes(1);

      await postMcp("tools/call", {
        name: "delete_note",
        arguments: { id: "00000000-0000-4000-8000-000000000000" },
      });
      expect(resourcesChangedSpy).toHaveBeenCalledTimes(1);

      await postMcp("tools/call", {
        name: "delete_note",
        arguments: { id: noteId },
      });
      expect(resourcesChangedSpy).toHaveBeenCalledTimes(2);
    } finally {
      resourcesChangedSpy.mockRestore();
    }
  });

  it("exposes summarize_notes prompt with optional tag and guides the model to use tools and resources", async () => {
    const listRes = await postMcp("prompts/list");
    expect(listRes.status).toBe(200);
    expect(listRes.body.error).toBeUndefined();
    const listResult = listRes.body.result as {
      prompts: Array<{
        name: string;
        title?: string;
        description?: string;
        arguments?: Array<{ name: string; required?: boolean }>;
      }>;
    };
    expect(listResult.prompts).toHaveLength(1);
    expect(listResult.prompts[0]).toMatchObject({
      name: "summarize_notes",
      title: "Summarize Notes",
      arguments: [expect.objectContaining({ name: "tag", required: false })],
    });

    const defaultPrompt = await postMcp("prompts/get", {
      name: "summarize_notes",
      arguments: {},
    });
    expect(defaultPrompt.status).toBe(200);
    expect(defaultPrompt.body.error).toBeUndefined();
    const defaultResult = defaultPrompt.body.result as {
      messages: Array<{ role: string; content: { type: string; text: string } }>;
    };
    expect(defaultResult.messages).toHaveLength(1);
    expect(defaultResult.messages[0]?.role).toBe("user");
    const defaultText = defaultResult.messages[0]?.content.text ?? "";
    expect(defaultText).toContain("note://{id}");
    expect(defaultText).toContain("list_notes");
    expect(defaultText).toContain("get_note");
    expect(defaultText).toContain("Include all saved Stockroom account notes.");

    const categoryPrompt = await postMcp("prompts/get", {
      name: "summarize_notes",
      arguments: { tag: "pricing" },
    });
    expect(categoryPrompt.status).toBe(200);
    const categoryText = (
      categoryPrompt.body.result as {
        messages: Array<{ content: { text: string } }>;
      }
    ).messages[0]?.content.text;
    expect(categoryText).toContain('category: "pricing"');
    expect(categoryText).toContain("list_notes");
    expect(categoryText).toContain("note://{id}");

    const topicPrompt = await postMcp("prompts/get", {
      name: "summarize_notes",
      arguments: { tag: "Karachi Foods" },
    });
    expect(topicPrompt.status).toBe(200);
    const topicText = (
      topicPrompt.body.result as {
        messages: Array<{ content: { text: string } }>;
      }
    ).messages[0]?.content.text;
    expect(topicText).toContain('related to "Karachi Foods"');
  });
});
