import { diffLines } from "diff";

self.onmessage = ({ data }: MessageEvent<{ before: string; after: string }>) => {
  self.postMessage(diffLines(data.before, data.after));
};
