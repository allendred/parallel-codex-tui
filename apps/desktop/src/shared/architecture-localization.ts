export type ArchitectureTextLocale = "zh-CN" | "en-US";

export const ARCHITECTURE_TEXT_SEPARATOR = " || ";

interface ArchitectureTextPair {
  zh: string;
  en: string;
}

export function architectureTextPair(value: string): ArchitectureTextPair | null {
  const separatorIndex = value.indexOf(ARCHITECTURE_TEXT_SEPARATOR);
  if (separatorIndex < 1) return null;

  const zh = value.slice(0, separatorIndex).trim();
  const en = value.slice(separatorIndex + ARCHITECTURE_TEXT_SEPARATOR.length).trim();
  return zh && en ? { zh, en } : null;
}

export function localizedArchitectureText(
  value: string,
  locale: ArchitectureTextLocale
): string {
  const pair = architectureTextPair(value);
  if (!pair) return value;
  return locale === "zh-CN" ? pair.zh : pair.en;
}

export function bilingualArchitectureText(zh: string, en: string): string {
  const normalizedZh = zh.trim();
  const normalizedEn = en.trim();
  if (!normalizedZh) return normalizedEn;
  if (!normalizedEn || normalizedZh === normalizedEn) return normalizedZh;
  return `${normalizedZh}${ARCHITECTURE_TEXT_SEPARATOR}${normalizedEn}`;
}

export function bilingualArchitectureSummary(parts: readonly string[]): string {
  const parsed = parts.map(architectureTextPair);
  if (!parsed.some(Boolean)) return parts.join(" ");

  return bilingualArchitectureText(
    parts.map((part, index) => parsed[index]?.zh ?? part.trim()).join(" "),
    parts.map((part, index) => parsed[index]?.en ?? part.trim()).join(" ")
  );
}

export function localizedArchitectureModel<T>(
  value: T,
  locale: ArchitectureTextLocale
): T {
  if (typeof value === "string") {
    return localizedArchitectureText(value, locale) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => localizedArchitectureModel(item, locale)) as T;
  }
  if (!isPlainRecord(value)) return value;

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      localizedArchitectureModel(item, locale)
    ])
  ) as T;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
