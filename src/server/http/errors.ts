/** Error with an HTTP status that route handlers turn into a JSON response. Safe to import anywhere. */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    /** Per-field messages for form validation errors. */
    public readonly fields?: Record<string, string>,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export const badRequest = (message: string, fields?: Record<string, string>) => new HttpError(400, "bad_request", message, fields);
export const unauthorized = (message = "Please sign in.") => new HttpError(401, "unauthorized", message);
export const forbidden = (message = "You do not have access to this.") => new HttpError(403, "forbidden", message);
export const notFound = (message = "Not found.") => new HttpError(404, "not_found", message);
export const conflict = (message: string) => new HttpError(409, "conflict", message);
export const gone = (message: string) => new HttpError(410, "gone", message);
export const tooLarge = (message: string) => new HttpError(413, "too_large", message);
export const unprocessable = (message: string, fields?: Record<string, string>) => new HttpError(422, "unprocessable", message, fields);
export const tooManyRequests = (retryAfterSeconds: number) =>
  Object.assign(new HttpError(429, "rate_limited", "Too many requests. Please wait a moment and try again."), { retryAfterSeconds });
export const serviceUnavailable = (message: string) => new HttpError(503, "unavailable", message);
