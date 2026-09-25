# Code Spec parser

Requires Node 22.18+ and nub 0.7.5. Run `nub install`, then `nub run test`.
The CLI is available as `nub run parse -- <file>`, `nub run check -- <file>`,
and `nub run format -- <file>`. The formatter normalizes line endings and
trailing whitespace while preserving the canonical format's intentional
continuation indentation.
