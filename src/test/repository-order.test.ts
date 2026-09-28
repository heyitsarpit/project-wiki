import assert from "node:assert/strict";
import test from "node:test";

import { compareRepositoryText } from "../repository-order.js";

function compareUnicodeScalarSequences(left: string, right: string): number {
  const leftScalars = Array.from(left, (scalar) => scalar.codePointAt(0)!);
  const rightScalars = Array.from(right, (scalar) => scalar.codePointAt(0)!);
  const sharedLength = Math.min(leftScalars.length, rightScalars.length);
  for (let index = 0; index < sharedLength; index += 1) {
    const leftScalar = leftScalars[index]!;
    const rightScalar = rightScalars[index]!;
    if (leftScalar !== rightScalar) return leftScalar < rightScalar ? -1 : 1;
  }
  return leftScalars.length < rightScalars.length
    ? -1
    : leftScalars.length > rightScalars.length
      ? 1
      : 0;
}

test("repository text ordering preserves code-point properties for seeded ASCII and Unicode", () => {
  const seed = 0x5eedc0de;
  let state = seed;
  const random = () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state;
  };
  const alphabet = [
    "a",
    "Z",
    "I",
    "i",
    "ı",
    "İ",
    "ä",
    "Å",
    "é",
    "e\u0301",
    "🧭",
    "\uE000",
    "/",
    "-",
    "0",
    "9",
  ];
  const values = ["", "I", "i", "ı", "İ", "z", "ä", "🧭", "\uE000"];
  for (let index = 0; index < 160; index += 1) {
    const length = random() % 10;
    let value = "";
    for (let part = 0; part < length; part += 1) {
      value += alphabet[random() % alphabet.length]!;
    }
    values.push(value);
  }

  assert.equal(
    compareRepositoryText("🧭", "\uE000"),
    1,
    `seed 0x${seed.toString(16)}: supplementary scalar sorts after BMP private-use scalar`,
  );

  for (const left of values) {
    for (const right of values) {
      const expected = compareUnicodeScalarSequences(left, right);
      const forward = Math.sign(compareRepositoryText(left, right));
      const reverse = Math.sign(compareRepositoryText(right, left));
      assert.equal(
        forward,
        expected,
        `seed 0x${seed.toString(16)}: oracle ${JSON.stringify(left)} / ${JSON.stringify(right)}`,
      );
      assert.ok(
        forward === 0 ? reverse === 0 : forward === -reverse,
        `seed 0x${seed.toString(16)}: antisymmetry ${JSON.stringify(left)} / ${JSON.stringify(right)}`,
      );
    }
  }

  for (let index = 0; index < 4_000; index += 1) {
    const left = values[random() % values.length]!;
    const middle = values[random() % values.length]!;
    const right = values[random() % values.length]!;
    if (
      compareUnicodeScalarSequences(left, middle) <= 0 &&
      compareUnicodeScalarSequences(middle, right) <= 0
    ) {
      assert.ok(
        compareRepositoryText(left, right) <= 0 &&
          compareUnicodeScalarSequences(left, right) <= 0,
        `seed 0x${seed.toString(16)}: transitivity ${JSON.stringify(left)} <= ${JSON.stringify(middle)} <= ${JSON.stringify(right)}`,
      );
    }
  }

  const entries = values.map((value, index) => ({ value, index }));
  const sorted = [...entries].sort((left, right) =>
    compareRepositoryText(left.value, right.value),
  );
  const expectedSorted = [...entries].sort((left, right) =>
    compareUnicodeScalarSequences(left.value, right.value),
  );
  assert.deepEqual(
    sorted.map(({ value, index }) => ({ value, index })),
    expectedSorted.map(({ value, index }) => ({ value, index })),
    `seed 0x${seed.toString(16)}: sorted result differs from the scalar ordering oracle`,
  );
  for (let index = 1; index < sorted.length; index += 1) {
    const previous = sorted[index - 1]!;
    const current = sorted[index]!;
    assert.ok(
      compareRepositoryText(previous.value, current.value) <= 0,
      `seed 0x${seed.toString(16)}: sorted order ${JSON.stringify(previous.value)} / ${JSON.stringify(current.value)}`,
    );
    if (previous.value === current.value) {
      assert.ok(
        previous.index < current.index,
        `seed 0x${seed.toString(16)}: stable equal values ${JSON.stringify(current.value)}`,
      );
    }
  }
});
