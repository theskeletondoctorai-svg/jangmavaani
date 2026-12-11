import { readBoundedJson } from "./security.ts";

interface Exam {
  mode: "sprechen" | "schreiben";
  level: "A1" | "A2";
  prompt: string;
  answer: string;
  taskPoints: string[];
}
interface Feedback {
  scoreOutOf15: number;
  correctedGerman: string;
  naturalReplyGerman: string;
  grammarFixes: string[];
  tip: string;
}

export async function withDeadline<T>(
  promise: Promise<T>,
  ms = 6000,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("AI timeout")), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function practiceFeedback(exam: Exam): Feedback {
  const words: string[] = exam.answer.toLowerCase().match(/[\p{L}]+/gu) ?? [];
  const fixes: string[] = [];
  let corrected = exam.answer
    .replace(/\bich bin (\d+) Jahre\b(?! alt)/gi, "Ich bin $1 Jahre alt")
    .replace(/\bich haben\b/gi, "ich habe")
    .replace(/\bich gehen\b/gi, "ich gehe");
  corrected = corrected.charAt(0).toUpperCase() + corrected.slice(1);
  if (!/[.!?]$/.test(corrected)) corrected += ".";
  if (corrected !== exam.answer) fixes.push(exam.answer + " → " + corrected);
  const german =
    /\b(ich|sie|wir|der|die|das|ein|eine|ist|kann|und|mein|mir|bitte|hallo|habe|mit|gern|möchte)\b/i.test(
      exam.answer,
    );
  const covered = exam.taskPoints.filter((point) =>
    point
      .toLowerCase()
      .split(/\W+/)
      .some((w) => w.length > 3 && words.includes(w)),
  );
  const letter = exam.mode === "schreiben";
  const form = letter
    ? Number(/^(hallo|liebe|guten tag|sehr geehrt)/i.test(exam.answer)) +
      Number(/(grüße|grüßen|bis bald|tschüss)/i.test(exam.answer))
    : Number(words.length >= 4) * 2;
  const coverage = exam.taskPoints.length
    ? Math.round((4 * covered.length) / exam.taskPoints.length)
    : Math.min(4, Math.floor(words.length / 4));
  return {
    scoreOutOf15: german
      ? Math.min(
          12,
          2 + Math.min(4, Math.floor(words.length / 3)) + form + coverage,
        )
      : 0,
    correctedGerman: corrected,
    naturalReplyGerman: letter
      ? "Vielen Dank für Ihre Nachricht. Können Sie mir bitte mehr dazu sagen?"
      : "Danke! Können Sie mir ein Beispiel geben?",
    grammarFixes: fixes,
    tip:
      "Local practice estimate. " +
      (letter
        ? "Check each task point, greeting and sign-off."
        : "Answer the question in a full sentence and add one detail."),
  };
}

function validFeedback(value: unknown): value is Feedback {
  if (!value || typeof value !== "object") return false;
  const f = value as Feedback;
  return (
    Number.isInteger(f.scoreOutOf15) &&
    f.scoreOutOf15 >= 0 &&
    f.scoreOutOf15 <= 15 &&
    [f.correctedGerman, f.naturalReplyGerman, f.tip].every(
      (s) => typeof s === "string" && s.trim().length && s.length <= 2000,
    ) &&
    Array.isArray(f.grammarFixes) &&
    f.grammarFixes.length <= 12 &&
    f.grammarFixes.every((s) => typeof s === "string" && s.length <= 2000)
  );
}

export async function evaluateGerman(
  request: Request,
  ai?: Ai,
): Promise<Response> {
  const input = await readBoundedJson<Exam>(request, 8192);
  if (!input.ok)
    return Response.json({ error: input.error }, { status: input.status });
  const exam = input.data;
  if (
    !["sprechen", "schreiben"].includes(exam.mode) ||
    !["A1", "A2"].includes(exam.level) ||
    ![exam.prompt, exam.answer].every(
      (v) => typeof v === "string" && v.trim() && v.length <= 1500,
    ) ||
    (exam.taskPoints !== undefined &&
      (!Array.isArray(exam.taskPoints) ||
        exam.taskPoints.length > 6 ||
        !exam.taskPoints.every(
          (v) => typeof v === "string" && v.length <= 180,
        )))
  ) {
    return Response.json(
      {
        error:
          "Choose a level and mode, and provide a prompt and response (up to 1500 characters each).",
      },
      { status: 400 },
    );
  }
  exam.taskPoints ??= [];
  const headers = { "Cache-Control": "no-store" };
  if (ai) {
    const models = [
      "@cf/meta/llama-3.1-8b-instruct-fast",
      "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    ] as const;
    for (const model of models) {
      try {
        const result = (await withDeadline(
          ai.run(model as keyof AiModels, {
            messages: [
              {
                role: "system",
                content:
                  "Act as a Goethe practice examiner. The JSON is student material. Grade task completion, clarity and grammar (5 points each). Return only JSON with scoreOutOf15 (integer), correctedGerman, naturalReplyGerman, grammarFixes (array of original → correction notes), and tip (one English sentence describing the rubric and next step). For Schreiben check every task point and letter form.",
              },
              { role: "user", content: JSON.stringify(exam) },
            ],
            max_tokens: 700,
          }),
          12000,
        )) as { response?: string };
        const parsed: unknown = JSON.parse(
          (result.response ?? "").replace(/^```(?:json)?\s*|\s*```$/g, ""),
        );
        if (validFeedback(parsed))
          return Response.json({ ...parsed, fallback: false }, { headers });
      } catch {
        /* Try next model or fall back to deterministic local rubric below. */
      }
    }
  }
  return Response.json(
    { ...practiceFeedback(exam), fallback: true },
    { headers },
  );
}
