export function parseEnv(text: string): { vars: Array<[string, string]>; errors: string[] };
export function readEnvFile(file: string, reserved?: readonly string[]): { vars: Record<string, string>; ignored: string[] };
export function modeRefusal(file: string): string | null;
