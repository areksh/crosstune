/**
 * The doctor's accounts: resumed as a normal start resumes them, so a refresh
 * is saved by the same code, but nothing else is written. The account store,
 * Qobuz's token and credential stores are read-only; dropping an OAuth
 * service's tokens does nothing; its own hub, no wrapping, no change hook (a
 * normal start unflags jobs there).
 */

import { Accounts, type AccountStore } from "../accounts/accounts.js";
import { ServiceHub } from "../services/hub.js";
import type { CredentialStore } from "./init.js";
import type { TokenStore } from "./session.js";
import type { ConnectorParts } from "./connectors.js";
import type { Connector } from "../accounts/accounts.js";

/**
 * The store with its reads and none of its writes. Every method is listed, so
 * one added to the interface is a type error here, not a pass-through to a writer.
 */
export function readOnlyAccountStore(store: AccountStore): AccountStore {
  return {
    account: (service) => store.account(service),
    clientId: (service) => store.clientId(service),
    saveAccount: () => {},
    removeAccount: () => {},
    saveClientId: () => {},
  };
}

const readOnlyCredentials = (store: CredentialStore): CredentialStore => ({
  load: () => store.load(),
  save: () => {},
  clear: () => {},
});

const readOnlyTokens = (store: TokenStore): TokenStore => ({
  load: () => store.load(),
  save: () => {},
  clear: () => {},
});

export function doctorAccounts(deps: {
  store: AccountStore;
  credentials: CredentialStore;
  tokens: TokenStore;
  vault: ConnectorParts["vault"];
  connectors(parts: ConnectorParts): Connector[];
  signInWarnMs?: () => number;
}): Accounts {
  return new Accounts({
    hub: new ServiceHub(),
    store: readOnlyAccountStore(deps.store),
    connectors: deps.connectors({
      clientId: (service) => deps.store.clientId(service),
      credentials: readOnlyCredentials(deps.credentials),
      tokens: readOnlyTokens(deps.tokens),
      vault: deps.vault, // a refreshed token is saved, as a normal start saves it
      dropTokens: () => {},
    }),
    wrap: (service) => service,
    onChange: () => {},
    ...(deps.signInWarnMs !== undefined && { signInWarnMs: deps.signInWarnMs }),
  });
}
