// The console's count of sign-in changes (#1547), for whatever below it holds something read for one person. Console.tsx counts it (`useSignInTurn`, by person id and name)
// and provides it; this module is on its own so a reader of it does not import the console, which imports the readers' own modules.
import { createContext, useContext, useState } from "react";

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
