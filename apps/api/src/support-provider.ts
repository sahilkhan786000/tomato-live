import { z } from "zod";
import {
  geminiEndpoint,
  groqEndpoint,
  openAIEndpoint,
  type Config,
} from "./config.js";

const callSchema = z.object({
  id: z.string().min(1).max(128),
  // Echo Gemini's opaque signature only in the current tool exchange.
  extra_content: z
    .object({ google: z.object({ thought_signature: z.string().max(24576) }) })
    .optional(),
  type: z.literal("function"),
  function: z.object({
    name: z.string().min(1).max(64),
    arguments: z.string().max(512),
  }),
});
const messageSchema = z.object({
  content: z.string().max(2048).nullable().optional(),
  tool_calls: z.array(callSchema).max(6).optional(),
});
const responseSchema = z.object({
  choices: z.array(z.object({ message: messageSchema })).length(1),
});
type Message =
  | { role: "system" | "user"; content: string }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: z.infer<typeof callSchema>[];
    }
  | { role: "tool"; content: string; tool_call_id: string };
export type ToolDefinition = {
  name: string;
  description: string;
  parameters: unknown;
};

export class ProviderUnavailable extends Error {
  constructor(readonly reason: "rate_limited" | "unavailable") {
    super("Support provider unavailable");
  }
}

async function boundedJson(response: Response) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new ProviderUnavailable(
      response.status === 429 ? "rate_limited" : "unavailable",
    );
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let data = "",
    size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 32_768) throw new Error("Provider response too large");
      data += decoder.decode(part.value, { stream: true });
    }
    return JSON.parse(data + decoder.decode()) as unknown;
  } finally {
    await reader.cancel();
    reader.releaseLock();
  }
}

export async function runProvider(
  config: Config,
  context: Record<string, unknown>,
  answerSchema: Record<string, unknown>,
  instructions: string,
  definitions: ToolDefinition[],
  execute: (name: string, args: string) => Promise<unknown>,
  checkDraft?: (draft: unknown) => void,
) {
  const {
    SUPPORT_LLM_URL: url,
    SUPPORT_LLM_KEY: key,
    SUPPORT_LLM_MODEL: model,
    SUPPORT_LLM_TIMEOUT_MS: timeout,
  } = config;
  if (!url || !key || !model) throw new Error("Support provider is disabled");
  const signal = AbortSignal.timeout(timeout);
  const messages: Message[] = [
    { role: "system", content: instructions },
    { role: "user", content: JSON.stringify(context) },
  ];
  const groq = url === groqEndpoint;
  const gemini = url === geminiEndpoint;
  const bundled = groq || gemini;
  const tools = definitions.map((definition) => ({
    type: "function",
    function: bundled ? definition : { ...definition, strict: true },
  }));
  const seen = new Set<string>();
  for (let turn = 0; turn < 4; turn++) {
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
      signal,
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages,
        ...(gemini && model === "gemini-3.1-flash-lite"
          ? { reasoning_effort: "minimal" }
          : {}),
        ...(groq && model.startsWith("openai/gpt-oss-")
          ? { reasoning_effort: "low" }
          : {}),
        // Bundled tool use and structured responses are separate requests.
        ...(bundled && turn > 0
          ? groq
            ? { response_format: { type: "json_object" } }
            : {}
          : { tools, tool_choice: turn === 0 ? "required" : "auto" }),
        ...(url === openAIEndpoint || (gemini && turn > 0)
          ? {
              ...(gemini ? {} : { store: false }),
              response_format: {
                type: "json_schema",
                json_schema: {
                  name: "order_support",
                  strict: true,
                  schema: answerSchema,
                },
              },
            }
          : {}),
        ...(gemini
          ? { max_tokens: 2048 }
          : { max_completion_tokens: groq ? 1024 : 512 }),
      }),
    });
    const { message } = responseSchema.parse(await boundedJson(response))
      .choices[0];
    const calls = message.tool_calls ?? [];
    if (!calls.length) {
      if (!seen.size || !message.content)
        throw new Error("Missing grounded provider result");
      // One correction using the same authorized tool result and deadline.
      // Never echo rejected prose or offer additional tools.
      if (gemini && turn === 1 && checkDraft) {
        try {
          checkDraft(JSON.parse(message.content));
        } catch {
          messages[0] = {
            role: "system",
            content:
              instructions +
              "\nRewrite concisely. Use only the current tool facts. State the immediate blocker if known. Omit predictions, later stages, timestamps and extra explanations.",
          };
          continue;
        }
      }
      return JSON.parse(message.content) as unknown;
    }
    if (
      (bundled && (turn !== 0 || calls.length !== 1)) ||
      turn === 3 ||
      seen.size + calls.length > 12
    )
      throw new Error("Tool budget exhausted");
    // Preserve the assistant's call IDs for the provider's native tool protocol.
    messages.push({ role: "assistant", content: null, tool_calls: calls });
    for (const call of calls) {
      signal.throwIfAborted();
      if (seen.has(call.id)) throw new Error("Duplicate provider tool ID");
      seen.add(call.id);
      const result = await execute(call.function.name, call.function.arguments);
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify(result),
      });
    }
  }
  throw new Error("Provider turn budget exhausted");
}
