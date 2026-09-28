import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { resolveWorkflowDefinition } from "../vscode/definition.js";

interface ExpectedDefinition {
  readonly reference: string;
  readonly path: string;
  readonly line: number;
  readonly startCharacter: number;
  readonly endCharacter: number;
}

const fixtureRoot = fileURLToPath(
  new URL("../../test/fixtures/vscode/input/repository/", import.meta.url),
);
const expectedFile = new URL(
  "../../test/fixtures/vscode/expected/definitions.json",
  import.meta.url,
);

async function fixtureRepository(t: test.TestContext): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "workflow-vscode-definition-"));
  await cp(fixtureRoot, root, { recursive: true });
  t.after(async () => rm(root, { recursive: true, force: true }));
  return root;
}

function referenceSource(reference: string): string {
  return `DERIVES_FROM [${reference}]\n`;
}

test("definition resolution follows spec.index paths and exact model declaration ranges", async (t) => {
  const root = await fixtureRepository(t);
  const expected = JSON.parse(
    await readFile(expectedFile, "utf8"),
  ) as ExpectedDefinition[];

  for (const item of expected) {
    const source = referenceSource(item.reference);
    const referenceStart = source.indexOf(item.reference);

    for (let offset = 0; offset < item.reference.length; offset += 1) {
      const result = await resolveWorkflowDefinition(root, source, {
        line: 0,
        character: referenceStart + offset,
      });
      assert.ok(
        result,
        `expected ${item.reference} at offset ${offset} to resolve`,
      );
      assert.equal(result.path, item.path);
      assert.equal(result.line, item.line);
      assert.equal(result.startCharacter, item.startCharacter);
      assert.equal(result.endCharacter, item.endCharacter);
      assert.equal(result.originLine, 1);
      assert.equal(result.originStartCharacter, referenceStart);
      assert.equal(
        result.originEndCharacter,
        referenceStart + item.reference.length,
      );
    }
  }
});

test("definition resolution rejects unknown, out-of-range, and unindexed references", async (t) => {
  const root = await fixtureRepository(t);

  assert.equal(
    await resolveWorkflowDefinition(root, referenceSource("@spec.Missing.R1"), {
      line: 0,
      character: 20,
    }),
    undefined,
  );
  assert.equal(
    await resolveWorkflowDefinition(
      root,
      referenceSource("@spec.AlphaSpec.R1"),
      {
        line: 5,
        character: 20,
      },
    ),
    undefined,
  );

  await writeFile(join(root, "spec.index"), "specs/a/Shared.spec\n", "utf8");
  assert.equal(
    await resolveWorkflowDefinition(
      root,
      referenceSource("@spec.AlphaSpec.R1"),
      {
        line: 0,
        character: 20,
      },
    ),
    undefined,
  );
});

test("definition reference ranges exclude the character before and after the token", async (t) => {
  const root = await fixtureRepository(t);
  const reference = "@spec.AlphaSpec.R1";
  const source = referenceSource(reference);
  const start = source.indexOf(reference);
  const end = start + reference.length;

  assert.equal(
    await resolveWorkflowDefinition(root, source, {
      line: 0,
      character: start - 1,
    }),
    undefined,
  );
  assert.equal(
    await resolveWorkflowDefinition(root, source, { line: 0, character: end }),
    undefined,
  );
});
