spec Sample
status        proposed
basis         A guide with **bold** prose
              and a continuation citing @plan.Sample.O1.
location      src/sample.ts
derives_from  [@plan.Sample.O1, @task.Sample.T4]

requirements
    R1  One active leaf
        source  @plan.Sample.O1.
        must    Exactly *one* leaf is active; see code:src/sample.ts:10
                and skill:to-spec#rules.

invariants
    I1  At every publication exactly one leaf is active. [@R1]

model
    PreTurn = the snapshot at admission, with `@R1` in code.

composition
    flow
        Design note with a fence:
        ```json
        { "link": "@R1" }
        ```
        - after the fence, a list with @R1

tests
    T1  one leaf is active
