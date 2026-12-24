const CJK_CHARS_PER_MINUTE = 400;
const WORDS_PER_MINUTE = 200;

const CODE_BLOCK = /```[\s\S]*?```/g;
const CJK_CHAR = /[\u3400-\u9fff\uf900-\ufaff]/g;
const LATIN_WORD = /[A-Za-z0-9]+/g;

export function getReadingMinutes(markdown: string): number {
  const prose = markdown.replace(CODE_BLOCK, "");
  const cjkCount = prose.match(CJK_CHAR)?.length ?? 0;
  const wordCount = prose.replace(CJK_CHAR, " ").match(LATIN_WORD)?.length ?? 0;
  const minutes =
    cjkCount / CJK_CHARS_PER_MINUTE + wordCount / WORDS_PER_MINUTE;
  return Math.max(1, Math.ceil(minutes));
}
