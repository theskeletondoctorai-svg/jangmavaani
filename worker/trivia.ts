import { pickFromShuffleBag } from '../src/games/shuffleBag.ts';
import {
  TRIVIA_BANK,
  TRIVIA_CATEGORIES,
  type TriviaDifficulty,
  type TriviaItem,
} from '../src/games/triviaBank.ts';

const OPENTDB_TIMEOUT_MS = 5000;
const OPENTDB_THROTTLE_MS = 5500;
const OPENTDB_CACHE_SEC = 300;
export const OPENTDB_CREDIT = 'External packs powered by Open Trivia DB (CC BY-SA 4.0)';

let lastOpenTdbFetchAt = 0;

function safeUrl3986Decode(raw: string): string {
  try {
    return decodeURIComponent(raw).replace(/\s+/g, ' ').trim();
  } catch {
    return raw.trim();
  }
}

function shuffleChoices(
  correctAnswer: string,
  wrongAnswers: string[],
  rand = Math.random
): { choices: [string, string, string, string]; correct: 0 | 1 | 2 | 3 } | null {
  const pool = [correctAnswer, ...wrongAnswers.slice(0, 3)].map((x) => x.trim()).filter(Boolean);
  if (pool.length !== 4) return null;
  if (new Set(pool.map((x) => x.toLowerCase())).size !== 4) return null;
  const arr = pool.map((text, idx) => ({ text, isCorrect: idx === 0 }));
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  const correctIdx = arr.findIndex((a) => a.isCorrect) as 0 | 1 | 2 | 3;
  return {
    choices: [arr[0].text, arr[1].text, arr[2].text, arr[3].text],
    correct: correctIdx,
  };
}

export function parseOpenTdbPayload(raw: unknown, rand = Math.random): TriviaItem[] {
  if (!raw || typeof raw !== 'object') return [];
  const obj = raw as { response_code?: number; results?: unknown[] };
  if (obj.response_code !== 0 || !Array.isArray(obj.results)) return [];

  const out: TriviaItem[] = [];
  for (let i = 0; i < obj.results.length; i++) {
    const item = obj.results[i] as Record<string, unknown>;
    if (!item || typeof item.question !== 'string' || typeof item.correct_answer !== 'string') continue;
    if (!Array.isArray(item.incorrect_answers) || item.incorrect_answers.length < 3) continue;

    const question = safeUrl3986Decode(item.question).slice(0, 220);
    const correctAnswer = safeUrl3986Decode(item.correct_answer).slice(0, 80);
    const wrong = item.incorrect_answers
      .slice(0, 3)
      .map((w) => (typeof w === 'string' ? safeUrl3986Decode(w).slice(0, 80) : ''));
    const shuffled = shuffleChoices(correctAnswer, wrong, rand);
    if (!question || !shuffled) continue;

    const diffRaw = typeof item.difficulty === 'string' ? item.difficulty : 'medium';
    const difficulty: TriviaDifficulty =
      diffRaw === 'easy' || diffRaw === 'hard' ? diffRaw : 'medium';

    out.push({
      id: `otdb-${i}-${question.slice(0, 12).replace(/[^a-zA-Z0-9]/g, '').toLowerCase()}`,
      category: 'OpenTDB',
      difficulty,
      question,
      choices: shuffled.choices,
      correct: shuffled.correct,
    });
  }
  return out;
}

export function validateAiTriviaJson(rawText: string): TriviaItem[] {
  const cleaned = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```json\s*/gi, '')
    .replace(/```\s*/g, '')
    .trim();

  const startIdx = cleaned.indexOf('[');
  const endIdx = cleaned.lastIndexOf(']');
  if (startIdx === -1 || endIdx <= startIdx) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned.slice(startIdx, endIdx + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const out: TriviaItem[] = [];
  for (let i = 0; i < parsed.length && out.length < 10; i++) {
    const row = parsed[i] as Record<string, unknown>;
    if (!row || typeof row !== 'object') continue;
    const question = typeof row.question === 'string' ? row.question.trim().slice(0, 220) : '';
    const choicesRaw = Array.isArray(row.choices) ? row.choices : null;
    const correctRaw = Number(row.correct);
    if (!question || !choicesRaw || choicesRaw.length !== 4) continue;
    if (!Number.isInteger(correctRaw) || correctRaw < 0 || correctRaw > 3) continue;
    const choices = choicesRaw.map((c) => (typeof c === 'string' ? c.trim().slice(0, 80) : ''));
    if (choices.some((c) => !c)) continue;
    if (new Set(choices.map((c) => c.toLowerCase())).size !== 4) continue;

    out.push({
      id: `ai-${Date.now().toString(36)}-${i}`,
      category: 'AI Custom',
      difficulty: 'medium',
      question,
      choices: [choices[0], choices[1], choices[2], choices[3]],
      correct: correctRaw as 0 | 1 | 2 | 3,
    });
  }
  return out;
}

function getDefaultCache(): Cache | null {
  try {
    const g = globalThis as unknown as { caches?: { default?: Cache } };
    return g.caches?.default ?? null;
  } catch {
    return null;
  }
}

