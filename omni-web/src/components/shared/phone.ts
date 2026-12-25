/** Mirrors the server: separators are dropped, then E.164 with the country code. Empty is allowed. */
export function hasCountryCode(raw: string): boolean {
  const phone = raw.replace(/[\s\-()]/g, '');
  return phone === '' || /^\+[1-9]\d{1,14}$/.test(phone);
}
