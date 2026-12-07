export type CsvValue = string | number | boolean | null | undefined;

export function downloadSecureCsv(
  filename: string,
  headers: readonly string[],
  rows: readonly (readonly CsvValue[])[],
): void;
