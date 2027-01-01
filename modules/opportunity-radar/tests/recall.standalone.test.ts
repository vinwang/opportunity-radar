import test from "node:test";
import assert from "node:assert/strict";
import { checkAgain, keywordClue } from "../signals.ts";
import { classify } from "../backend/judge.ts";
import type { Evidence } from "../types.ts";

test("关键词补查只提示未核的疑似遗漏，不把价格、广告、已解决或已撤销项升格", () => {
  const e = {
    type: "comment",
    text: "An export error",
    title: "",
    kind: "related",
    level: 0,
    confirmed: false,
    withdrawn: false,
    resolved: false,
  } as Evidence;
  assert.equal(checkAgain(e), true);
  assert.equal(e.level, 0);
  for (const update of [
    { withdrawn: true },
    { confirmed: true },
    { resolved: true },
    { text: "", title: "bug report" },
    { kind: "supply" as const },
  ])
    assert.equal(checkAgain({ ...e, ...update }), false);
  assert.equal(keywordClue("用户求替代", ""), true);
  assert.equal(
    checkAgain({ ...e, text: "I maintain hand-written regression cases. Updating them takes too much time." }),
    true,
  );
  assert.notEqual(classify("Feature request", "I wanted to ask about the theme").kind, "pain");
});
