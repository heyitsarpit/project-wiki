plan RebuildWorkflow
    status active
    goal
        Keep plan text indented.
        Keep code `@plan.RebuildWorkflow.O1` and live @plan.RebuildWorkflow.O1.
        Keep the second block line.
    outcomes
        O1 Stable identifiers resolve.

epic RebuildWorkflow
    title Rebuild workflow
    status active
    DERIVES_FROM [@plan.RebuildWorkflow.O1, @plan.OtherWorkflow.D2]
    description
        Keep epic description text indented.
        Description code `@spec.StableReferences.R1` and live @spec.StableReferences.R1.

phase P1
    title Core model
    tasks
        T1A
            title Resolve qualified references
            status open
            priority P1
            BLOCKED_BY [@task.RebuildWorkflow.T2A, @task.OtherWorkflow.T2B]
            comment 2026-09-27T10:20:30Z
                Preserve the original comment text.
                Keep another indented comment line.
                `@task.RebuildWorkflow.T2A` is code beside @task.RebuildWorkflow.T2A.

spec StableReferences
status proposed
requirements
    R1 Qualified references resolve to declarations.
        source  src/module.ts
        must    preserve artifact identity
coverage
    @spec.StableReferences.R1
algorithm
    Use `@spec.StableReferences.R1` and keep @spec.StableReferences.R1 live.
    A backslash escaped \` stays plain Markdown.
    An unmatched ` opener stays plain @spec.StableReferences.R1.
    Double markers ``code with ` inside`` retain their Markdown scope.
description
    JavaScript fence:
    ```js
        const jsFence = "@FENCE_JS";
    ```
    TypeScript fence:
    ```ts
        const tsFence = "@FENCE_TS";
    ```
    TSX fence:
    ```tsx
        <span title="@FENCE_TSX">{tsxFence}</span>
    ```
    Python fence:
    ```python
        print("@FENCE_PY")
    ```
    Shell fence:
    ```bash
        echo "@FENCE_SH"
    ```
    JSON fence:
    ```json
        { "jsonFence": "@FENCE_JSON" }
    ```
    JSONC fence:
    ```jsonc
        { "jsoncFence": "@FENCE_JSONC" }
    ```
    YAML fence:
    ```yaml
        yamlFence: "@FENCE_YAML"
    ```
    HTML fence:
    ```html
        <span>@FENCE_HTML</span>
    ```
    CSS fence:
    ```css
        .fence { color: "@FENCE_CSS"; }
    ```
    SQL fence:
    ```sql
        SELECT '@FENCE_SQL';
    ```
    Untagged fence:
    ```
        @FENCE_UNTAGGED
    ```
    Unknown fence:
    ```not-a-language
        @FENCE_UNKNOWN
    ```
