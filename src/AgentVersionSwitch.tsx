/** Agent screen: V2.3 (default, unchanged) or V3 test networks. See VersionSwitch. */
import { useEffect, type ReactNode } from "react";
import { VersionSwitch } from "./VersionSwitch";
import { V3AgentPanel } from "./v3/V3AgentPanel";
import { V3_ENTRY } from "./V3TryBanner";

/**
 * `startOnV3` is set when the visitor came from "Try V3 on testnet" (the app has already stored V3 + Arc Testnet as their
 * choice): the register form opens and scrolls into view. `onStarted` lets the app forget the request so it is used once.
 */
export function AgentVersionSwitch({ v2, startOnV3, onStarted }: { v2: ReactNode; startOnV3?: boolean; onStarted?: () => void }) {
  useEffect(() => { if (startOnV3) onStarted?.(); }, [startOnV3, onStarted]);
  return <VersionSwitch v2={v2} v3={<V3AgentPanel entry={startOnV3 ? V3_ENTRY : undefined} />} />;
}
