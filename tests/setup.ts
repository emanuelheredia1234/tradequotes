// Tests run against an in-memory embedded database and never touch real services.
Object.assign(process.env, { NODE_ENV: "test" });
delete process.env.DATABASE_URL;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.AI_INTEGRATIONS_ANTHROPIC_API_KEY;
delete process.env.UPLOAD_POST_API_KEY;
delete process.env.RESEND_API_KEY;
delete process.env.SMTP_URL;
process.env.WORKER_MODE = "off";
process.env.APP_URL = "http://localhost:5000";
process.env.APP_SECRET = "test-secret-test-secret-test-secret";
