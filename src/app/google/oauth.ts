import { createHash, randomBytes } from "crypto";
import { createServer } from "http";
import { DRIVE_SCOPE, exchangeToken } from "./drive";

const PORT = 53682;
const REDIRECT_URI = `http://127.0.0.1:${PORT}`;

const base64url = (buffer: Buffer) =>
  buffer
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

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
 * Google sign-in for a Desktop OAuth client (loopback redirect + PKCE).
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
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  const state = base64url(randomBytes(16));

  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.searchParams.set("client_id", options.clientId);
  authUrl.searchParams.set("redirect_uri", REDIRECT_URI);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", DRIVE_SCOPE);
  // offline + consent: Google returns a refresh token every time
  authUrl.searchParams.set("access_type", "offline");
  authUrl.searchParams.set("prompt", "consent");
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("state", state);

  const abort = new AbortController();
  const server = createServer();

  const fromBrowser = new Promise<string>((resolve) => {
    server.on("request", (request, response) => {
      const url = new URL(request.url ?? "/", REDIRECT_URI);
      const code = url.searchParams.get("code");
      if (!code || url.searchParams.get("state") !== state) {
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

  options.showUrl(authUrl.toString());

  const fromPaste = options.askForPastedUrl(abort.signal).then((pasted) => {
    const code = codeFromRedirect(pasted);
    if (!code) throw new Error("That address has no ?code=... in it");
    return code;
  });

  try {
    const code = await Promise.race([fromBrowser, fromPaste]);
    const { refresh_token } = await exchangeToken({
      client_id: options.clientId,
      client_secret: options.clientSecret,
      code,
      code_verifier: verifier,
      redirect_uri: REDIRECT_URI,
      grant_type: "authorization_code",
    });
    if (!refresh_token) {
      throw new Error(
        "Google did not return a refresh token, run the login again",
      );
    }
    return refresh_token;
  } finally {
    abort.abort();
    server.close();
  }
};
