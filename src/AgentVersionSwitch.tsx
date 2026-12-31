/** Agent screen: V2.3 (default, unchanged) or V3 test networks. See VersionSwitch. */
import { useEffect, type ReactNode } from "react";
import { VersionSwitch } from "./VersionSwitch";
import { V3AgentPanel } from "./v3/V3AgentPanel";
import { V3_ENTRY } from "./V3TryBanner";

/**
 * `startOnV3` is set when the visitor came from "Try V3 on testnet": the V3 tab opens on Arc Testnet with the
 * register form open. `onStarted` lets the app forget it, so coming back to this tab later opens V2.3 as usual.
 */
export function AgentVersionSwitch({ v2, startOnV3, onStarted }: { v2: ReactNode; startOnV3?: boolean; onStarted?: () => void }) {
  useEffect(() => { if (startOnV3) onStarted?.(); }, [startOnV3, onStarted]);
  return <VersionSwitch v2={v2} v3={<V3AgentPanel entry={startOnV3 ? V3_ENTRY : undefined} />} initial={startOnV3 ? "v3" : "v2"} />;
}
