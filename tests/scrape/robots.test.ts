import { describe, expect, it } from "vitest";
import { parseRobots } from "@/server/scrape/robots";

describe("parseRobots", () => {
  it("applies only the rules of the * group", () => {
    const robots = parseRobots("User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /private/\n");
    expect(robots.isAllowed("/")).toBe(true);
    expect(robots.isAllowed("/services/")).toBe(true);
    expect(robots.isAllowed("/private/")).toBe(false);
    expect(robots.isAllowed("/private/report.html")).toBe(false);
  });

  it("shares rules between consecutive user-agent lines of one group", () => {
    const robots = parseRobots("User-agent: Bingbot\nUser-agent: *\nDisallow: /tmp\n");
    expect(robots.isAllowed("/tmp/file")).toBe(false);
  });

  it("lets the longest match win and Allow win a tie", () => {
    const robots = parseRobots("User-agent: *\nDisallow: /wp-admin/\nAllow: /wp-admin/admin-ajax.php\nDisallow: /page\nAllow: /page\n");
    expect(robots.isAllowed("/wp-admin/options.php")).toBe(false);
    expect(robots.isAllowed("/wp-admin/admin-ajax.php")).toBe(true);
    expect(robots.isAllowed("/page")).toBe(true);
  });

  it("supports * wildcards and the $ end anchor", () => {
    const robots = parseRobots("User-agent: *\nDisallow: /*.pdf$\nDisallow: /*?replytocom=\n");
    expect(robots.isAllowed("/files/brochure.pdf")).toBe(false);
    expect(robots.isAllowed("/files/brochure.pdf.html")).toBe(true);
    expect(robots.isAllowed("/blog/post/?replytocom=12")).toBe(false);
    expect(robots.isAllowed("/blog/post/")).toBe(true);
  });

  it("treats an empty Disallow, comments, junk and an empty file as allowing everything", () => {
    expect(parseRobots("User-agent: *\nDisallow:\n").isAllowed("/anything")).toBe(true);
    expect(parseRobots("# nothing here\n\n<html>404</html>").isAllowed("/x")).toBe(true);
    expect(parseRobots("").isAllowed("/")).toBe(true);
  });

  it("does not treat regular-expression characters in paths as patterns", () => {
    const robots = parseRobots("User-agent: *\nDisallow: /a.b(c)\n");
    expect(robots.isAllowed("/a.b(c)/x")).toBe(false);
    expect(robots.isAllowed("/aXb(c)")).toBe(true);
  });
});
