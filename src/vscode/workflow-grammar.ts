import { tagVerbs } from "../record-tags.js";

type Rule = { readonly [key: string]: unknown };

/** Field names that start a record field; a deeper line starting with one ends the open field. */
const fieldNames = [
  "BLOCKED_BY",
  "DERIVES_FROM",
  "PARENT",
  "SATISFIES",
  "acceptance",
  "argument",
  "assignee",
  "assume",
  "basis",
  "blocked-by",
  "blocked_by",
  "cadence",
  "cleanup-when-unreferenced",
  "cleanup_when_unreferenced",
  "comment",
  "completes",
  "concurrency",
  "defer-until",
  "defer_until",
  "deleted-at",
  "deleted_at",
  "deletion-reason",
  "deletion_reason",
  "derived",
  "derived_from",
  "derives_from",
  "description",
  "enforced-by",
  "enforced_by",
  "ensures",
  "facts",
  "fails",
  "found-in",
  "found_in",
  "goal",
  "hides",
  "input",
  "instructions",
  "interruption",
  "kind",
  "labels",
  "lifetime",
  "location",
  "masking",
  "must",
  "needs",
  "note",
  "open-by",
  "open_by",
  "ordering",
  "outcome",
  "parent",
  "policy",
  "priority",
  "protocol",
  "proven-by",
  "proven_by",
  "provides",
  "publishes",
  "realized-by",
  "realized_by",
  "reason",
  "requires",
  "returns",
  "reuse",
  "role",
  "run",
  "satisfies",
  "settlement",
  "skill",
  "source",
  "state",
  "status",
  "stops",
  "superseded_by",
  "supersedes",
  "title",
  "work-type",
  "work_type",
] as const;

/** Fields whose value is a prose block: Epic and Task text, the Epic loop, Plan goals. */
const textFieldNames = [
  "goal",
  "description",
  "acceptance",
  "deletion-reason",
  "deletion_reason",
  "run",
  "instructions",
  "cadence",
  "stops",
] as const;

const sectionNames = [
  "requirements",
  "open",
  "model",
  "owner",
  "operations",
  "algorithm",
  "composition",
  "rules",
  "realization",
  "coverage",
  "attacks",
  "tests",
  "outcomes",
  "decisions",
  "constraints",
  "questions",
  "verification",
  "tasks",
  "transitions",
  "invariants",
  "flow",
] as const;

/**
 * Fence languages embedded in prose, keyed by VS Code language id.
 *
 * When to use: the grammar's fenced code rules and the manifest's
 * `embeddedLanguages` both read this table, so a language is added once.
 */
export const fenceLanguages: readonly {
  readonly language: string;
  readonly scope: string;
  readonly names: readonly string[];
}[] = [
  {
    language: "javascript",
    scope: "source.js",
    names: ["js", "jsx", "javascript", "es6", "mjs", "cjs"],
  },
  {
    language: "typescript",
    scope: "source.ts",
    names: ["ts", "typescript", "mts", "cts"],
  },
  { language: "typescriptreact", scope: "source.tsx", names: ["tsx"] },
  {
    language: "python",
    scope: "source.python",
    names: ["py", "python", "py3"],
  },
  {
    language: "shellscript",
    scope: "source.shell",
    names: ["sh", "bash", "zsh", "shell", "shellscript"],
  },
  { language: "json", scope: "source.json", names: ["json", "json5"] },
  { language: "jsonc", scope: "source.json.comments", names: ["jsonc"] },
  { language: "yaml", scope: "source.yaml", names: ["yaml", "yml"] },
  {
    language: "html",
    scope: "text.html.basic",
    names: ["html", "htm", "xhtml"],
  },
  { language: "css", scope: "source.css", names: ["css"] },
  { language: "scss", scope: "source.css.scss", names: ["scss"] },
  { language: "sql", scope: "source.sql", names: ["sql"] },
  {
    language: "markdown",
    scope: "text.html.markdown",
    names: ["md", "markdown"],
  },
  { language: "diff", scope: "source.diff", names: ["diff", "patch"] },
  { language: "rust", scope: "source.rust", names: ["rs", "rust"] },
  { language: "go", scope: "source.go", names: ["go", "golang"] },
  { language: "java", scope: "source.java", names: ["java"] },
  { language: "c", scope: "source.c", names: ["c", "h"] },
  {
    language: "cpp",
    scope: "source.cpp",
    names: ["cpp", "c++", "cc", "cxx", "hpp"],
  },
  { language: "csharp", scope: "source.cs", names: ["cs", "csharp", "c#"] },
  { language: "ruby", scope: "source.ruby", names: ["rb", "ruby"] },
  { language: "swift", scope: "source.swift", names: ["swift"] },
  { language: "lua", scope: "source.lua", names: ["lua"] },
  { language: "xml", scope: "text.xml", names: ["xml", "svg"] },
  { language: "ini", scope: "source.ini", names: ["ini"] },
  {
    language: "dockerfile",
    scope: "source.dockerfile",
    names: ["dockerfile", "docker"],
  },
  {
    language: "makefile",
    scope: "source.makefile",
    names: ["make", "makefile"],
  },
  {
    language: "powershell",
    scope: "source.powershell",
    names: ["ps1", "powershell", "pwsh"],
  },
];

