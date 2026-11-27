/**
 * How each service is signed in to: the connectors, over the stores they use.
 * The stores are parameters, so the doctor can hand the same connectors
 * read-only ones. A new service is one entry here.
 */

import type { Connector } from "../accounts/accounts.js";
import { oauthConnector, type OAuthConnectorOptions } from "../accounts/oauth-connector.js";
import type { ServiceName } from "../services/names.js";
import { QobuzClient } from "../services/qobuz/index.js";
import { SpotifyClient } from "../services/spotify/client.js";
import { SPOTIFY_AUTHORIZE_URL, SPOTIFY_SCOPES, SPOTIFY_SIGN_IN_MONTHS, SPOTIFY_TOKEN_URL } from "../services/spotify/oauth-config.js";
import { SpotifyService } from "../services/spotify/service.js";
import { TidalClient } from "../services/tidal/client.js";
import { TIDAL_AUTHORIZE_URL, TIDAL_SCOPES, TIDAL_TOKEN_URL } from "../services/tidal/oauth-config.js";
import { TidalService } from "../services/tidal/service.js";
import type { TokenVault } from "../services/tokens.js";
import type { CredentialStore } from "./init.js";
import { qobuzConnector } from "./qobuz-connector.js";
import { DEFAULT_SIGN_IN_PORT } from "./sign-in-listener.js";
import type { TokenStore } from "./session.js";

/** What the connectors read and write. */
export interface ConnectorParts {
  /** Only the client id of the user's app is read from it. */
  clientId(service: ServiceName): string | undefined;
  /** The Qobuz bundle's credentials. */
  credentials: CredentialStore;
  /** Qobuz's session token. */
  tokens: TokenStore;
  /** An OAuth service's tokens. */
  vault(service: ServiceName): TokenVault;
  /** Drop an OAuth service's saved tokens. */
  dropTokens(service: ServiceName): void;
}

/** What is injected for the network and the clock (tests); the logger is the caller's. */
export interface ConnectorEnv {
  logger: { debug(message: string): void };
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/** Where a service's sign-in comes back to; registered with the user's app. */
export function redirectUri(service: ServiceName): string {
  return `http://127.0.0.1:${DEFAULT_SIGN_IN_PORT}/callback/${service}`;
}

export function buildConnectors(parts: ConnectorParts, env: ConnectorEnv): Connector[] {
  const { logger } = env;
  const network = {
    ...(env.fetchImpl !== undefined && { fetchImpl: env.fetchImpl }),
  };
  const oauth = (
    service: ServiceName,
    settings: Pick<OAuthConnectorOptions, "authorizeUrl" | "tokenUrl" | "scopes" | "lifetimeMs" | "load">,
  ): Connector =>
    oauthConnector({
      ...settings,
      ...network,
      ...(env.now !== undefined && { now: env.now }),
      service,
      redirectUri: redirectUri(service),
      clientId: () => parts.clientId(service),
      vault: parts.vault(service),
      dropTokens: () => parts.dropTokens(service),
    });
  return [
    qobuzConnector({
      newClient: () => new QobuzClient({ logger, ...(env.fetchImpl !== undefined && { fetchImpl: env.fetchImpl }) }),
      credentials: parts.credentials,
      tokens: parts.tokens,
      port: DEFAULT_SIGN_IN_PORT,
    }),
    oauth("tidal", {
      authorizeUrl: TIDAL_AUTHORIZE_URL,
      tokenUrl: TIDAL_TOKEN_URL,
      scopes: TIDAL_SCOPES,
      load: async (tokens) => {
        const service = new TidalService(new TidalClient({ tokens, logger, ...network }));
        await service.load();
        return service;
      },
    }),
    oauth("spotify", {
      authorizeUrl: SPOTIFY_AUTHORIZE_URL,
      tokenUrl: SPOTIFY_TOKEN_URL,
      scopes: SPOTIFY_SCOPES,
      lifetimeMs: SPOTIFY_SIGN_IN_MONTHS * 30 * 24 * 60 * 60 * 1000,
      load: async (tokens) => {
        const service = new SpotifyService(new SpotifyClient({ tokens, logger, ...network }));
        await service.load();
        return service;
      },
    }),
  ];
}
