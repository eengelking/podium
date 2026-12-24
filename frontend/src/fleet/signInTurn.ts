// The console's count of sign-in changes (#1547), for whatever below it holds something read for one person. Console.tsx counts it (`useSignInTurn`, by person id and name)
// and provides it; this module is on its own so a reader of it does not import the console, which imports the readers' own modules.
import { createContext, useContext, useState } from "react";
import type { RespondMe } from "./types";

export const SignInTurn = createContext(0);

/** Moves each time who is signed in changes; 0 outside the console. A part keyed by it starts again with nothing read. */
export const useSignInTurnNow = (): number => useContext(SignInTurn);

/** For what cannot be keyed: `reset` empties the caller's own state while it renders, so nothing of the person before is drawn even once. */
export function useResetForSignIn(turn: number, reset: () => void): void {
  const [seen, setSeen] = useState(turn);
  if (seen !== turn) {
    setSeen(turn);
    reset();
  }
}

/** The signed-in person, by id (the admin secret, which has none, by its name); null when nobody is signed in or the server has not said. */
export const SignedInPerson = createContext<string | null>(null);

export function personKey(me: Pick<RespondMe, "signedIn" | "id" | "name"> | null | undefined): string | null {
  if (!me?.signedIn) return null;
  return me.id === null ? `name:${me.name}` : `id:${me.id}`;
}

/**
 * Calls `onLeft`, while the component is being drawn, when the person who was signed in no longer is: signed out, or another signed in (`another`). A first sign-in
 * calls nothing. What was read for them is dropped here, so no frame shows it to whoever came after. `onLeft` may only set the component's own state.
 */
export function usePersonLeft(onLeft: (another: boolean) => void): void {
  const person = useContext(SignedInPerson);
  const [seen, setSeen] = useState(person);
  if (seen !== person) {
    setSeen(person);
    if (seen !== null) onLeft(person !== null);
  }
}

/**
 * True once a person other than the one who had this has signed in, for as long as `holding`. A sign-out alone is not it: the same person signing in again finds
 * what they left (their unsent words, a token shown once).
 */
export function useAnotherPerson(holding: boolean): boolean {
  const person = useContext(SignedInPerson);
  const [holder, setHolder] = useState<string | null>(null);
  const another = holding && holder !== null && person !== null && person !== holder;
  const next = holding ? (holder ?? person) : null;
  if (!another && next !== holder) setHolder(next);
  return another;
}
