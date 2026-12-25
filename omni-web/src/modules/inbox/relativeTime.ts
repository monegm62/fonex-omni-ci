/** The age of a moment in the short form of the reader's language: "6m", "6 د". Empty under one minute. */
export function shortAge(iso: string, lang: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (!(minutes >= 1)) return '';
  const [value, unit] =
    minutes < 60 ? [minutes, 'minute'] : minutes < 1440 ? [Math.floor(minutes / 60), 'hour'] : [Math.floor(minutes / 1440), 'day'];
  return new Intl.NumberFormat(lang, {
    style: 'unit',
    unit: unit as string,
    unitDisplay: 'narrow',
    numberingSystem: 'latn',
  } as Intl.NumberFormatOptions).format(value as number);
}
