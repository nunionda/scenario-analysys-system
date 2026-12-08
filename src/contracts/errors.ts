export type EngineErrorCode =
  | "INVALID_INPUT"
  | "UNAUTHORIZED"
  | "UNSUPPORTED_FORMAT"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "PAYLOAD_TOO_LARGE"
  | "NOT_FOUND"
  | "IDEMPOTENCY_CONFLICT"
  | "PARSE_FAILED"
  | "ENGINE_UNAVAILABLE"
  | "ANALYSIS_TIMEOUT";

export const ENGINE_ERROR_HTTP_STATUS: Record<EngineErrorCode, number> = {
  INVALID_INPUT: 400,
  UNAUTHORIZED: 401,
  UNSUPPORTED_FORMAT: 400,
  NOT_FOUND: 404,
  IDEMPOTENCY_CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  PARSE_FAILED: 422,
  ENGINE_UNAVAILABLE: 502,
  ANALYSIS_TIMEOUT: 504,
};

export class EngineError extends Error {
  public readonly code: EngineErrorCode;
  public readonly statusCode: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: EngineErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "EngineError";
    this.code = code;
    this.statusCode = ENGINE_ERROR_HTTP_STATUS[code];
    this.details = details;
  }
}

export function isEngineError(error: unknown): error is EngineError {
  return error instanceof EngineError;
}
