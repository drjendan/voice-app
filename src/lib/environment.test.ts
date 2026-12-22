import { expect, it } from "vitest";
import { developmentApi } from "./environment";

it("keeps an absent or external processing API disabled", () => {
  for (const value of [undefined, "", "https://example.onrender.com", "http://localhost:8000@evil.invalid", "//evil.invalid"]) {
    expect(developmentApi(value)).toBe("");
  }
});

it("allows an explicitly configured local API", () => {
  expect(developmentApi("http://127.0.0.1:8000/")).toBe("http://127.0.0.1:8000");
});
