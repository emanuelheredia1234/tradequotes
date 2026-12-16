import net from "node:net";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { closeDb, getDb, schema } from "@/server/db/client";
import { PermanentJobError } from "@/server/jobs/queue";
import { deliverEmail, queueEmail } from "@/server/email/send";
import { suppressionFor } from "@/server/email/unsubscribe";
import { outgoing, resetEmailTables, setEnv } from "./fixtures";

interface TestServer {
  url: string;
  /** Raw messages received after DATA. */
  messages: string[];
  close(): Promise<void>;
}

/**
 * A just-enough SMTP server on a local port: it speaks the handful of commands
 * a delivery needs and answers RCPT TO with whatever reply the test wants.
 */
async function smtpServer(rcptReply = "250 2.1.5 OK"): Promise<TestServer> {
  const messages: string[] = [];
  const server = net.createServer((socket) => {
    let buffer = "";
    let receiving = false;
    const reply = (line: string) => socket.write(line + "\r\n");
    reply("220 test.local ESMTP");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        if (receiving) {
          const end = buffer.indexOf("\r\n.\r\n");
          if (end === -1) return;
          messages.push(buffer.slice(0, end));
          buffer = buffer.slice(end + 5);
          receiving = false;
          reply("250 2.0.0 Accepted");
          continue;
        }
        const newline = buffer.indexOf("\r\n");
        if (newline === -1) return;
        const command = buffer.slice(0, newline).slice(0, 4).toUpperCase();
        buffer = buffer.slice(newline + 2);
        if (command === "EHLO") socket.write("250-test.local\r\n250 8BITMIME\r\n");
        else if (command === "RCPT") reply(rcptReply);
        else if (command === "DATA") {
          reply("354 End data with <CR><LF>.<CR><LF>");
          receiving = true;
        } else if (command === "QUIT") {
          reply("221 Bye");
          socket.end();
        } else reply("250 OK");
      }
    });
    socket.on("error", () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  return { url: `smtp://127.0.0.1:${port}`, messages, close: () => new Promise((resolve) => server.close(() => resolve())) };
}

let server: TestServer | null = null;

async function start(rcptReply?: string): Promise<TestServer> {
  server = await smtpServer(rcptReply);
  setEnv({ SMTP_URL: server.url, EMAIL_FROM: "TradeQuotes <quotes@mail.example.com>" });
  return server;
}

async function queued(): Promise<string> {
  const id = await queueEmail(
    outgoing({
      rendered: { subject: "Your estimate", preheader: "", html: "<p>Hello from HTML</p>", text: "Hello from text" },
      headers: { "List-Unsubscribe": "<https://example.com/u/x>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
      attachments: [{ filename: "visit.ics", contentType: "text/calendar", contentBase64: Buffer.from("BEGIN:VCALENDAR").toString("base64") }],
    }),
  );
  if (!id) throw new Error("expected the email to be queued");
  return id;
}

beforeEach(resetEmailTables);

afterEach(async () => {
  await server?.close();
  server = null;
  setEnv({ SMTP_URL: undefined, EMAIL_FROM: undefined });
});

afterAll(async () => {
  await closeDb();
});

describe("delivery through SMTP", () => {
  it("sends both parts, the reply address, the unsubscribe headers and the attachment", async () => {
    const { messages } = await start();
    const id = await queued();
    expect(await deliverEmail(id)).toEqual({ status: "sent" });

    expect(messages).toHaveLength(1);
    const [message] = messages;
    expect(message).toMatch(/^From: Summit Ridge Roofing <quotes@mail\.example\.com>$/m);
    expect(message).toMatch(/^To: dana@example\.com$/m);
    expect(message).toMatch(/^Reply-To: maria@summitridge\.example$/m);
    expect(message).toMatch(/^Subject: Your estimate$/m);
    expect(message).toMatch(/^List-Unsubscribe: <https:\/\/example\.com\/u\/x>$/m);
    expect(message).toMatch(/^List-Unsubscribe-Post: List-Unsubscribe=One-Click$/m);
    expect(message).toContain("Hello from text");
    expect(message).toContain("<p>Hello from HTML</p>");
    expect(message).toMatch(/Content-Type: text\/calendar; name=visit\.ics/);

    const db = await getDb();
    const [row] = await db.select().from(schema.emails).where(eq(schema.emails.id, id));
    expect(row).toMatchObject({ status: "sent", provider: "smtp" });
    expect(row.providerId).toMatch(/^<.+@mail\.example\.com>$/);
  });

  it("gives up at once when the server rejects the mailbox for good", async () => {
    await start("550 5.1.1 <dana@example.com>: Recipient address rejected: User unknown");
    const error = await deliverEmail(await queued()).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(PermanentJobError);
    expect((error as Error).message).toMatch(/^SMTP delivery failed: /);
    expect((error as Error).message).not.toContain("dana@example.com");
  });

  it("blocks a mailbox that does not exist for every business, so it is not mailed again", async () => {
    await start("550 5.1.1 <dana@example.com>: Recipient address rejected: User unknown");
    await deliverEmail(await queued()).catch(() => undefined);
    expect(await suppressionFor("biz_other", "dana@example.com")).toBe("bounce");

    // A later email to the dead address is skipped without contacting the server again.
    const next = await queued();
    expect(await deliverEmail(next)).toEqual({ status: "skipped" });
  });

  it.each(["550 5.7.1 Relaying denied", "554 5.7.0 Sender not allowed", "550 Mailbox unavailable"])(
    "does not blame the customer's address for %j",
    async (reply) => {
      await start(reply);
      const error = await deliverEmail(await queued()).catch((err: unknown) => err);
      expect(error).toBeInstanceOf(PermanentJobError);
      expect(await suppressionFor(null, "dana@example.com")).toBeNull();
    },
  );

  it("lets the queue retry a temporary rejection", async () => {
    await start("451 4.7.1 Greylisted, try again later");
    const error = await deliverEmail(await queued()).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(PermanentJobError);
    expect(await suppressionFor(null, "dana@example.com")).toBeNull();
  });

  it("lets the queue retry when the server is down", async () => {
    const { url, close } = await smtpServer();
    await close();
    setEnv({ SMTP_URL: url });
    const error = await deliverEmail(await queued()).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(PermanentJobError);
  });
});
