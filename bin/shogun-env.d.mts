export const LOGINS: readonly string[];
export function parseEnv(text: string): { vars: Array<[string, string]>; errors: string[] };
export function readEnvFile(file: string, reserved?: readonly string[]): { vars: Record<string, string>; ignored: string[]; logins: string[] };
export function modeRefusal(file: string): string | null;