/** The manifest's `embeddedLanguages` map for every grammar that embeds fences. */
export function embeddedLanguages(): Record<string, string> {
  return Object.fromEntries(
    fenceLanguages.map(({ language }) => [
      `meta.embedded.block.${language}`,
      language,
    ]),
  );
}

const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\#]/g, "\\$&");

const continuation = (names: readonly string[]) =>
  String.raw`^(?!\1[ \t]+(?:${names.join("|")})(?=$|[ \t]))(?:\1[ \t]+|[ \t]*$)`;

const fieldContinuation = continuation(fieldNames);
const include = (name: string): Rule => ({ include: `#${name}` });
const inline = [include("prose-inline")];
const inlineWithArrays = [
  include("prose-inline"),
  include("array-punctuation"),
];

const fenceClose = String.raw`(^|\G)[ \t]*(\2)(?:(?<=${"`"})${"`"}*|(?<=~)~*)[ \t]*$`;

function fenceRule(language: (typeof fenceLanguages)[number]): Rule {
  return {
    name: "markup.fenced_code.block.markdown",
    begin: String.raw`(^|\G)[ \t]*(${"`"}{3,}|~{3,})[ \t]*((?i:${language.names
      .map(escapeRegExp)
      .join("|")}))(?=$|[ \t{:,?])([^\n]*)$`,
    beginCaptures: {
      2: { name: "punctuation.definition.markdown" },
      3: { name: "fenced_code.block.language.markdown" },
      4: { name: "fenced_code.block.language.attributes.markdown" },
    },
    end: fenceClose,
    endCaptures: { 2: { name: "punctuation.definition.markdown" } },
    patterns: [
      {
        begin: String.raw`(^|\G)(?![ \t]*[${"`"}~]{3,}[ \t]*$)`,
        while: String.raw`(^|\G)(?![ \t]*[${"`"}~]{3,}[ \t]*$)`,
        contentName: `meta.embedded.block.${language.language}`,
        patterns: [{ include: language.scope }],
      },
    ],
  };
}

const emphasis = (
  name: string,
  punctuation: string,
  begin: string,
  end: string,
): Rule => ({
  name,
  begin,
  beginCaptures: { 1: { name: punctuation } },
  end: `${end}|(?=$)`,
  endCaptures: { 1: { name: punctuation } },
  patterns: inline,
});

/**
 * The `source.workflow-artifact` TextMate grammar shared by `.plan`, `.task` and `.spec`.
 *
 * Details: record structure (declarations, fields, ids, statuses, priorities,
 * timestamps, skill pins) has workflow scopes. Every prose value is Markdown
 * scoped as VS Code's Markdown grammar scopes it, with the field's indent as the
 * base: headings, emphasis, inline and fenced code, links, lists, quotes and
 * tables, and no indented code blocks. Workflow links (`@` records, `code:` and
 * `skill:`) use the CLI's token patterns and boundaries, come first among the
 * inline rules, and are never read inside code.
 */
export function workflowGrammar(): Rule {
  const proseRepository: Record<string, Rule> = {
    prose: {
      patterns: [
        ...fenceLanguages.map(({ language }) =>
          include(`fenced-code-${language}`),
        ),
        include("fenced-code-unknown"),
        include("md-heading"),
        include("md-quote"),
        include("md-table"),
        include("md-separator"),
        include("md-list-unnumbered"),
        include("md-list-numbered"),
        include("hard-break"),
        include("prose-inline"),
      ],
    },
    "prose-inline": {
      patterns: [
        include("reference"),
        include("code-link"),
        include("skill-link"),
        include("md-escape"),
        include("md-inline-code"),
        include("md-bold"),
        include("md-italic"),
        include("md-strikethrough"),
        include("md-link"),
        include("md-autolink"),
        include("md-url"),
      ],
    },
    // Inside prose a newline is a space; a trailing backslash is the one visible line break.
    "hard-break": {
      name: "constant.character.escape.line-break.workflow",
      match: String.raw`(?<!\\)\\$`,
    },
    "workflow-link": {
      patterns: [
        include("reference"),
        include("code-link"),
        include("skill-link"),
      ],
    },
    reference: {
      name: "variable.other.reference.workflow",
      match: String.raw`(?<![\w@\\])@(?:(?:spec|plan|task)\.[A-Za-z][A-Za-z0-9_-]*\.\{[^{}]*\}|(?:spec|plan|task|epic)\.[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9][A-Za-z0-9_-]*)*|(?:(?:FB|RK|ST|R|Q|I|A|O|D|C|V)[0-9]+|T[0-9]+(?:[A-Za-z][0-9]*)*)(?![A-Za-z0-9_-]|\.[A-Za-z0-9]))`,
    },
    "code-link": {
      name: "meta.link.code.workflow",
      match: String.raw`(?<![\w/-])(code:)([A-Za-z0-9_./-]*[A-Za-z0-9_/-])(?:(:)([0-9]+)\b)?(?:(#)([A-Za-z0-9_.$-]*[A-Za-z0-9_$-]))?(\?)?`,
      captures: {
        7: { name: "punctuation.definition.planned.workflow" },
        1: { name: "keyword.other.link.code.workflow" },
        2: { name: "string.other.link.path.workflow" },
        3: { name: "punctuation.separator.line.workflow" },
        4: { name: "constant.numeric.line.workflow" },
        5: { name: "punctuation.definition.anchor.workflow" },
        6: { name: "entity.name.function.symbol.workflow" },
      },
    },
    "skill-link": {
      name: "meta.link.skill.workflow",
      match: String.raw`(?<![\w-])(skill:)([a-z0-9][a-z0-9-]*[a-z0-9])(?:(#)([A-Za-z0-9_](?:[A-Za-z0-9_-]*[A-Za-z0-9_])?))?`,
      captures: {
        1: { name: "keyword.other.link.skill.workflow" },
        2: { name: "entity.name.type.skill.workflow" },
        3: { name: "punctuation.definition.anchor.workflow" },
        4: { name: "entity.name.section.heading.workflow" },
      },
    },
    "md-heading": {
      name: "markup.heading.markdown",
      match: String.raw`(^|\G)[ \t]*(#{1,6})[ \t]+(.*?)(?:[ \t]+(#+))?[ \t]*$`,
      captures: {
        2: { name: "punctuation.definition.heading.markdown" },
        3: { name: "entity.name.section.markdown", patterns: inline },
        4: { name: "punctuation.definition.heading.markdown" },
      },
    },
    "md-quote": {
      name: "markup.quote.markdown",
      begin: String.raw`(^|\G)[ \t]*(>)[ \t]?`,
      beginCaptures: {
        2: { name: "punctuation.definition.quote.begin.markdown" },
      },
      end: "$",
      patterns: inline,
    },
    "md-table": {
      name: "markup.table.markdown",
      begin: String.raw`(^|\G)[ \t]*(\|.*\|)[ \t]*$`,
      beginCaptures: {
        2: {
          patterns: [
            include("md-table-pipe"),
            {
              match: String.raw`(?<=\|)((?:\\\||[^|])+)(?=\|)`,
              captures: {
                1: { name: "markup.heading.table.markdown", patterns: inline },
              },
            },
          ],
        },
      },
      while: String.raw`(^|\G)[ \t]*(?=\|)`,
      patterns: [
        include("md-table-pipe"),
        {
          match: String.raw`(?<=\|)([ \t]*:?-+:?[ \t]*)(?=\|)`,
          captures: { 1: { name: "punctuation.separator.table.markdown" } },
        },
        {
          match: String.raw`(?<=\|)((?:\\\||[^|])+)(?=\|)`,
          captures: { 1: { patterns: inline } },
        },
      ],
    },
    "md-table-pipe": {
      name: "punctuation.definition.table.markdown",
      match: String.raw`\|`,
    },
    "md-separator": {
      name: "meta.separator.markdown",
      match: String.raw`(^|\G)[ \t]*([-*_])(?:[ \t]*\2){2,}[ \t]*$`,
    },
    "md-list-unnumbered": {
      name: "markup.list.unnumbered.markdown",
      begin: String.raw`(^|\G)[ \t]*([-*+])[ \t]+(?=\S)`,
      beginCaptures: {
        2: { name: "punctuation.definition.list.begin.markdown" },
      },
      end: "$",
      patterns: inline,
    },
    "md-list-numbered": {
      name: "markup.list.numbered.markdown",
      begin: String.raw`(^|\G)[ \t]*([0-9]{1,9}[.)])[ \t]+(?=\S)`,
      beginCaptures: {
        2: { name: "punctuation.definition.list.begin.markdown" },
      },
      end: "$",
      patterns: inline,
    },
    "md-escape": {
      name: "constant.character.escape.markdown",
      match: String.raw`\\[!-/:-@\[-${"`"}{-~]`,
    },
    "md-inline-code": {
      name: "markup.inline.raw.string.markdown",
      match: String.raw`(?<![\\${"`"}])(${"`"}+)((?:[^${"`"}]|(?!(?<!${"`"})\1(?!${"`"}))${"`"})*+)(\1)`,
      captures: {
        1: { name: "punctuation.definition.raw.markdown" },
        3: { name: "punctuation.definition.raw.markdown" },
      },
    },
    "md-bold": {
      patterns: [
        emphasis(
          "markup.bold.markdown",
          "punctuation.definition.bold.markdown",
          String.raw`(?<![\\*])(\*\*)(?=[^\s*])(?=.*?[^\s\\]\*\*)`,
          String.raw`(?<=[^\s\\])(\*\*)`,
        ),
        emphasis(
          "markup.bold.markdown",
          "punctuation.definition.bold.markdown",
          String.raw`(?<![\w\\])(__)(?=[^\s_])(?=.*?[^\s\\]__(?!\w))`,
          String.raw`(?<=[^\s\\])(__)(?!\w)`,
        ),
      ],
    },
    "md-italic": {
      patterns: [
        emphasis(
          "markup.italic.markdown",
          "punctuation.definition.italic.markdown",
          String.raw`(?<![\\*])(\*)(?=[^\s*])(?=.*?[^\s\\*]\*(?!\*))`,
          String.raw`(?<=[^\s\\*])(\*)(?!\*)`,
        ),
        emphasis(
          "markup.italic.markdown",
          "punctuation.definition.italic.markdown",
          String.raw`(?<![\w\\])(_)(?=[^\s_])(?=.*?[^\s\\_]_(?!\w))`,
          String.raw`(?<=[^\s\\_])(_)(?!\w)`,
        ),
      ],
    },
    "md-strikethrough": emphasis(
      "markup.strikethrough.markdown",
      "punctuation.definition.strikethrough.markdown",
      String.raw`(?<![\\~])(~~)(?=[^\s~])(?=.*?[^\s\\]~~)`,
      String.raw`(?<=[^\s\\])(~~)`,
    ),
    "md-link": {
      name: "meta.link.inline.markdown",
      match: String.raw`(!?\[)((?:[^\[\]\\]|\\.)*)(\])(\()[ \t]*(<?)([^\s()<>]*(?:\([^\s()<>]*\)[^\s()<>]*)*)(>?)(?:[ \t]+("[^"]*"|'[^']*'))?[ \t]*(\))`,
      captures: {
        1: { name: "punctuation.definition.link.title.begin.markdown" },
        2: { name: "string.other.link.title.markdown", patterns: inline },
        3: { name: "punctuation.definition.link.title.end.markdown" },
        4: { name: "punctuation.definition.metadata.markdown" },
        5: { name: "punctuation.definition.link.markdown" },
        6: {
          name: "markup.underline.link.markdown",
          patterns: [include("workflow-link")],
        },
        7: { name: "punctuation.definition.link.markdown" },
        8: { name: "string.other.link.description.title.markdown" },
        9: { name: "punctuation.definition.metadata.markdown" },
      },
    },
    "md-autolink": {
      name: "meta.link.inet.markdown",
      match: String.raw`(<)((?:https?|ftp|mailto):[^\s>]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)(>)`,
      captures: {
        1: { name: "punctuation.definition.link.markdown" },
        2: { name: "markup.underline.link.markdown" },
        3: { name: "punctuation.definition.link.markdown" },
      },
    },
    "md-url": {
      name: "markup.underline.link.markdown",
      match: String.raw`(?<![\w/@])(?:https?|ftp)://[^\s<>()\[\]"'${"`"}]*[^\s<>()\[\]"'${"`"}.,;:!?*_~]`,
    },
    "fenced-code-unknown": {
      name: "markup.fenced_code.block.markdown",
      begin: String.raw`(^|\G)[ \t]*(${"`"}{3,}|~{3,})([^\n]*)$`,
      beginCaptures: {
        2: { name: "punctuation.definition.markdown" },
        3: { name: "fenced_code.block.language.markdown" },
      },
      end: fenceClose,
      endCaptures: { 2: { name: "punctuation.definition.markdown" } },
    },
    ...Object.fromEntries(
      fenceLanguages.map((language) => [
        `fenced-code-${language.language}`,
        fenceRule(language),
      ]),
    ),
  };

  const planObject = (width: number): Rule => ({
    name: "meta.plan-object.workflow",
    begin: String.raw`^( {${width}})([ODCQV][0-9]+) {2}(?=\S)`,
    beginCaptures: { 2: { name: "entity.name.identifier.workflow" } },
    while: String.raw`^(?=\1[ \t]+|[ \t]*$)`,
    patterns: [
      include("plan-object-title-value"),
      include(`plan-object-title-continuation-width-${width}`),
      include("plan-object-description"),
      ...inline,
    ],
  });
  const titleContinuation = (indent: number): Rule => ({
    name: "meta.plan-object.title.continuation.workflow",
    contentName: "entity.name.function.title.workflow",
    begin: String.raw`^ {${indent},}(?=\S)`,
    end: "$",
    patterns: inlineWithArrays,
  });

  return {
    $schema:
      "https://raw.githubusercontent.com/martinring/tmlanguage/master/tmlanguage.json",
    name: "Workflow Artifact",
    scopeName: "source.workflow-artifact",
    fileTypes: ["plan", "task", "spec"],
    patterns: [
      include("declaration"),
      include("comment-block"),
      include("skill-pin"),
      include("multiline-block"),
      include("status-field"),
      include("priority-field"),
      include("title-value"),
      include("plan-object-section"),
      include("section"),
      include("coverage-entry"),
      include("field"),
      include("stable-id"),
      include("prose"),
      include("array-punctuation"),
    ],
    repository: {
      declaration: {
        match: String.raw`^(plan|epic|phase|spec)([ \t]+)([A-Za-z][A-Za-z0-9_-]*)[ \t]*$`,
        captures: {
          1: { name: "keyword.control.declaration.workflow" },
          3: { name: "entity.name.identifier.workflow" },
        },
      },
      "comment-block": {
        name: "meta.comment.entry.workflow",
        begin: String.raw`^([ \t]*)(comment|note)([ \t]+)([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.+-]+(?:Z|[+-][0-9]{2}:[0-9]{2}))[ \t]*$`,
        beginCaptures: {
          2: { name: "keyword.other.comment.workflow" },
          4: { name: "constant.other.timestamp.workflow" },
        },
        while: fieldContinuation,
        patterns: [include("prose")],
      },
      "skill-pin": {
        name: "meta.attribute.workflow",
        match: String.raw`^([ \t]*)(skill)([ \t]+)([A-Za-z0-9][A-Za-z0-9_.-]*)(?:(@)([A-Za-z0-9][A-Za-z0-9._-]*))?[ \t]*$`,
        captures: {
          2: { name: "string.unquoted.attribute.workflow" },
          4: { name: "entity.name.type.skill.workflow" },
          5: { name: "punctuation.separator.revision.workflow" },
          6: { name: "constant.other.revision.workflow" },
        },
      },
      "multiline-block": {
        name: "meta.multiline.block.workflow",
        begin: String.raw`^([ \t]*)(${textFieldNames.join("|")})(?=$|[ \t]+)`,
        beginCaptures: { 2: { name: "string.unquoted.attribute.workflow" } },
        while: fieldContinuation,
        patterns: [include("prose")],
      },
      "status-field": {
        name: "meta.attribute.workflow",
        begin: String.raw`^([ \t]*)(status)([ \t]+)([A-Za-z][A-Za-z0-9_-]*)`,
        beginCaptures: {
          2: { name: "string.unquoted.attribute.workflow" },
          4: { name: "constant.language.status.workflow" },
        },
        while: fieldContinuation,
        patterns: inlineWithArrays,
      },
      "priority-field": {
        name: "meta.attribute.workflow",
        begin: String.raw`^([ \t]*)(priority)([ \t]+)(low|medium|high|max)(?=$|[ \t])`,
        beginCaptures: {
          2: { name: "string.unquoted.attribute.workflow" },
          4: { name: "constant.numeric.priority.workflow" },
        },
        while: fieldContinuation,
        patterns: inlineWithArrays,
      },
      "title-value": {
        name: "meta.attribute.workflow",
        contentName: "entity.name.function.title.workflow",
        begin: String.raw`^([ \t]*)(title)([ \t]+)(.+)$`,
        beginCaptures: {
          2: { name: "string.unquoted.attribute.workflow" },
          4: { name: "entity.name.function.title.workflow", patterns: inline },
        },
        while: continuation(fieldNames.filter((name) => name !== "title")),
        patterns: inlineWithArrays,
      },
      "plan-object-section": {
        name: "meta.section.plan-object.workflow",
        begin: String.raw`^()(outcomes|decisions|constraints|questions|verification)(?=$|[ \t])`,
        beginCaptures: { 2: { name: "entity.name.section.workflow" } },
        while: String.raw`^(?=\1[ \t]+|[ \t]*$)`,
        patterns: [
          include("plan-object-width-2"),
          include("plan-object-width-4"),
          ...inline,
        ],
      },
      "plan-object-width-2": planObject(2),
      "plan-object-width-4": planObject(4),
      "plan-object-title-value": {
        contentName: "entity.name.function.title.workflow",
        begin: String.raw`(?=\S)`,
        end: "$",
        patterns: inlineWithArrays,
      },
      "plan-object-title-continuation-width-2": titleContinuation(6),
      "plan-object-title-continuation-width-4": titleContinuation(9),
      "plan-object-description": {
        name: "meta.multiline.block.workflow",
        begin: String.raw`^( {4}| {8})(?=\S)`,
        while: String.raw`^(?:\1[ \t]*(?=\S)|[ \t]*$)`,
        patterns: [include("prose")],
      },
      section: {
        match: String.raw`^([ \t]*)(${sectionNames.join("|")})(?=$|[ \t])`,
        captures: { 2: { name: "entity.name.section.workflow" } },
      },
      "coverage-entry": {
        name: "meta.attribute.workflow",
        begin: String.raw`^[ \t]*(?=@\S+[ \t]+(?:enforced_by|proven_by|open_by)(?=$|[ \t]))`,
        end: "$",
        patterns: [
          {
            name: "string.unquoted.attribute.workflow",
            match: String.raw`(?<=[ \t])(?:enforced_by|proven_by|open_by)(?=$|[ \t])`,
          },
          include("prose"),
          include("array-punctuation"),
        ],
      },
      field: {
        name: "meta.attribute.workflow",
        begin: String.raw`^([ \t]*)(${fieldNames.join("|")})(?=$|[ \t])`,
        beginCaptures: { 2: { name: "string.unquoted.attribute.workflow" } },
        while: fieldContinuation,
        patterns: [include("prose"), include("array-punctuation")],
      },
      "stable-id": {
        match: String.raw`^[ \t]*([A-Z]{1,3}[0-9]+[A-Z0-9]*)(?=$|[ \t])`,
        captures: { 1: { name: "entity.name.identifier.workflow" } },
      },
      "array-punctuation": {
        patterns: [
          {
            name: "punctuation.section.brackets.begin.workflow",
            match: String.raw`\[`,
          },
          {
            name: "punctuation.section.brackets.end.workflow",
            match: String.raw`\]`,
          },
          { name: "punctuation.separator.sequence.workflow", match: "," },
        ],
      },
      ...proseRepository,
    },
  };
}

