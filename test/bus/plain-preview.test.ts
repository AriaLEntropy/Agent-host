import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { plainPreview } from "../../src/bus/plain-preview.js";

describe("plainPreview", { concurrency: false }, () => {
  test("flattens common markdown into one line", () => {
    assert.equal(plainPreview("# Title\n\nA **bold** and `code`."), "Title A bold and code.");
    assert.equal(plainPreview("```js\nconsole.log(1)\n```\n\nthen text"), "[代码] then text");
    assert.equal(plainPreview("![](shot.png) [docs](https://example.com)"), "[图片] docs");
    assert.equal(plainPreview("| a | b |\n|---|---|\n| 1 | 2 |"), "[表格]");
  });

  test("truncates by code points", () => {
    assert.equal(plainPreview(""), "");
    assert.equal(plainPreview("0123456789", 4), "0123…");
    assert.equal(plainPreview("短句", 10), "短句");
  });
});
