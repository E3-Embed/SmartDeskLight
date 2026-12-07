import { sendOrBufferMockCmd } from "@/lib/mock";
import { ensureSource, sourceKind } from "@/lib/source";
import { sendOrBufferMqttCmd } from "@/lib/source/mqtt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MODES = ["reading", "coding", "drawing"] as const;
const FEEDBACK = ["too_bright", "too_dim"] as const;

type Mode = (typeof MODES)[number];
type Feedback = (typeof FEEDBACK)[number];

const MAX_BODY_BYTES = 512;

export async function POST(request: Request) {
  ensureSource();

  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) {
    return Response.json({ ok: false, error: "Command payload is too large" }, { status: 413 });
  }

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return Response.json({ ok: false, error: "Invalid JSON payload" }, { status: 400 });
  }

  if (typeof body !== "object" || body === null) {
    return Response.json({ ok: false, error: "Invalid command payload" }, { status: 400 });
  }

  const record = body as Record<string, unknown>;
  const mode = typeof record.mode === "string" ? record.mode : undefined;
  const feedback = typeof record.feedback === "string" ? record.feedback : undefined;

  const validMode = mode && MODES.includes(mode as Mode) ? (mode as Mode) : null;
  const validFeedback =
    feedback && FEEDBACK.includes(feedback as Feedback) ? (feedback as Feedback) : null;

  if (!validMode && !validFeedback) {
    return Response.json(
      { ok: false, error: "Unsupported mode or feedback command" },
      { status: 400 },
    );
  }

  const command: { mode?: Mode; feedback?: Feedback } = {};
  if (validMode) command.mode = validMode;
  if (validFeedback) command.feedback = validFeedback;

  const now = Date.now();
  const kind = sourceKind();
  const result =
    kind === "mock" ? sendOrBufferMockCmd(command) : sendOrBufferMqttCmd(command);

  return Response.json({
    ok: true,
    simulated: kind === "mock",
    queued: result.queued,
    queue: result.queue,
    command,
    at: now,
  });
}
