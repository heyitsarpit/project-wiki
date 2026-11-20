spec KitchenSink
status        proposed
basis         A guide to the retry queue with **bold**, *italic*, ***both*** and ~~struck~~ prose, `inline code` and
              a continuation that cites @plan.KitchenSink.O1, code:src/queue.ts#nextDue and skill:to-spec#steps.
location      src/queue.ts
realized_by   src/queue.ts
              src/backoff_policy.ts
              src/clock.ts
derives_from  [@plan.KitchenSink.{O1,O2}, @plan.KitchenSink.D1, @task.KS.T2]
provides      queue

requirements
    R1  Due jobs come oldest first
        source  **code:src/queue.ts#nextDue** picks the due job with the smallest `dueAt`, then the smallest id.
                The plan outcome is *@plan.KitchenSink.O1*; the proof is @V1 in the plan.
        must    `nextDue` returns the oldest due job, ties broken by id, and `undefined` when nothing is due;
                see code:src/queue.ts:15 and [the plan](@plan.KitchenSink.O1).

    R2  A job out of attempts is dropped
        source  code:src/queue.ts:20 returns `undefined` at `MAX_ATTEMPTS`; see @plan.KitchenSink.O2.
        must    `retry` returns `undefined` once a job has used `MAX_ATTEMPTS` attempts and a new job otherwise.
                Follow skill:to-spec#watch-out-for when this wording changes.

    R3  Delays grow and are capped
        source      code:src/backoff_policy.ts#nextDelay doubles from `BASE_DELAY_MS` up to `MAX_DELAY_MS`.
        must        `nextDelay(n)` never decreases as `n` grows and never exceeds `MAX_DELAY_MS`.
        supersedes  [@R4]

    R4  Delays are a flat 200 ms
        source  The first draft used one flat delay; @plan.KitchenSink.D1 replaced it.
        must    `nextDelay` returns 200 ms for every attempt.

open
    Q1  Should the delay carry jitter? See @plan.KitchenSink.Q1 and *@task.KS.T2*.
        assume  no jitter in this slice; **code:src/backoff_policy.ts** stays deterministic

    FB1  The old host adapter retried inside a catch block with a ***hard-coded*** 1 s delay

    RK1  A herd of jobs may become due in the same millisecond and hit one service together
        outcome  jitter is deferred; see @T2 in the plan Epic and [the note](@epic.KS)

model
    Job = { id, attempts, dueAt }, see code:src/queue.ts#Job

    JobState =
        | Queued{job}
        | Waiting{job, dueAt}
        | Dropped{id}

    transitions
        ST1 Queued + failure with attempts left -> Waiting
        ST2 Waiting + now at or after `dueAt` -> Queued
        ST3 Queued + failure with no attempts left -> Dropped

invariants
    I1  Every job in the queue has fewer than `MAX_ATTEMPTS` attempts [@R2]

    I2  Every delay is between `BASE_DELAY_MS` and `MAX_DELAY_MS` [@R3]

owner RetryQueue
    lifetime  one process of the host
    state     the list of jobs, each with its attempts and its next due time

    invariants
        I3  the queue never reads the clock; `now` arrives as an argument [@R1, @R2]

operations
    enqueue(jobs, id, now) -> Jobs
        ensures  the new job has no attempts and is due at `now`

    nextDue(jobs, now) -> Job?
        requires  `now` comes from code:src/clock.ts#systemClock
        ensures   returns the oldest due job, ties broken by id, or no job
        fails     never; an empty queue returns no job

    retry(job, now) -> Job?
        ensures  a job with attempts left is due again after `nextDelay`; otherwise no job

algorithm
    pick-due
        1. Keep the jobs whose `dueAt` is at or before `now`.
        2. Sort them by `dueAt`, then by id.
            - A bullet inside the step, citing @R1
            - A second bullet with **code:src/queue.ts#nextDue**
        3. Return the first, or nothing.

    retry-job
        1. Count the attempt: `attempts + 1`.
        2. If the count reaches `MAX_ATTEMPTS` return nothing (@R2).
        3. Otherwise return the job with its new count and `now + nextDelay(count)`.

    argument
        Sorting first by `dueAt` serves the longest-waiting job first, so no job starves; the id breaks ties
        so a replay picks the same job. The cap is an *inclusive* check, which was the off-by-one fixed in @task.KS.T2.

        - A bullet citing @R1
            - a nested bullet citing code:src/queue.ts#retry
                - a third level citing **@plan.KitchenSink.O2** and *skill:to-spec#watch-out-for*
            1. a nested number citing @I1
            2. another, with ***code:src/clock.ts:5***
        - [ ] a task item citing @T1
            - [x] a nested done item citing *@R2*

        > Quote: the delay is **bounded** because @R3 says so (see skill:to-spec#steps).
        > > Nested: *@I2* holds for every delay.

        | Step     | Cites                       |
        | :------- | --------------------------: |
        | pick     | code:src/queue.ts#nextDue   |
        | retry    | **@R2**                     |

        ```ts
        function pick(jobs: Job[], now: number) {
            return nextDue(jobs, now); // inert: @R1 code:src/queue.ts
        }
        ```

composition
    flow
        nextDue picks a job
            -> the host runs it
            -> on failure `retry` computes the next due time with code:src/backoff_policy.ts#nextDelay
            -> the queue keeps the job or drops it

        A list in the flow, after the arrows:
        - [x] pick, see @R1
        - [ ] adapter, see @task.KS.T4

    uses
        Clock
            kind      capability
            found_in  code:src/clock.ts#systemClock
            role      supplies `now` to the host; the queue never calls it, see @I3
            reuse     reuse-as-is

        BackoffPolicy
            kind      protocol
            found_in  code:src/backoff_policy.ts
            role      maps an attempt number to a delay, see *@R3*
            reuse     extend

    boundaries
        RetryQueue -> Clock
            protocol  `now` as a number of milliseconds, passed in by the host
            facts     the host reads the clock once per tick, see **@I3**
            hides     `Date.now()` and any fake timer

        RetryQueue -> BackoffPolicy
            protocol  `nextDelay(attempt)`
            facts     the result is in [`BASE_DELAY_MS`, `MAX_DELAY_MS`], see @I2
            hides     the curve

rules
    ordering  due time first, then id; see @R1 and code:src/queue.ts:15
    bounds    every delay is at most `MAX_DELAY_MS`; attempts are at most `MAX_ATTEMPTS` (code:src/queue.ts:9)
    time      the queue takes `now` as an argument; only code:src/clock.ts reads the clock

realization typescript
    queue    plain functions over a readonly array, as in code:src/queue.ts#enqueue
    delay    a pure function of the attempt number
    clock    an object with one `now` method, injected by the host

coverage
    @R1   enforced_by [@I3], nextDue steps 1-3                     proven_by [@T2]
    @R2   enforced_by [@I1], retry-job step 2                      proven_by [@T1]
    @R3   enforced_by [@I2], nextDelay                             proven_by [@T3]
    @R4   enforced_by [@I2], superseded by @spec.KitchenSink.R3                       open_by [@Q1]

attacks
    A1  two jobs are due in the same millisecond
        blocked_by  the id breaks the tie, see @R1

    A2  a job is retried one time too many
        blocked_by  the inclusive check in `retry`, see code:src/queue.ts:20

tests
    T1  `retry` returns no job at `MAX_ATTEMPTS`, see code:src/queue.ts#retry and @plan.KitchenSink.V2
    T2  `nextDue` returns the oldest due job, then the smallest id
    T3  `nextDelay` doubles and is capped at 30 s, see @plan.KitchenSink.V1
