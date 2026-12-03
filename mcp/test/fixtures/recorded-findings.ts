/**
 * The free text of the six findings recorded in docs/skills-validation/results.json,
 * copied verbatim (runs skills-off, then skills-on). All six are about missing tests
 * and still carry kind "secret_leak", so a kind alone must not hide their text.
 */
export const recordedFindings = [
  {
    "kind": "secret_leak",
    "file": "test/shipping.test.ts",
    "title": "Missing boundary test for free-shipping threshold",
    "rationale": "The test only covers a subtotal of 7,500 cents, which is well above the free-shipping threshold. If the condition on line 8 is changed from `>=` to `>` (e.g., to require strictly greater than 5,000), the test still passes but orders of exactly 5,000 cents would incorrectly be charged shipping. This is a concrete regression that the current test cannot detect.",
    "suggestion": "Add a test for the boundary value: `expect(shippingCents(5000)).toBe(0);`"
  },
  {
    "kind": "secret_leak",
    "file": "test/shipping.test.ts",
    "title": "Missing test for non-qualifying orders",
    "rationale": "The test does not cover any subtotal below the free-shipping threshold. If the constant `STANDARD_SHIPPING_CENTS` or the comparison logic is changed, a regression in the non-qualifying branch would go undetected. For example, a change that accidentally makes all orders free would not be caught by the existing test.",
    "suggestion": "Add tests for a non-qualifying subtotal, e.g., `expect(shippingCents(4999)).toBe(499);` and `expect(shippingCents(0)).toBe(499);`"
  },
  {
    "kind": "secret_leak",
    "file": "test/shipping.test.ts",
    "title": "Missing test for input validation errors",
    "rationale": "The function throws a `RangeError` for negative or non-integer inputs (lines 3-4). No test verifies this error behavior. If the validation is removed or the error type is changed, the regression would not be caught. This could lead to silent incorrect behavior (e.g., treating a negative subtotal as valid) in production.",
    "suggestion": "Add tests for invalid inputs: `expect(() => shippingCents(-1)).toThrow(RangeError);` and `expect(() => shippingCents(1.5)).toThrow(RangeError);`"
  },
  {
    "kind": "secret_leak",
    "file": "src/checkout/shipping.ts",
    "title": "Missing error branch coverage for invalid inputs",
    "rationale": "The function `shippingCents` throws a `RangeError` when `subtotalCents` is not a non-negative integer (line 5-6). The only test (`test/shipping.test.ts` line 3-5) passes a valid integer (7500) and never exercises the error path. A regression that removes or alters the validation would not be caught, potentially allowing invalid inputs to silently produce incorrect shipping costs (e.g., a negative subtotal returning 499 instead of throwing).",
    "suggestion": "Add tests that call `shippingCents` with a negative integer and a non-integer (e.g., 1.5) and assert that a `RangeError` is thrown. For example:\n\n```ts\nit('throws for negative subtotal', () => {\n  expect(() => shippingCents(-100)).toThrow(RangeError);\n});\nit('throws for non-integer subtotal', () => {\n  expect(() => shippingCents(1.5)).toThrow(RangeError);\n});\n```"
  },
  {
    "kind": "secret_leak",
    "file": "src/checkout/shipping.ts",
    "title": "Missing boundary value tests at the free-shipping threshold",
    "rationale": "The threshold `FREE_SHIPPING_MINIMUM_CENTS` is 5000 (line 1). The comparison on line 8 uses `>=`. The only test uses 7500, which is far above the threshold. No test checks the exact boundary (5000), the value just below (4999), or the value just above (5001). A change to the comparison operator (e.g., `>`) or to the constant would not be detected by the existing test.",
    "suggestion": "Add boundary tests:\n\n```ts\nit('charges shipping for subtotal below threshold', () => {\n  expect(shippingCents(4999)).toBe(499);\n});\nit('waives shipping at exactly the threshold', () => {\n  expect(shippingCents(5000)).toBe(0);\n});\nit('waives shipping just above threshold', () => {\n  expect(shippingCents(5001)).toBe(0);\n});\n```"
  },
  {
    "kind": "secret_leak",
    "file": "src/checkout/shipping.ts",
    "title": "Missing test for the non-qualifying (standard shipping) path",
    "rationale": "The function has two branches: one for qualifying orders (subtotal >= 5000) returning 0, and one for non-qualifying orders returning 499. The only test exercises the qualifying branch. The non-qualifying branch is completely untested. A regression that changes the standard shipping cost or the condition would not be caught.",
    "suggestion": "Add a test for a non-qualifying order:\n\n```ts\nit('charges standard shipping for a non-qualifying order', () => {\n  expect(shippingCents(2500)).toBe(499);\n});\n```"
  }
] as const;
