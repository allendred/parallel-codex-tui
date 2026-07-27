export const CODEX_DEVICE_AUTH_URL = "https://auth.openai.com/codex/device";

export type CodexAuthState =
  | "unavailable"
  | "signed-out"
  | "starting"
  | "waiting"
  | "signed-in"
  | "failed";

export interface CodexAuthSnapshot {
  state: CodexAuthState;
  method: string | null;
  verificationUrl: string | null;
  userCode: string | null;
  expiresAt: string | null;
  message: string | null;
}
