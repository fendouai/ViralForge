# PR and issue status · 2026-12-06

## Awesome submission campaign

| Project | Submitted | Merged | Open | Closed, unmerged |
| --- | ---: | ---: | ---: | ---: |
| ViralForge | 100 | 6 | 91 | 3 |
| Whiteboard AI Tutor | 100 | 3 | 93 | 4 |

No state changes from the December 5 snapshot. These are submission counts, not accepted-listing counts. There are 199 distinct PR URLs because one historical PR recommends both projects. Full refreshed metadata: [snapshot](awesome-prs-verified-2026-12-06.json).

## ViralForge repository

- [PR #6](https://github.com/fendouai/ViralForge/pull/6): reviewed revision `add411c` in an isolated worktree. The mocked publishing adapter tests passed; previous private-platform restrictions, request deadlines and regular-file validation are implemented. No real uploads or credentialed provider tests were performed.
- Changes requested: invalid UTC offsets `+99:99` and `+24:00` pass the schedule preview. `Date.parse()` returns `NaN`, bypassing both range comparisons. Requested offset-component validation, `Number.isFinite(at)` and regression cases proving rejection before fetch. PR remains unmerged.
- [Issue #5](https://github.com/fendouai/ViralForge/issues/5): posted the review outcome and kept open pending the correction and follow-up review.

## Whiteboard AI Tutor repository

Current GitHub account has read access only (`push`, `triage`, `maintain`, and `admin` are false). No merge, issue closure, or repository writes were attempted.

Open PRs: [#1 CORS](https://github.com/molly554/whiteboard-ai-tutor/pull/1), [#2 budget concurrency](https://github.com/molly554/whiteboard-ai-tutor/pull/2), [#10 Chinese contribution guide](https://github.com/molly554/whiteboard-ai-tutor/pull/10), [#12 accessible board descriptions](https://github.com/molly554/whiteboard-ai-tutor/pull/12), [#13 Chinese contribution guide](https://github.com/molly554/whiteboard-ai-tutor/pull/13).

Read-only triage: #10 and #13 overlap and need one canonical contribution guide; #1 adds wildcard CORS to a server with a save endpoint and needs an origin-policy review; #2 has no locking on Windows and needs cross-platform concurrency/file-creation validation. These are triage findings, not a completed runtime review of that repository.

Open issues: #3 manual correction, #4 accessible descriptions, #5 font fallback, #6 Chinese contribution guide, #7 higher-level drawing operations, #8 discussion/feedback, #9 PDF export. Existing PRs #12 and #10/#13 correspond to issues #4 and #6; maintainers should resolve those issues after selecting and merging an implementation. PDF export is described by the current README, but issue #9 should be checked against its acceptance criteria before closure.
