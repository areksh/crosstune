import { homedir } from "node:os";
import { join } from "node:path";

/** crosstune's config directory, honouring `XDG_CONFIG_HOME`. */
export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  const configHome =
    env["XDG_CONFIG_HOME"] && env["XDG_CONFIG_HOME"].length > 0 ? env["XDG_CONFIG_HOME"] : join(homedir(), ".config");
  return join(configHome, "crosstune");
}

/** crosstune's cache directory (answers that can be fetched again), honouring `XDG_CACHE_HOME`. */
export function cacheDir(env: NodeJS.ProcessEnv = process.env): string {
  const cacheHome =
    env["XDG_CACHE_HOME"] && env["XDG_CACHE_HOME"].length > 0 ? env["XDG_CACHE_HOME"] : join(homedir(), ".cache");
  return join(cacheHome, "crosstune");
}
