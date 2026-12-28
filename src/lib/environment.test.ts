import { expect, it, vi } from "vitest";
import { developmentApi } from "./environment";

it("keeps an absent or external processing API disabled", () => {
  for (const value of [undefined, "", "https://example.onrender.com", "http://localhost:8000@evil.invalid", "//evil.invalid"]) {
    expect(developmentApi(value)).toBe("");
  }
});

it("allows an explicitly configured local API", () => {
  expect(developmentApi("http://127.0.0.1:8000/")).toBe("http://127.0.0.1:8000");
});


it("pins the deployment to the exact development API origin",()=>{
  vi.stubEnv("VITE_SECURITY_PHASE","pilot");
  try{
    const target="https://voice-app-audio-api-dev.onrender.com";
    expect(developmentApi(target)).toBe(target);
    expect(developmentApi(target+".example.com")).toBe("");
    expect(developmentApi(target+"/other")).toBe("");
  }finally{vi.unstubAllEnvs()}
});
