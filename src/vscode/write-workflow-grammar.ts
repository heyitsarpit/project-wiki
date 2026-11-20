import { readFile, writeFile } from "node:fs/promises";

import {
  embeddedLanguages,
  workflowGrammar,
  workflowLogGrammar,
  workflowMarkdownLinksGrammar,
  workflowRecordTagsGrammar,
} from "./workflow-grammar.js";

const grammarUrl = new URL(
  "../../vscode/syntaxes/workflow.tmLanguage.json",
  import.meta.url,
);
const logGrammarUrl = new URL(
  "../../vscode/syntaxes/workflow-log.tmLanguage.json",
  import.meta.url,
);
const recordTagsGrammarUrl = new URL(
  "../../vscode/syntaxes/workflow-record-tags.tmLanguage.json",
  import.meta.url,
);
const markdownLinksGrammarUrl = new URL(
  "../../vscode/syntaxes/workflow-markdown-links.tmLanguage.json",
  import.meta.url,
);
const manifestUrl = new URL("../../vscode/package.json", import.meta.url);

await writeFile(grammarUrl, `${JSON.stringify(workflowGrammar(), null, 2)}\n`);
await writeFile(
  logGrammarUrl,
  `${JSON.stringify(workflowLogGrammar(), null, 2)}\n`,
);
await writeFile(
  recordTagsGrammarUrl,
  `${JSON.stringify(workflowRecordTagsGrammar(), null, 2)}\n`,
);
await writeFile(
  markdownLinksGrammarUrl,
  `${JSON.stringify(workflowMarkdownLinksGrammar(), null, 2)}\n`,
);

const manifest = JSON.parse(await readFile(manifestUrl, "utf8")) as {
  contributes: { grammars: { embeddedLanguages?: Record<string, string> }[] };
};
for (const grammar of manifest.contributes.grammars)
  grammar.embeddedLanguages = embeddedLanguages();
await writeFile(manifestUrl, `${JSON.stringify(manifest, null, 2)}\n`);