export async function handleTriviaFetch(
  _request: Request,
  url: URL,
  ctx?: ExecutionContext,
  fetchImpl: typeof fetch = fetch
): Promise<Response> {
  const amountRaw = Number(url.searchParams.get('amount') ?? '10');
  const amount = Math.max(5, Math.min(20, Number.isFinite(amountRaw) ? Math.floor(amountRaw) : 10));
  const difficulty = url.searchParams.get('difficulty') ?? '';
  const category = url.searchParams.get('category') ?? '';
  const token = (url.searchParams.get('token') ?? '').trim();

  const localFallback = (reason?: string): Response => {
    const filtered = TRIVIA_BANK.filter((q) => {
      if (difficulty === 'easy' || difficulty === 'medium' || difficulty === 'hard') {
        return q.difficulty === difficulty;
      }
      return true;
    });
    const pool = filtered.length >= amount ? filtered : TRIVIA_BANK;
    const { picked } = pickFromShuffleBag(pool, [], amount);
    return Response.json(
      {
        source: 'local',
        fallbackReason: reason,
        credit: OPENTDB_CREDIT,
        questions: picked,
      },
      { headers: { 'Cache-Control': 'public, max-age=60' } }
    );
  };

  const cache = getDefaultCache();
  const cacheKey = new Request(url.toString(), { method: 'GET' });
  if (cache && !token) {
    const hit = await cache.match(cacheKey).catch(() => undefined);
    if (hit) return hit;
  }

  // Respect OpenTDB 1-req / 5s rate limit politely
  const now = Date.now();
  if (now - lastOpenTdbFetchAt < OPENTDB_THROTTLE_MS) {
    return localFallback('throttled');
  }
  lastOpenTdbFetchAt = now;

  const params = new URLSearchParams({
    amount: String(amount),
    type: 'multiple',
    encode: 'url3986',
  });
  if (/^\d{1,3}$/.test(category)) params.set('category', category);
  if (difficulty === 'easy' || difficulty === 'medium' || difficulty === 'hard') {
    params.set('difficulty', difficulty);
  }
  if (/^[a-f0-9]{16,128}$/i.test(token)) params.set('token', token);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OPENTDB_TIMEOUT_MS);
  try {
    const upstream = await fetchImpl(`https://opentdb.com/api.php?${params.toString()}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!upstream.ok) return localFallback(`http_${upstream.status}`);
    const data = await upstream.json();
    const parsed = parseOpenTdbPayload(data);
    if (parsed.length === 0) return localFallback('empty_or_nonzero_code');

    let finalQuestions = parsed;
    let source: 'opentdb' | 'mixed' = 'opentdb';
    if (parsed.length < amount) {
      const needed = amount - parsed.length;
      const { picked } = pickFromShuffleBag(TRIVIA_BANK, [], needed);
      finalQuestions = [...parsed, ...picked];
      source = 'mixed';
    }

    const res = Response.json(
      {
        source,
        credit: OPENTDB_CREDIT,
        questions: finalQuestions.slice(0, amount),
      },
      { headers: { 'Cache-Control': `public, max-age=${OPENTDB_CACHE_SEC}` } }
    );
    if (cache && !token) {
      const putP = cache.put(cacheKey, res.clone()).catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(putP);
    }
    return res;
  } catch {
    return localFallback('timeout_or_network');
  } finally {
    clearTimeout(timer);
  }
}

export async function handleTriviaGenerate(
  topic: string,
  difficulty: TriviaDifficulty,
  count: number,
  ai?: Ai
): Promise<Response> {
  const safeTopic = topic.replace(/[\r\n]+/g, ' ').trim().slice(0, 48);
  const safeCount = Math.max(5, Math.min(10, count));

  const fallback = (reason: string): Response => {
    const topicLower = safeTopic.toLowerCase();
    const matched = TRIVIA_BANK.filter(
      (q) =>
        q.category.toLowerCase().includes(topicLower) ||
        q.question.toLowerCase().includes(topicLower)
    );
    const pool = matched.length >= safeCount ? matched : TRIVIA_BANK;
    const { picked } = pickFromShuffleBag(pool, [], safeCount);
    return Response.json(
      {
        source: 'fallback',
        topic: safeTopic,
        fallbackReason: reason,
        availableCategories: TRIVIA_CATEGORIES,
        questions: picked,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  };

  if (!ai) {
    return fallback('ai_unavailable');
  }

  const systemPrompt =
    'You are a trivia quiz generator. Output ONLY a valid JSON array with no markdown, no intro, and no explanations. ' +
    'Each element must be: {"question":"...","choices":["A","B","C","D"],"correct":0} where correct is integer 0..3 and all 4 choices are short and distinct.';
  const userPrompt = `Create ${safeCount} accurate, fun ${difficulty} multiple-choice trivia questions about: ${safeTopic}.`;

  try {
    const models = [
      '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      '@cf/meta/llama-3.1-8b-instruct-fast',
    ] as const;
    let validated: TriviaItem[] = [];
    for (const model of models) {
      try {
        const res = (await Promise.race([
          ai.run(model as keyof AiModels, {
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
            max_tokens: 1400,
            temperature: 0.5,
          }),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 14_000)),
        ])) as { response?: unknown };
        const rawText =
          typeof res?.response === 'string'
            ? res.response
            : Array.isArray(res?.response)
              ? JSON.stringify(res.response)
              : '';
        validated = validateAiTriviaJson(rawText);
        if (validated.length >= 3) break;
      } catch {
        // Try next candidate model
      }
    }
    if (validated.length < 3) {
      return fallback('invalid_ai_json');
    }
    return Response.json(
      {
        source: 'ai',
        topic: safeTopic,
        questions: validated.slice(0, safeCount),
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch {
    return fallback('ai_error');
  }
}
