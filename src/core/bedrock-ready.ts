import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exec } from "../adapters/exec.ts";

export interface BedrockAccess { profile: string; region: string }

/** A profile check followed by one minimal model invocation. No credentials enter the config or a run's shell. */
export async function bedrockReady(aws: BedrockAccess, model: string): Promise<string | null> {
  const profile = await exec("aws", ["sts", "get-caller-identity", "--profile", aws.profile, "--region", aws.region, "--output", "json"], undefined, 15_000);
  if (profile.code !== 0) return /ENOENT|not found/i.test(profile.stderr) ? "AWS CLI is not installed" : `AWS profile ${aws.profile} does not resolve (check aws sts get-caller-identity --profile ${aws.profile})`;
  const dir = mkdtempSync(join(tmpdir(), "shogun-bedrock-"));
  try {
    const body = JSON.stringify({ anthropic_version: "bedrock-2023-05-31", max_tokens: 1, messages: [{ role: "user", content: "Reply ok" }] });
    const test = await exec("aws", ["bedrock-runtime", "invoke-model", "--profile", aws.profile, "--region", aws.region, "--model-id", model, "--content-type", "application/json", "--accept", "application/json", "--cli-binary-format", "raw-in-base64-out", "--body", body, join(dir, "response.json")], undefined, 30_000);
    return test.code === 0 ? null : `Bedrock model ${model} did not answer in ${aws.region} (${test.stderr.trim().split("\n")[0]?.slice(0, 160) || "invocation failed"})`;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
