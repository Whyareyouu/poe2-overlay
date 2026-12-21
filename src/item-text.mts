export const textKey = (s: string) =>
  s.toLowerCase().replace(/\s+/g, " ").replace(/\+#/g, "#").trim();

export const rollRange = /\(([+-]?\d+(?:\.\d+)?)-([+-]?\d+(?:\.\d+)?)\)/g;
export const statNumber = /[+-]?\d+(?:\.\d+)?/g;
export function statTemplate(line: string) {
  return textKey(line.replace(rollRange, "#").replace(statNumber, "#"));
}

export function plainText(text: string) {
  return text
    .replace(/\r/g, "")
    .replace(/\[([^\]|]+)\|([^\]]+)\]/g, "$2")
    .replace(/\[([^\]]+)\]/g, "$1")
    .trim();
}
