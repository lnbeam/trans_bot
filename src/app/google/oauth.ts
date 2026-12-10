import { createHash, randomBytes } from "crypto";
import { createServer } from "http";
import { DRIVE_SCOPE, exchangeToken } from "./drive";

const PORT = 53682;
export const REDIRECT_URI = `http://127.0.0.1:${PORT}`;

const base64url = (buffer: Buffer) =>
  buffer
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** One sign-in attempt: the link to open and what is needed to finish it */
export interface AuthRequest {
  url: string;
  /** PKCE secret, sent with the code; never shown to anyone */
  verifier: string;
  /** Echoed back by Google in the redirect, to reject someone else's address */
  state: string;
}

/**
 * Builds the Google sign-in link for a Desktop OAuth client
 * (loopback redirect + PKCE). Shared by the CLI and `/snitch google-login`.
 */
export const createAuthRequest = (clientId: string): AuthRequest => {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  const state = base64url(randomBytes(16));

  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", REDIRECT_URI);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", DRIVE_SCOPE);
  // offline + consent: Google returns a refresh token every time
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  return { url: url.toString(), verifier, state };
};

/** Reads `code` from the URL the browser was sent to after sign-in */
export const codeFromRedirect = (input: string): string | undefined => {
  try {
    const url = new URL(input.trim());
    return url.searchParams.get("code") ?? undefined;
  } catch {
    return undefined;
  }
};

/**
 * Takes what the user pasted after sign-in: the whole address from the
 * browser, or just the code. Checks `state` when the address has one.
 */
export const parseAuthResponse = (input: string, state?: string): string => {
  const trimmed = input.trim();
  if (!trimmed) throw new Error("Nothing was pasted");
  if (/^https?:\/\//i.test(trimmed)) {
    const url = new URL(trimmed);
    const error = url.searchParams.get("error");
    if (error) throw new Error(`Google refused the sign-in: ${error}`);
    const code = url.searchParams.get("code");
    if (!code) throw new Error("That address has no ?code=... in it");
    const returnedState = url.searchParams.get("state");
    if (state && returnedState && returnedState !== state) {
      throw new Error(
        "That address belongs to a different sign-in, start it again",
      );
    }
    return code;
  }
  // A bare code, like 4/0Ab...: no spaces
  if (/\s/.test(trimmed)) throw new Error("That is not a sign-in code");
  return decodeURIComponent(trimmed);
};

/** Trades the code from the redirect for the refresh token the bot keeps */
export const exchangeAuthCode = async (options: {
  clientId: string;
  clientSecret: string;
  code: string;
  verifier: string;
}): Promise<string> => {
  const { refresh_token } = await exchangeToken({
    client_id: options.clientId,
    client_secret: options.clientSecret,
    code: options.code,
    code_verifier: options.verifier,
    redirect_uri: REDIRECT_URI,
    grant_type: "authorization_code",
  });
  if (!refresh_token) {
    throw new Error("Google did not return a refresh token, sign in again");
  }
  return refresh_token;
};

/**
 * Google sign-in from the terminal.
 * On a desktop the browser comes back to a local page automatically.
 * On a server the page doesn't open; the user copies the address from the
 * browser and pastes it, `askForPastedUrl` handles that.
 * Returns the refresh token the bot keeps.
 */
export const signInWithGoogle = async (options: {
  clientId: string;
  clientSecret: string;
  showUrl: (url: string) => void;
  askForPastedUrl: (abort: AbortSignal) => Promise<string>;
}): Promise<string> => {
  const request = createAuthRequest(options.clientId);

  const abort = new AbortController();
  const server = createServer();

  const fromBrowser = new Promise<string>((resolve) => {
    server.on("request", (incoming, response) => {
      const url = new URL(incoming.url ?? "/", REDIRECT_URI);
      const code = url.searchParams.get("code");
      if (!code || url.searchParams.get("state") !== request.state) {
        response.writeHead(400).end("Sign-in failed, try again.");
        return;
      }
      response
        .writeHead(200, { "Content-Type": "text/plain; charset=utf-8" })
        .end("Google Drive is connected. You can close this tab.");
      resolve(code);
    });
    // A busy port only disables the automatic way, pasting still works
    server.on("error", () => undefined);
    server.listen(PORT, "127.0.0.1");
  });

  options.showUrl(request.url);

  const fromPaste = options
    .askForPastedUrl(abort.signal)
    .then((pasted) => parseAuthResponse(pasted, request.state));

  try {
    const code = await Promise.race([fromBrowser, fromPaste]);
    return await exchangeAuthCode({
      clientId: options.clientId,
      clientSecret: options.clientSecret,
      code,
      verifier: request.verifier,
    });
  } finally {
    abort.abort();
    server.close();
  }
};
