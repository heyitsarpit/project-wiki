# Seeded CRLF

```spec
spec SeededSchema
status proposed
basis inferred
location design/spec.md
requirements
    R1
        source a deterministic seeded case
        must preserve the projected model
        supersedes [@spec.SeededSchema.R2]
coverage
    @spec.SeededSchema.R1
        enforced_by deterministic schema decoding
        proven_by [@spec.SeededSchema.T1]
tests
    T1 verifies seeded case
```
