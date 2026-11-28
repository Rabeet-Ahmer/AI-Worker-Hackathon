import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

const getTimeInputSchema = z.object({
  timezone: z
    .string()
    .trim()
    .min(1, "Timezone must not be empty.")
    .max(64, "Timezone must be 64 characters or fewer.")
    .optional()
    .describe(
      "Optional IANA timezone identifier (e.g. 'UTC', 'America/New_York', 'Europe/London'). Defaults to 'UTC'.",
    ),
});

const getTimeOutputSchema = z.object({
  timezone: z.string().describe("Resolved IANA timezone identifier."),
  iso: z.string().describe("Current UTC timestamp in ISO-8601 format."),
  formatted: z.string().describe("Human-readable date and time in the requested timezone."),
});

/** Registers the read-only `get_time` tool on a per-request `McpServer` instance. */
export function registerGetTimeTool(server: McpServer): void {
  server.registerTool(
    "get_time",
    {
      title: "Get Current Time",
      description:
        "Get the current date and time, optionally formatted for a specific IANA timezone (such as America/New_York or Asia/Karachi). Defaults to UTC when no timezone is provided.",
      inputSchema: getTimeInputSchema,
      outputSchema: getTimeOutputSchema,
      annotations: {
        title: "Get Current Time",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ timezone }) => {
      const resolvedTimezone = timezone ?? "UTC";
      const now = new Date();

      let formatted: string;
      try {
        formatted = new Intl.DateTimeFormat("en-US", {
          timeZone: resolvedTimezone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
      } catch (error) {
        if (error instanceof RangeError) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `Invalid IANA timezone "${resolvedTimezone}". Provide a valid IANA identifier such as "UTC", "America/New_York", or "Europe/London".`,
              },
            ],
          };
        }
        throw error;
      }

      const iso = now.toISOString();
      const structuredContent = {
        timezone: resolvedTimezone,
        iso,
        formatted,
      };

      return {
        content: [
          {
            type: "text",
            text: `Current time in ${resolvedTimezone}: ${formatted} (${iso})`,
          },
        ],
        structuredContent,
      };
    },
  );
}
