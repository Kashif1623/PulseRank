#!/usr/bin/env bun
/**
 * Creates a NEW dedicated agent wallet for the heartbeat runner and saves its key to .env as AGENT_PRIVATE_KEY.
 * The key is never printed unless you pass --show-key (use that once to back it up in a password manager).
 *
 *   bun run runner:setup                 # creates the wallet, writes .env, prints the address to fund
 *   bun run runner:setup --show-key      # also prints the key once, for backup
 *   bun run runner:setup --env other.env # use a different env file
 *
 * It refuses to touch an existing AGENT_PRIVATE_KEY and checks that the env file is git-ignored.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const args = process.argv.slice(2);
const envIdx = args.indexOf("--env");
const envFile = envIdx >= 0 && args[envIdx + 1] ? args[envIdx + 1] : ".env";
const showKey = args.includes("--show-key");

const existing = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
if (/^\s*AGENT_PRIVATE_KEY\s*=\s*\S+/m.test(existing)) {
  console.error(`${envFile} already has an AGENT_PRIVATE_KEY. Not touching it. Remove that line yourself if you really want a new wallet.`);
  process.exit(1);
}

const gitignore = existsSync(".gitignore") ? readFileSync(".gitignore", "utf8") : "";
if (envFile === ".env" && !/^\.env\s*$/m.test(gitignore)) {
  console.error(".env is not listed in .gitignore, so a key saved there could be committed. Add `.env` to .gitignore first.");
  process.exit(1);
}

const key = generatePrivateKey();
const account = privateKeyToAccount(key);
appendFileSync(envFile, `${existing && !existing.endsWith("\n") ? "\n" : ""}AGENT_PRIVATE_KEY=${key}\n`);

console.log(`New agent wallet created and saved to ${envFile}.`);
console.log(`\n  Address to fund:  ${account.address}\n`);
if (showKey) console.log(`  Private key (back it up now, it will not be shown again):\n  ${key}\n`);
else console.log(`The private key was NOT printed. Open ${envFile} yourself and copy AGENT_PRIVATE_KEY into a password manager as a backup.\n`);
console.log("Next steps:");
console.log("  1. Send a little USDC to that address (it pays gas, and covers a stream if the agent also funds one).");
console.log("  2. In the app, connect this wallet and register it in the Agent tab.");
console.log("  3. A funder proposes a stream to this address (try the 'Quick demo' preset).");
console.log("  4. bun run runner --dry-run     # check what it would do");
console.log("  5. bun run runner --auto-accept --auto-settle");
console.log("\nKeep this wallet small. Anyone with the key controls what is in it.");
