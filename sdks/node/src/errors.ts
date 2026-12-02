/** Errors thrown by the client. API errors carry the status, Lanewise's error code and message,
 * and the Lanewise-Request-Id to look the call up in Settings › Developers. */

export class LanewiseError extends Error {
  override name = "LanewiseError";
}

/** The API couldn't be reached (DNS, refused connection, timeout). */
export class APIConnectionError extends LanewiseError {
  override name = "APIConnectionError";
}

/** The API answered with a 4xx or 5xx status. */
export class APIStatusError extends LanewiseError {
  override name = "APIStatusError";
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly requestId: string,
    readonly body: unknown,
  ) {
    super(`${status} ${code}: ${message}${requestId ? ` (request ${requestId})` : ""}`);
    this.detail = message;
  }
  /** The API's own message, without the status prefix. */
  readonly detail: string;
}

export class BadRequestError extends APIStatusError {
  override name = "BadRequestError";
}
export class AuthenticationError extends APIStatusError {
  override name = "AuthenticationError";
}
export class PaymentRequiredError extends APIStatusError {
  override name = "PaymentRequiredError";
}
export class PermissionDeniedError extends APIStatusError {
  override name = "PermissionDeniedError";
}
export class NotFoundError extends APIStatusError {
  override name = "NotFoundError";
}
export class ConflictError extends APIStatusError {
  override name = "ConflictError";
}
export class ValidationError extends APIStatusError {
  override name = "ValidationError";
}
export class RateLimitError extends APIStatusError {
  override name = "RateLimitError";
}
export class InternalServerError extends APIStatusError {
  override name = "InternalServerError";
}

const BY_STATUS: Record<number, typeof APIStatusError> = {
  400: BadRequestError,
  401: AuthenticationError,
  402: PaymentRequiredError,
  403: PermissionDeniedError,
  404: NotFoundError,
  409: ConflictError,
  422: ValidationError,
  429: RateLimitError,
};

export async function errorFor(res: Response): Promise<APIStatusError> {
  const text = await res.text();
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    // not JSON: keep the text
  }
  let code = "http_error";
  let message = res.statusText || "error";
  if (data && typeof data === "object") {
    const { error, detail } = data as { error?: { code?: string; message?: string }; detail?: unknown };
    if (error && typeof error === "object") {
      code = String(error.code ?? code);
      message = String(error.message ?? message);
    } else if (typeof detail === "string") {
      message = detail;
    } else if (Array.isArray(detail)) {
      code = "validation_error";
      message = detail
        .map((d: { loc?: unknown[]; msg?: string }) => `${(d.loc ?? []).join(".")}: ${d.msg ?? ""}`)
        .join("; ");
    }
  }
  const Cls = BY_STATUS[res.status] ?? (res.status >= 500 ? InternalServerError : APIStatusError);
  return new Cls(message, res.status, code, res.headers.get("Lanewise-Request-Id") ?? "", data);
}
