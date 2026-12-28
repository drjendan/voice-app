import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom";
import { mkdirSync, writeFileSync } from "node:fs";
import { LoginPage } from "../src/pages/LoginPage";
import { AuthenticatorForm, InitialPassword, Invitation, AccessNotice } from "../src/auth/Authentication";
import { ForgotPassword, LostAuthenticator, ResetPassword } from "../src/auth/RecoveryPages";
import { Loading } from "../src/auth/AuthLayout";

vi.mock("../src/lib/supabase", () => ({ supabase: null }));
const onExit = vi.fn();
const actions = { onExit, enroll: vi.fn(), verify: vi.fn() };
const cases = [
  ["forgot", <ForgotPassword/>, "Send reset link"],
  ["lost", <LostAuthenticator/>, "Lost your authenticator?"],
  ["reset-loading", <ResetPassword/>, "Validating your recovery link"],
  ["login", <LoginPage/>, "Welcome back"],
  ["invite", <Invitation onExit={onExit} onAccept={vi.fn()}/>, "Set up account"],
  ["password", <InitialPassword onExit={onExit} save={vi.fn()}/>, "Confirm password"],
  ["enroll", <AuthenticatorForm {...actions} method={{kind:"enroll"}}/>, "Create QR code"],
  ["verify", <AuthenticatorForm {...actions} method={{kind:"verify", factors:[{id:"fixture"}]}}/>, "Verify your identity"],
  ["pending", <AccessNotice onExit={onExit} kind="pending" retry={vi.fn()}/>, "Check access"],
  ["denied", <AccessNotice onExit={onExit} kind="denied" dashboard/>, "Go to dashboard"],
  ["error", <AccessNotice onExit={onExit} kind="error" retry={vi.fn()}/>, "Try again"],
  ["loading", <Loading/>, "Checking your session"],
  ["reauthenticate", <AccessNotice onExit={onExit} kind="reauthenticate"/>, "Sign in again"],
] as const;

describe("standalone authentication views", () => {
  it.each(cases)("%s renders without protected content", (name, view, text) => {
    const html = renderToStaticMarkup(<StaticRouter location="/login">{view}</StaticRouter>);
    expect(html).toContain(text);
    expect(html).toContain('alt="Evolve AI Vocal"');
    expect(html).toContain('id="entry-title"');
    expect(html).not.toMatch(/app-shell|sidebar|<nav|fixture/);
    if (name === "verify") expect(html).toContain('autoComplete="one-time-code"');
    if (name === "password") expect(html.match(/minLength="12"/g)).toHaveLength(2);
    if (name === "login") expect(html).not.toContain("minLength");
    if (name === "login") expect(html).toContain('autoComplete="current-password"');
    // Optional static previews contain no scripts, SDK sessions or usable forms.
    if (process.env.AUTH_PREVIEW === "1") {
      mkdirSync("build/auth-preview", {recursive: true});
      writeFileSync("build/auth-preview/" + name + ".html",
        `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src file:; img-src file:; form-action 'none'">
        <link rel="stylesheet" href="../../src/auth/auth.css"><link rel="stylesheet" href="../../src/styles.css">
        <link rel="stylesheet" href="../../src/milestone1.css"><body>${html.replaceAll('/evolve-ai-vocal-logo.png','../../public/evolve-ai-vocal-logo.png')}</body></html>`);
    }
  });

  it("offers a choice for multiple verified authenticators", () => {
    const html = renderToStaticMarkup(<AuthenticatorForm {...actions} method={{kind:"verify",factors:[{id:"one"},{id:"two"}]}}/>);
    expect(html).toContain('name="factor"');
    expect(html).not.toContain("Create QR code");
  });

  it("shows the enrollment code field only after a QR is issued", () => {
    const html = renderToStaticMarkup(<AuthenticatorForm {...actions} method={{kind:"scan",id:"one",qr:"fixture.svg"}}/>);
    expect(html).toContain('src="fixture.svg"');
    expect(html).toContain('pattern="[0-9]{6}"');
  });
});
