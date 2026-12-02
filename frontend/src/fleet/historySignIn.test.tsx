// Signing in to read stored Activity history (#432): the sign-in is offered when only that is on.
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, act, within } from "@testing-library/react";
import { RespondProvider } from "./useRespond";
import { TopBarSignIn } from "./components/SignIn";
import { RespondError, type RespondApi } from "./respondApi";
import type { RespondMe } from "./types";

const OUT: RespondMe = { enabled: true, signedIn: false, name: "", id: null, admin: false };
const api = () => ({ me: vi.fn(async () => OUT) }) as unknown as RespondApi & { me: ReturnType<typeof vi.fn> };
const flush = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });

afterEach(cleanup);

const BODY = "Use your username and token to sign into Podium. If you do not have a username or token, reach out to your Administrator.";

function show(a: RespondApi, on: { flagsOn?: boolean; diffOn?: boolean; peersOn?: boolean; historyOn?: boolean; recordingOn?: boolean }) {
  return render(
    <RespondProvider api={a} flagsOn={on.flagsOn ?? false} diffOn={on.diffOn} peersOn={on.peersOn} historyOn={on.historyOn} recordingOn={on.recordingOn}>
      <TopBarSignIn />
    </RespondProvider>,
  );
}

describe("sign-in for stored Activity history", () => {
  it("asks who is signed in, and offers Sign in, when only the history is on", async () => {
    const a = api();
    show(a, { historyOn: true });
    await flush();
    expect(a.me).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
  });

  it("does not ask, and shows no Sign in, when responding, diffs, peers and history are all off", async () => {
    const a = api();
    show(a, {});
    await flush();
    expect(a.me).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  });

  // One dialog for every feature (#684): the title, no subtitle, one body, no hint.
  it.each([
    { historyOn: true },
    { historyOn: true, flagsOn: true },
    { historyOn: true, diffOn: true },
    { historyOn: true, peersOn: true },
    { recordingOn: true },
    { recordingOn: true, flagsOn: true },
    { recordingOn: true, historyOn: true },
  ])("says the same thing whichever feature is on: %o", async (on) => {
    show(api(), on);
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const d = screen.getByRole("dialog");
    expect(within(d).getByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(d.querySelector(".sub2")).toBeNull();
    expect(d.querySelector(".signlead")!.textContent).toBe(BODY);
    expect(d.textContent).not.toMatch(/podium-reporter|userName|admin secret|Signs in this browser|Only the session's owner/);
  });
});

describe("the sign-in form", () => {
  const open = async (signIn: (n: string, t: string) => Promise<unknown>) => {
    const a = { me: vi.fn(async () => OUT), signIn: vi.fn(signIn) } as unknown as RespondApi & { signIn: ReturnType<typeof vi.fn> };
    show(a, { flagsOn: true });
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    return a;
  };
  const dialog = () => within(screen.getByRole("dialog"));

  it("lets a password manager fill both fields (3.3.8, #636)", async () => {
    await open(async () => ({}));
    expect(dialog().getByLabelText("Username")).toHaveAttribute("autocomplete", "username");
    expect(dialog().getByLabelText("Token")).toHaveAttribute("autocomplete", "current-password");
  });

  it("says what is missing and focuses the field, without calling the server", async () => {
    const a = await open(async () => ({}));
    fireEvent.click(dialog().getByRole("button", { name: "Sign in" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter your username and token to sign in.");
    expect(document.activeElement).toBe(dialog().getByLabelText("Username"));
    fireEvent.change(dialog().getByLabelText("Username"), { target: { value: "Ed" } });
    fireEvent.click(dialog().getByRole("button", { name: "Sign in" }));
    expect(document.activeElement).toBe(dialog().getByLabelText("Token"));
    expect(a.signIn).not.toHaveBeenCalled();
  });

  it("submits on Enter in either field, and keeps the name but clears the token after a wrong try", async () => {
    const a = await open(async () => {
      throw new RespondError(401, { error: "no" });
    });
    fireEvent.change(dialog().getByLabelText("Username"), { target: { value: "Ed" } });
    fireEvent.keyDown(dialog().getByLabelText("Username"), { key: "Enter" });
    fireEvent.change(dialog().getByLabelText("Token"), { target: { value: "bad" } });
    fireEvent.keyDown(dialog().getByLabelText("Token"), { key: "Enter" });
    await flush();
    expect(a.signIn).toHaveBeenCalledWith("Ed", "bad");
    expect(screen.getByRole("alert")).toHaveTextContent("The username and token do not match. Please check the username and token and try again.");
    expect(dialog().getByLabelText("Username")).toHaveValue("Ed");
    expect(dialog().getByLabelText("Token")).toHaveValue("");
    expect(document.activeElement).toBe(dialog().getByLabelText("Token"));
  });

  it("locks the fields after too many tries", async () => {
    await open(async () => {
      throw new RespondError(429, { error: "locked" });
    });
    fireEvent.change(dialog().getByLabelText("Username"), { target: { value: "Ed" } });
    fireEvent.change(dialog().getByLabelText("Token"), { target: { value: "x" } });
    fireEvent.click(dialog().getByRole("button", { name: "Sign in" }));
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent("Too many wrong tries");
    expect(dialog().getByLabelText("Username")).toBeDisabled();
  });

  it("closes the dialog once signed in", async () => {
    await open(async () => ({}));
    fireEvent.change(dialog().getByLabelText("Username"), { target: { value: "Ed" } });
    fireEvent.change(dialog().getByLabelText("Token"), { target: { value: "good" } });
    fireEvent.click(dialog().getByRole("button", { name: "Sign in" }));
    await flush();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("focus after a successful sign-in (#636)", () => {
  it("moves to who is signed in, because the Sign in button it came from is gone", async () => {
    let signed = false;
    const a = {
      me: vi.fn(async () => (signed ? { enabled: true, signedIn: true, name: "Ed", id: 1, admin: false } : OUT)),
      signIn: vi.fn(async () => {
        signed = true;
        return {};
      }),
    } as unknown as RespondApi;
    show(a, { flagsOn: true });
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const d = within(screen.getByRole("dialog"));
    fireEvent.change(d.getByLabelText("Username"), { target: { value: "Ed" } });
    fireEvent.change(d.getByLabelText("Token"), { target: { value: "tok" } });
    fireEvent.click(d.getByRole("button", { name: "Sign in" }));
    await flush();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toHaveClass("tb-who");
    expect(document.activeElement).toHaveTextContent("Signed in as Ed");
  });
});

