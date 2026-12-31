// What the page footer lists: the V2.3 contracts on Arc Mainnet, or the V3 contracts on the selected test network, with a label.
// Pure, so it is tested.
import { buildAddressExplorerUrl } from "../onchain-facts";
import { selectedDeployment, type Selection } from "./selection";

export interface FooterEntry { label: string; addr: string; href: string }
export interface FooterContracts { version: "v2" | "v3"; label: string; entries: FooterEntry[] }

export interface V2Contracts { registry: string; score: string; task: string; stream: string }

export function footerContracts(sel: Selection, v2: V2Contracts, v2ExplorerBase: string): FooterContracts {
  if (sel.version === "v3") {
    const d = selectedDeployment(sel);
    if (d) {
      const list: [string, string | undefined][] = [["Registry", d.registry], ["Score", d.score], ["Task", d.task], ["Stream", d.stream]];
      return {
        version: "v3",
        label: `V3 · ${d.name} (test network) contracts`,
        entries: list.filter((e): e is [string, string] => !!e[1]).map(([label, addr]) => ({ label, addr, href: buildAddressExplorerUrl(d.chainId, addr) })),
      };
    }
  }
  return {
    version: "v2",
    label: "V2.3 · Arc Mainnet contracts",
    entries: [["Registry", v2.registry], ["Score", v2.score], ["Task", v2.task], ["Stream", v2.stream]].map(([label, addr]) => ({ label, addr, href: `${v2ExplorerBase}${addr}` })),
  };
}
