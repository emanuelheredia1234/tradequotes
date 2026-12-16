import "server-only";
import { socialConfig } from "../env";
import { createSimulatedClient } from "./simulated";
import type { SocialClient } from "./types";
import { createUploadPostClient } from "./upload-post";

/**
 * One client per process, kept on globalThis: the live client's circuit
 * breaker and rate-limit gate only protect the shared API key if every caller
 * (routes, job worker, hot-reloaded modules) goes through the same instance.
 */
const globalKey = Symbol.for("tradequotes.social.client");
interface ClientState {
  client: SocialClient | null;
  /** API key and base URL the live client was built with, so a changed configuration rebuilds it. */
  signature: string | null;
  injected: SocialClient | null;
}
type G = typeof globalThis & { [globalKey]?: ClientState };
const state: ClientState = ((globalThis as G)[globalKey] ??= { client: null, signature: null, injected: null });

/** The publishing client: live when an API key is configured, simulated otherwise. */
export function socialClient(): SocialClient {
  if (state.injected) return state.injected;
  const config = socialConfig();
  const signature = config.live && config.apiKey ? `${config.baseUrl}\n${config.apiKey}` : "simulated";
  if (!state.client || state.signature !== signature) {
    state.client = config.live && config.apiKey ? createUploadPostClient({ apiKey: config.apiKey, baseUrl: config.baseUrl }) : createSimulatedClient();
    state.signature = signature;
  }
  return state.client;
}

/** Test hook: replaces the client until called again with null. */
export function setSocialClient(client: SocialClient | null): void {
  state.injected = client;
  state.client = null;
  state.signature = null;
}
