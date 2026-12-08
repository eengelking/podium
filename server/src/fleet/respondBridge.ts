// What the console's sign-in and Admin tell each other. Admin learns that a browser is already signed in to respond as an Administrator (#215), so it opens
// without a second sign-in; the sign-in tells Admin who has just signed in, so another person's Admin session in that browser ends (#1547). Each side fills in
// its own part when it is mounted.
import type { Request } from 'express';

export interface RespondBridge {
  /** The Administrator a request's sign-in to respond belongs to (personId null for the admin secret), or null when it is not one. */
  administratorOf: (req: Request) => Promise<{ personId: number | null } | null>;
  /** Stops `administratorOf` answering for this request's sign-in until `release` or a new sign-in: an explicit Lock Admin (#272). */
  hold: (req: Request) => void;
  /** Lifts the hold, after the person proved who they are with a name and token; ignored when that is not the person signed in to respond here. */
  release: (req: Request, personId: number | null) => void;
  /** Filled in by Admin. A sign-in has just succeeded (personId null for the admin secret): ends this browser's Admin session unless it is the same person's (#1547). */
  signedIn: (req: Request, personId: number | null) => void;
}

export const createRespondBridge = (): RespondBridge => ({ administratorOf: async () => null, hold: () => undefined, release: () => undefined, signedIn: () => undefined });
