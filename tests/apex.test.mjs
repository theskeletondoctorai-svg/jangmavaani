import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { evaluateGerman, withDeadline } from "../worker/examiner.ts";
import { emptyStage, updateStage } from "../worker/stage-protocol.ts";
import { handleMessengerAndAuthRoutes } from "../worker/messenger-routes.ts";
import { hashSessionToken } from "../worker/auth.ts";

const exam = {
  mode: "sprechen",
  level: "A1",
  prompt: "Wie heißen Sie?",
  answer: "ich bin Anna",
};
function request(body) {
  return new Request("http://localhost/api/german/evaluate", {
    method: "POST",
    body: JSON.stringify(body),
  });
}
test("examiner validates bounded object input and returns deterministic labelled practice feedback", async () => {
  const fallback = await (await evaluateGerman(request(exam))).json();
  assert.equal(fallback.fallback, true);
  assert.equal(fallback.correctedGerman, "Ich bin Anna.");
  assert.deepEqual(
    await (
      await evaluateGerman(request(exam), {
        run: async () => ({ response: "invalid" }),
      })
    ).json(),
    fallback,
  );
  for (const bad of [
    null,
    [],
    {},
    { ...exam, answer: " " },
    { ...exam, taskPoints: [42] },
  ])
    assert.equal((await evaluateGerman(request(bad))).status, 400);
  assert.equal(
    (await evaluateGerman(request({ ...exam, answer: "ä".repeat(4400) })))
      .status,
    413,
  );
  await assert.rejects(withDeadline(new Promise(() => {}), 2), /timeout/);
});
test("Schreiben accepts task points and validated model output", async () => {
  const feedback = {
    scoreOutOf15: 11,
    correctedGerman: "Hallo Anna!",
    naturalReplyGerman: "Vielen Dank!",
    grammarFixes: [],
    tip: "Add the time.",
  };
  const r = await evaluateGerman(
    request({ ...exam, mode: "schreiben", taskPoints: ["Uhrzeit"] }),
    { run: async () => ({ response: JSON.stringify(feedback) }) },
  );
  assert.deepEqual(await r.json(), { ...feedback, fallback: false });
});
test("board validates coordinates, bounds retention, isolates undo by author, and uses the server sprint clock", () => {
  const state = emptyStage();
  const stroke = {
    type: "blueprint:stroke",
    pen: "cyan",
    id: "line",
    points: [0, 0, 1024, 1024],
  };
  for (const points of [
    [0, 0, 1, 1025],
    [0, 0, 1],
    Array(50).fill(1),
    ["1", 0, 0, 0],
  ])
    assert.equal(updateStage(state, { ...stroke, points }, "p1", 0), null);
  for (let i = 0; i < 210; i++) updateStage(state, stroke, "p1", 0);
  updateStage(state, stroke, "p2", 0);
  assert.equal(state.segments.length, 192);
  updateStage(state, { type: "blueprint:undo" }, "p1", 0);
  assert.deepEqual(
    state.segments.map((s) => s.owner),
    ["p2"],
  );
  updateStage(state, { type: "blueprint:clear" }, "p2", 0);
  assert.deepEqual(state.segments, []);
  assert.equal(
    updateStage(state, { type: "sprint:start", minutes: 26 }, "p1", 1000),
    null,
  );
  updateStage(
    state,
    { type: "sprint:start", minutes: 25, startedAt: 1 },
    "p1",
    1000,
  );
  assert.deepEqual(state.sprint, { minutes: 25, startedAt: 1000 });

  // Vector shapes, text, sticky notes, templates, and interleaved undo
  assert.equal(updateStage(state, { type: "blueprint:template", template: "mindmap" }, "p1", 1000)?.type, "blueprint:template");
  assert.equal(state.template, "mindmap");
  assert.equal(updateStage(state, { type: "blueprint:shape", id: "sh1", kind: "text", pen: "cyan", x1: 100, y1: 100, x2: 100, y2: 100, text: "   " }, "p1", 1000), null);
  const arrowEvt = updateStage(state, { type: "blueprint:shape", id: "sh2", kind: "arrow", pen: "mint", x1: 50, y1: 50, x2: 400, y2: 300 }, "p1", 1000);
  assert.ok(arrowEvt && state.shapes?.length === 1);
  assert.ok(updateStage(state, stroke, "p1", 1001));
  // Latest by p1 is stroke, so first undo pops segment, second undo pops shape
  assert.equal(updateStage(state, { type: "blueprint:undo" }, "p1", 1002)?.kind, undefined);
  assert.equal(state.segments.length, 0);
  assert.equal(updateStage(state, { type: "blueprint:undo" }, "p1", 1003)?.kind, "shape");
  assert.equal(state.shapes?.length, 0);
});
test("real migration schema authorizes immediate uploader preview and attached participant only", async () => {
  const sql = new DatabaseSync(":memory:");
  try {
    for (const file of [
      "0001_accounts_messenger",
      "0002_media_blobs",
      "0003_friends_interactive",
      "0004_groups_and_polish",
      "0005_push_subscriptions",
    ])
      sql.exec(
        readFileSync(
          new URL("../migrations/" + file + ".sql", import.meta.url),
          "utf8",
        ),
      );
    const names = ["alice-0001", "bobby-0002", "carol-0003"];
    for (const id of names) {
      sql
        .prepare(
          "INSERT INTO users (id,username,display_name,password_hash,password_salt,created_at) VALUES(?,?,?,'h','s',0)",
        )
        .run(id, id, id);
      sql
        .prepare("INSERT INTO sessions VALUES(?,?,?,0)")
        .run(await hashSessionToken(id), id, Date.now() + 60000);
    }
    const key = "dm/alice-0001/picture-001.png";
    sql
      .prepare("INSERT INTO media_blobs VALUES(?,?,'image/png',1,'YQ==',0)")
      .run(key, names[0]);
    const url = new URL(
      "http://localhost/api/media/" + encodeURIComponent(key),
    );
    const env = {
      DB: {
        prepare: (q) => ({
          bind: (...args) => ({ first: () => sql.prepare(q).get(...args) }),
        }),
      },
    };
    const get = (id) =>
      handleMessengerAndAuthRoutes(
        new Request(url, { headers: { cookie: "jv_session=" + id } }),
        env,
        url,
        "local",
        (r) => r,
      );
    assert.equal((await get(names[0])).status, 200);
    assert.equal((await get(names[1])).status, 403);
    sql
      .prepare("INSERT INTO conversations VALUES('dm',?,?,0)")
      .run(names[0], names[1]);
    sql
      .prepare(
        "INSERT INTO messages(id,conversation_id,sender_id,kind,media_key,created_at) VALUES('m','dm',?,'image',?,0)",
      )
      .run(names[0], key);
    assert.equal((await get(names[1])).status, 200);
    assert.equal((await get(names[2])).status, 403);
  } finally {
    sql.close();
  }
});
