/** Agent screen: V2.3 (default, unchanged) or V3 test networks. See VersionSwitch. */
import type { ReactNode } from "react";
import { VersionSwitch } from "./VersionSwitch";
import { V3AgentPanel } from "./v3/V3AgentPanel";

export function AgentVersionSwitch({ v2 }: { v2: ReactNode }) {
  return <VersionSwitch v2={v2} v3={<V3AgentPanel />} />;
}
