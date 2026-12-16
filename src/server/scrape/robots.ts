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
  /** The pattern split at `*`: each piece is matched literally, in order. */
  pieces: string[];
  /** A trailing `$`: the last piece must end the path. */
  anchored: boolean;
}

const MAX_RULES = 500;

export const allowEverything: RobotsRules = { isAllowed: () => true };

function compile(allow: boolean, path: string): Rule {
  const anchored = path.endsWith("$");
  return { allow, length: path.length, pieces: (anchored ? path.slice(0, -1) : path).split("*"), anchored };
}

/**
 * Glob matching without a regular expression: a pattern such as `/*a*a*a*a*a*b` compiled to
 * `.*` groups backtracks exponentially on a long path, and robots.txt is written by the site.
 * With `*` as the only wildcard, taking the leftmost occurrence of each piece is always
 * correct, so this is a handful of `indexOf` calls.
 */
function matches(rule: Rule, path: string): boolean {
  const { pieces, anchored } = rule;
  const first = pieces[0]!;
  if (!path.startsWith(first)) return false;
  if (pieces.length === 1) return !anchored || path.length === first.length;
  let at = first.length;
  const last = pieces.length - 1;
  for (let i = 1; i < last; i++) {
    const found = path.indexOf(pieces[i]!, at);
    if (found === -1) return false;
    at = found + pieces[i]!.length;
  }
  const tail = pieces[last]!;
  if (anchored) return path.length - tail.length >= at && path.endsWith(tail);
  return path.indexOf(tail, at) !== -1;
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
    rules.push(compile(key === "allow", value));
  }

  if (rules.length === 0) return allowEverything;
  return {
    isAllowed(pathAndQuery: string): boolean {
      let best: Rule | null = null;
      for (const rule of rules) {
        if (!matches(rule, pathAndQuery)) continue;
        if (!best || rule.length > best.length || (rule.length === best.length && rule.allow)) best = rule;
      }
      return best?.allow ?? true;
    },
  };
}
