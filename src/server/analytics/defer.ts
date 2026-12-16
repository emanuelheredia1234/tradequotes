import "server-only";
import { after } from "next/server";
import { logger } from "../log";
import { rootMessage } from "./events";

const log = logger("analytics");

/**
 * Runs analytics work once the response has been sent, so a visitor never
 * waits for a database write. The app is one long-lived Node process, where
 * `after` callbacks run to completion in that same process. A failure is
 * logged and goes no further: there is no response left to fail.
 */
export function afterResponse(name: string, task: () => Promise<void>): void {
  after(async () => {
    try {
      await task();
    } catch (err) {
      log.warn(`${name} failed`, { error: rootMessage(err) });
    }
  });
}
