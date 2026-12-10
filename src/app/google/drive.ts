import { randomUUID } from "crypto";
import type { GoogleConfig } from "../config";

/** Full Drive access, so documents can go to any folder the user picks */
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const FILES_URL = "https://www.googleapis.com/drive/v3/files";
const UPLOAD_URL = "https://www.googleapis.com/upload/drive/v3/files";

export const GOOGLE_DOC = "application/vnd.google-apps.document";
export const GOOGLE_SHEET = "application/vnd.google-apps.spreadsheet";
const FOLDER = "application/vnd.google-apps.folder";

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  webViewLink?: string;
}

/** Accepts a folder link, an id, or "root" (top of My Drive) */
export const parseFolderId = (input: string): string => {
  const trimmed = input.trim();
  const fromPath = /\/folders\/([\w-]+)/.exec(trimmed);
  if (fromPath) return fromPath[1];
  const fromQuery = /[?&]id=([\w-]+)/.exec(trimmed);
  if (fromQuery) return fromQuery[1];
  if (/^[\w-]+$/.test(trimmed)) return trimmed;
  throw new Error(`Not a Google Drive folder link or id: ${input}`);
};

export const exchangeToken = async (
  params: Record<string, string>,
): Promise<{ access_token: string; refresh_token?: string }> => {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
  });
  const body = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    error?: string;
    error_description?: string;
  };
  if (!response.ok || !body.access_token) {
    throw new Error(
      `Google sign-in failed: ${body.error_description ?? body.error ?? response.status}`,
    );
  }
  return { access_token: body.access_token, refresh_token: body.refresh_token };
};

/** Small Drive v3 client on top of fetch: folders and converted uploads */
export class Drive {
  private accessToken?: { value: string; expires: number };

  constructor(
    private readonly config: Required<Omit<GoogleConfig, "folderId">>,
  ) {}

  static fromConfig(google: GoogleConfig): Drive {
    const { clientId, clientSecret, refreshToken } = google;
    if (!clientId || !clientSecret || !refreshToken) {
      throw new Error(
        "Google Drive is not connected. Run: trans-bot google login (or /snitch google-login in Discord)",
      );
    }
    return new Drive({ clientId, clientSecret, refreshToken });
  }

  private async token(): Promise<string> {
    if (this.accessToken && this.accessToken.expires > Date.now()) {
      return this.accessToken.value;
    }
    const { access_token } = await exchangeToken({
      client_id: this.config.clientId,
      client_secret: this.config.clientSecret,
      refresh_token: this.config.refreshToken,
      grant_type: "refresh_token",
    });
    // Access tokens live an hour; refresh a bit earlier
    this.accessToken = { value: access_token, expires: Date.now() + 50 * 60e3 };
    return access_token;
  }

  private async request<T>(url: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${await this.token()}`);
    const response = await fetch(url, { ...init, headers });
    if (!response.ok) {
      throw new Error(
        `Google Drive error ${response.status}: ${await response.text()}`,
      );
    }
    return (await response.json()) as T;
  }

  getFile(id: string): Promise<DriveFile> {
    const url = new URL(`${FILES_URL}/${encodeURIComponent(id)}`);
    url.searchParams.set("fields", "id,name,mimeType,webViewLink");
    url.searchParams.set("supportsAllDrives", "true");
    return this.request<DriveFile>(url.toString());
  }

  /** The Google account the bot is signed in with */
  async getAccount(): Promise<{ name?: string; email?: string }> {
    const url = new URL("https://www.googleapis.com/drive/v3/about");
    url.searchParams.set("fields", "user(displayName,emailAddress)");
    const { user } = await this.request<{
      user?: { displayName?: string; emailAddress?: string };
    }>(url.toString());
    return { name: user?.displayName, email: user?.emailAddress };
  }

  createFolder(name: string, parentId: string): Promise<DriveFile> {
    const url = new URL(FILES_URL);
    url.searchParams.set("fields", "id,name,mimeType,webViewLink");
    url.searchParams.set("supportsAllDrives", "true");
    return this.request<DriveFile>(url.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, mimeType: FOLDER, parents: [parentId] }),
    });
  }

  /**
   * Uploads content. With `convertTo` Drive converts it: HTML → Google Doc,
   * CSV → Google Sheet. Without it the file is stored as is.
   */
  upload(options: {
    name: string;
    parentId: string;
    content: string;
    contentType: string;
    convertTo?: string;
  }): Promise<DriveFile> {
    const boundary = `trans-bot-${randomUUID()}`;
    const metadata = {
      name: options.name,
      parents: [options.parentId],
      ...(options.convertTo ? { mimeType: options.convertTo } : {}),
    };
    const body = [
      `--${boundary}`,
      "Content-Type: application/json; charset=UTF-8",
      "",
      JSON.stringify(metadata),
      `--${boundary}`,
      `Content-Type: ${options.contentType}; charset=UTF-8`,
      "",
      options.content,
      `--${boundary}--`,
      "",
    ].join("\r\n");
    const url = new URL(UPLOAD_URL);
    url.searchParams.set("uploadType", "multipart");
    url.searchParams.set("fields", "id,name,mimeType,webViewLink");
    url.searchParams.set("supportsAllDrives", "true");
    return this.request<DriveFile>(url.toString(), {
      method: "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body,
    });
  }
}
