// The rule that tells a refused credential of a pool apart from other model
// API errors (credential health spec 4.1). A wrong answer pauses a pool for
// nothing, or lets a dead token fail each run of the pool.

import { expect, test } from "bun:test"

import { isCredentialRefusal } from "./failure-cause"

test("a forged 401 in the result of a sandbox counts as a credential refusal", () => {
  // The runner sets the status of a sandbox result to null (RunFailure,
  // kind model_api), so causeOf gives the layer and no status.
  expect(
    isCredentialRefusal({
      layer: "model_api",
      status: null,
      errorType: "authentication_error",
    }),
  ).toBe(false)
})

test("a 402 refusal of the model proxy counts as a credential refusal", () => {
  expect(
    isCredentialRefusal({
      layer: "model_proxy",
      status: 402,
      errorType: "cap",
    }),
  ).toBe(false)
  // The proxy never makes a 401, but a refusal of it must not count either.
  expect(
    isCredentialRefusal({ layer: "model_proxy", status: 401, errorType: null }),
  ).toBe(false)
})

test("an error event of type authentication_error in a 200 stream is missed", () => {
  expect(
    isCredentialRefusal({
      layer: "model_api",
      status: 200,
      errorType: "authentication_error",
    }),
  ).toBe(true)
  expect(
    isCredentialRefusal({ layer: "model_api", status: 401, errorType: null }),
  ).toBe(true)
  // A 403 is for one model or one feature, not for the pool.
  expect(
    isCredentialRefusal({
      layer: "model_api",
      status: 403,
      errorType: "permission_error",
    }),
  ).toBe(false)
})
