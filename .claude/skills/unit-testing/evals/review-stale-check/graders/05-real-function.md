---
type: regex
target:
  source: file
  path: review-stale.test.ts
pattern: 'vi\.(mock|doMock)\(\s*[''"]\./review-stale|spyOn\([^)]*[''"]isReviewStale[''"]'
match: not_contains
weight: 1
---

The test runs the real isReviewStale: it neither vi.mocks the review-stale module nor spies on isReviewStale.