/**
 * The `source.workflow-log` TextMate grammar for workflow `.log` files.
 *
 * Details: `log NAME` first, then `note TIMESTAMP` entries whose indented body
 * is prose with the same Markdown and link scopes as record prose. It is
 * registered only for workflow logs (a records-folder path or a `log NAME` first
 * line), never for other `*.log` files.
 */
export function workflowLogGrammar(): Rule {
  const {
    prose,
    "prose-inline": proseInline,
    "workflow-link": link,
    ...rest
  } = workflowGrammar().repository as Record<string, Rule>;
  const keep = Object.fromEntries(
    Object.entries(rest).filter(
      ([name]) =>
        name.startsWith("md-") ||
        name.startsWith("fenced-code-") ||
        ["reference", "code-link", "skill-link", "hard-break"].includes(name),
    ),
  );
  return {
    $schema:
      "https://raw.githubusercontent.com/martinring/tmlanguage/master/tmlanguage.json",
    name: "Workflow Log",
    scopeName: "source.workflow-log",
    patterns: [include("header"), include("note")],
    repository: {
      header: {
        match: String.raw`^(log)([ \t]+)([A-Za-z][A-Za-z0-9_-]*)[ \t]*$`,
        captures: {
          1: { name: "keyword.control.declaration.workflow" },
          3: { name: "entity.name.identifier.workflow" },
        },
      },
      note: {
        name: "meta.comment.entry.workflow",
        begin: String.raw`^(note)([ \t]+)([0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z)[ \t]*$`,
        beginCaptures: {
          1: { name: "keyword.other.comment.workflow" },
          3: { name: "constant.other.timestamp.workflow" },
        },
        while: String.raw`^(?:[ \t]{4}|[ \t]*$)`,
        patterns: [include("prose")],
      },
      prose,
      "prose-inline": proseInline,
      "workflow-link": link,
      ...keep,
    },
  };
}

