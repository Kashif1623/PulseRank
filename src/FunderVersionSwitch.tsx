/** Funder screen: V2.3 (default, unchanged) or V3 test networks. See VersionSwitch. */
import type { ReactNode } from "react";
import { VersionSwitch } from "./VersionSwitch";
import { V3FunderPanel } from "./v3/V3FunderPanel";

export { VersionBadge, VERSION_TEXT, type FunderVersion } from "./VersionSwitch";

export function FunderVersionSwitch({ v2 }: { v2: ReactNode }) {
  return <VersionSwitch v2={v2} v3={<V3FunderPanel />} />;
}
