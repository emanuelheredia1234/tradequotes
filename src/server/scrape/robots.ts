import "server-only";

/**
 * robots.txt for the generic user agent ("*"), with the matching rules search engines use
 * (RFC 9309): the longest matching pattern wins, Allow wins a tie, `*` matches any run of
 * characters and a trailing `$` anchors the end of the path.
 */

export interface RobotsRules {
  isAllowed(pathAndQuery: string): boolean;
}

interface Rule {
  allow: boolean;
  /** Pattern length, which decides precedence. */
  length: number;
  pattern: RegExp;
}

const MAX_RULES = 500;

export const allowEverything: RobotsRules = { isAllowed: () => true };

function compile(path: string): RegExp {
  const anchored = path.endsWith("$");
  const body = (anchored ? path.slice(0, -1) : path)
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${body}${anchored ? "$" : ""}`);
}

export function parseRobots(text: string): RobotsRules {
  const rules: Rule[] = [];
  // Consecutive user-agent lines share one group; a rule line closes the list of agents.
  let agents: string[] = [];
  let collectingAgents = false;

  for (const rawLine of text.slice(0, 512 * 1024).split(/\r\n|\r|\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    const colon = line.indexOf(":");
    if (colon < 1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (key === "user-agent") {
      if (!collectingAgents) agents = [];
      agents.push(value.toLowerCase());
      collectingAgents = true;
      continue;
    }
    collectingAgents = false;
    if ((key !== "allow" && key !== "disallow") || !agents.includes("*")) continue;
    // An empty Disallow means "nothing is disallowed"; it adds no rule.
    if (!value || !value.startsWith("/") || rules.length >= MAX_RULES) continue;
    rules.push({ allow: key === "allow", length: value.length, pattern: compile(value) });
  }

  if (rules.length === 0) return allowEverything;
  return {
    isAllowed(pathAndQuery: string): boolean {
      let best: Rule | null = null;
      for (const rule of rules) {
        if (!rule.pattern.test(pathAndQuery)) continue;
        if (!best || rule.length > best.length || (rule.length === best.length && rule.allow)) best = rule;
      }
      return best?.allow ?? true;
    },
  };
}