const tagVerbPattern = tagVerbs.join("|");

/**
 * The `source.workflow-record-tags` injection grammar: record tags and document links.
 *
 * When to use: it is injected into VS Code's Markdown grammar and into the record grammars, so a tag
 * `[verb: judge date; detail]` and a link `@kind.name`, `@kind.name#slug` or `@#slug` are scoped
 * wherever a record's prose is written.
 *
 * Details: the tag shape is the CLI's ({@link scanTags}); its brackets, verb, judge, date and detail
 * each have their own scope. Inline code and fenced code are excluded by the injection selector, so
 * they are never read. Links to the built-in kinds keep the host grammar's own rule.
 */
export function workflowRecordTagsGrammar(): Rule {
  return {
    $schema:
      "https://raw.githubusercontent.com/martinring/tmlanguage/master/tmlanguage.json",
    name: "Workflow Record Tags",
    scopeName: "source.workflow-record-tags",
    injectionSelector:
      "L:(text.html.markdown | source.workflow-artifact | source.workflow-log) -markup.inline.raw -markup.fenced_code -fenced_code -meta.embedded -comment.block.html",
    patterns: [include("tag"), include("document-link")],
    repository: {
      tag: {
        name: "meta.tag.record.workflow",
        match: String.raw`(\[)(${tagVerbPattern})(:)[ \t]*(?:((?:user|agent(?:[ \t]+[^\s\[\];]+)*))[ \t]+)?(\d{4}-\d{2}-\d{2})(?:(;)[ \t]*([^\[\]\n]*?))?[ \t]*(\])(?!\()`,
        captures: {
          1: { name: "punctuation.definition.tag.begin.workflow" },
          2: { name: "keyword.other.tag-verb.workflow" },
          3: { name: "punctuation.separator.tag.workflow" },
          4: { name: "entity.name.tag.judge.workflow" },
          5: { name: "constant.numeric.date.workflow" },
          6: { name: "punctuation.separator.tag.workflow" },
          7: { name: "string.unquoted.tag-detail.workflow" },
          8: { name: "punctuation.definition.tag.end.workflow" },
        },
      },
      "document-link": {
        name: "variable.other.reference.workflow",
        match: String.raw`(?<![\w@\\])@(?:(?!(?:spec|plan|task|epic|phase)\.)[A-Za-z][A-Za-z0-9_-]*\.[A-Za-z][A-Za-z0-9-]*(?:#[\p{L}\p{M}\p{N}_-]+)?|#[\p{L}\p{M}\p{N}_-]+)`,
      },
    },
  };
}

