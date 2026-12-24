import { mock } from "bun:test";

// One shared mock of the picture library, for every test that saves a receipt as a PNG (mock.module is global to the run).
export const pngCalls: { pixelRatio: number; backgroundColor: string }[] = [];

export function installHtmlToImageMock(): void {
  mock.module("html-to-image", () => ({
    toBlob: async (_node: unknown, o: { pixelRatio: number; backgroundColor: string }) => {
      pngCalls.push(o);
      return new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    },
  }));
}
