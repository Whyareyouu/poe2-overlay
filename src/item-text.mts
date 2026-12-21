export const textKey = (s: string) =>
  s.toLowerCase().replace(/\s+/g, " ").replace(/\+#/g, "#").trim();

export function plainText(text: string) {
  return text
    .replace(/\r/g, "")
    .replace(/\[([^\]|]+)\|([^\]]+)\]/g, "$2")
    .replace(/\[([^\]]+)\]/g, "$1")
    .trim();
}