/**
 * The `source.workflow-markdown-links` injection grammar: built-in record, `code:` and `skill:` links in Markdown.
 *
 * When to use: it is injected into VS Code's Markdown grammar only. The record grammars already scope these
 * links, and {@link workflowRecordTagsGrammar} leaves the built-in kinds to them, so Markdown records get the
 * same scopes through this grammar and `.plan`, `.task`, `.spec` and `.log` files keep their tokens.
 *
 * Details: the three rules are the record grammar's own (`reference`, `code-link`, `skill-link`), so a link is
 * one token with the same scopes and trailing sentence punctuation excluded. Inline code, fences, HTML comments
 * and Markdown link destinations are excluded by the injection selector.
 */
export function workflowMarkdownLinksGrammar(): Rule {
  const {
    reference,
    "code-link": codeLink,
    "skill-link": skillLink,
  } = workflowGrammar().repository as Record<string, Rule>;
  return {
    $schema:
      "https://raw.githubusercontent.com/martinring/tmlanguage/master/tmlanguage.json",
    name: "Workflow Markdown Links",
    scopeName: "source.workflow-markdown-links",
    injectionSelector:
      "L:text.html.markdown -markup.inline.raw -markup.fenced_code -fenced_code -meta.embedded -comment.block.html -markup.underline.link",
    patterns: [
      include("reference"),
      include("code-link"),
      include("skill-link"),
    ],
    repository: {
      // The record grammar's pattern with `phase` added: Markdown links reach every kind the CLI reads.
      reference: {
        ...reference!,
        match: String(reference!.match).replace(
          "(?:spec|plan|task|epic)\\.",
          "(?:spec|plan|task|epic|phase)\\.",
        ),
      },
      "code-link": codeLink!,
      "skill-link": skillLink!,
    },
  };
}
