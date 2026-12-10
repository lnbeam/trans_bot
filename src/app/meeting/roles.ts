import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { getHome } from "../config";

/** guildId -> userId -> role, set with /role and used in documents */
type RolesFile = Record<string, Record<string, string>>;

const path = () => join(getHome(), "roles.json");

const read = (): RolesFile =>
  existsSync(path())
    ? (JSON.parse(readFileSync(path(), "utf8")) as RolesFile)
    : {};

const write = (roles: RolesFile) => {
  mkdirSync(getHome(), { recursive: true });
  writeFileSync(path(), `${JSON.stringify(roles, null, 2)}\n`);
};

export const getRoles = (guildId: string): Record<string, string> =>
  read()[guildId] ?? {};

export const getRole = (guildId: string, userId: string): string | undefined =>
  getRoles(guildId)[userId];

export const setRole = (guildId: string, userId: string, role: string) => {
  const roles = read();
  roles[guildId] = { ...roles[guildId], [userId]: role };
  write(roles);
};

export const removeRole = (guildId: string, userId: string) => {
  const roles = read();
  if (!roles[guildId]) return;
  delete roles[guildId][userId];
  write(roles);
};
