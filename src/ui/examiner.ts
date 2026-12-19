import { button, element, field, select } from "./instrument-panel";
import type { SpeechRecInstance } from "./german";
import { speakWithAshSettings } from "../audio/ash-voice";
const cards = {
  sprechen: {
    A1: "Stellen Sie sich vor. Wie heißen Sie und wo wohnen Sie?",
    A2: "Sie planen einen Ausflug mit Freunden. Wann und wohin möchten Sie fahren?",
  },
  schreiben: {
    A1: "Schreiben Sie eine Einladung. Nennen Sie Anlass, Ort und Uhrzeit.",
    A2: "Sie können einen Termin nicht wahrnehmen. Entschuldigen Sie sich, erklären Sie den Grund und schlagen Sie einen neuen Termin vor.",
  },
};
export function mountExaminer(
  host: HTMLElement,
  record: (score: number, mode: string) => void,
) {
  const mode = select(["sprechen", "schreiben"]),
    level = select(["A1", "A2"]);
  const card = element("textarea");
  card.maxLength = 1500;
  const answer = element("textarea");
  answer.maxLength = 1500;
  answer.rows = 4;
  const points = element("textarea");
  points.maxLength = 900;
  const pointsField = field("Task points (one per line)", points);
  const result = element("section");
  result.setAttribute("aria-live", "polite");
  const setCard = () => {
    const writing = mode.value === "schreiben";
    card.value =
      cards[writing ? "schreiben" : "sprechen"][
        level.value === "A2" ? "A2" : "A1"
      ];
    pointsField.hidden = !writing;
    points.value =
      level.value === "A2"
        ? "Entschuldigung\nGrund\nNeuer Termin"
        : "Anlass\nOrt\nUhrzeit";
    result.replaceChildren();
  };
  mode.onchange = level.onchange = setCard;
  setCard();
  function replay(text: () => string, rate: number) {
    return button(rate === 1 ? "1.0× Normal" : "0.8× Slow Learner", () =>
      speakWithAshSettings(text(), { lang: "de-DE", rate, force: true }),
    );
  }
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecInstance;
    webkitSpeechRecognition?: new () => SpeechRecInstance;
  };
  const SR = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  let rec: SpeechRecInstance | null = null;
  const mic = button("Speak response", () => {
    if (!SR) return;
    if (rec) {
      rec.stop();
      return;
    }
    rec = new SR();
    rec.lang = "de-DE";
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      answer.value = (
        answer.value +
        " " +
        (e.results[0]?.[0]?.transcript ?? "")
      )
        .trim()
        .slice(0, 1500);
    };
    rec.onerror = () => {
      result.textContent = "Microphone unavailable. Type your response below.";
      answer.focus();
    };
    rec.onend = () => {
      rec = null;
      mic.textContent = "Speak response";
    };
    try {
      rec.start();
      mic.textContent = "Stop listening";
    } catch {
      rec = null;
      answer.focus();
    }
  });
  mic.hidden = !SR;
  host.closest("dialog")?.addEventListener("close", () => rec?.stop());
  const evaluate = button("Evaluate response", async () => {
    if (!answer.value.trim()) {
      answer.focus();
      return;
    }
    evaluate.disabled = true;
    result.textContent = "Evaluating…";
    const submittedMode = mode.value;
    try {
      const r = await fetch("/api/german/evaluate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          mode: submittedMode,
          level: level.value,
          prompt: card.value,
          answer: answer.value,
          taskPoints:
            submittedMode === "schreiben"
              ? points.value
                  .split("\n")
                  .map((p) => p.trim())
                  .filter(Boolean)
              : [],
        }),
      });
      const data = await r.json();
      if (!r.ok) throw Error(data.error);
      result.replaceChildren(
        element(
          "h3",
          data.scoreOutOf15 +
            " / 15 · " +
            (data.fallback ? "Local estimate" : "ASH examiner"),
        ),
        element("p", data.correctedGerman),
        ...data.grammarFixes.map((s: string) => element("p", s)),
        element("p", data.tip),
        element("p", data.naturalReplyGerman),
        replay(() => data.naturalReplyGerman, 1),
        replay(() => data.naturalReplyGerman, 0.8),
      );
      record(data.scoreOutOf15, submittedMode);
    } catch (e) {
      result.textContent =
        e instanceof Error ? e.message : "Examiner unavailable.";
    } finally {
      evaluate.disabled = false;
    }
  });
  host.append(
    field("Mode", mode),
    field("Level", level),
    field("Exam card", card),
    replay(() => card.value, 1),
    replay(() => card.value, 0.8),
    pointsField,
    field("Your response", answer),
    mic,
    evaluate,
    result,
  );
}
