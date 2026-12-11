import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execute = promisify(execFile);

export class NordVPNError extends Error {}

// The NordVPN check for the agent's web searches (public-web.ts) and the
// Browser proxy (browser-proxy.ts); provider requests go through key-gate,
// which checks NordVPN itself. A fresh status check is required for every
// outbound request. This is not a network kill switch: OS routing must protect
// a request after the check passes. The check is on unless the operator sets
// RELAY_VPN_CHECK=off.
export async function requireNordVPN(): Promise<void> {
  if (process.env.RELAY_VPN_CHECK === "off") return;
  let stdout: string;
  try {
    ({ stdout } = await execute("nordvpn", ["status"], {
      timeout: 5000, maxBuffer: 64 * 1024,
      env: { ...process.env, LC_ALL: "C", TERM: "dumb" },
    }));
  } catch {
    throw new NordVPNError("Cannot verify NordVPN in WSL. Check that NordVPN is running and connected, then retry. No API request was sent.");
  }
  const status = stdout.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").replace(/\r/g, "\n");
  if (!/^\s*Status:\s*Connected\s*$/m.test(status))
    throw new NordVPNError("NordVPN is not connected in WSL. Connect NordVPN, then retry. No API request was sent.");
}
