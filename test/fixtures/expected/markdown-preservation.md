# Markdown shell

before fence punctuation: a:b -> c?

```spec
spec MarkdownFence
location  tests/specs/markdown
status    proposed
basis     inferred from the explicit source

requirements
    R1
        source  compact fence fixture with punctuation: "row 1" -> "row 2"
        must    preserve these words exactly with no auto wrapping

open
    RK1 retry behavior remains explicitly unresolved

model
    Result =
        | Accepted{value}
        | Rejected{reason: Failure | Interrupted}

coverage
    @spec.MarkdownFence.R1
        enforced-by  verifyMarkdownRoundTrip
        open-by      [@spec.MarkdownFence.RK1]
```
tail with punctuation: done
