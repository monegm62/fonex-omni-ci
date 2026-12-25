/**
 * Full ISO 3166-1 alpha-2 country list localized via Intl.DisplayNames,
 * with Egypt always listed first (Phase 11 F10).
 */
const ISO_REGION_CODES: readonly string[] = [
  'EG', 'SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'JO', 'LB', 'IQ', 'SY', 'YE', 'PS', 'LY', 'TN', 'DZ', 'MA', 'SD', 'MR',
  'AF', 'AL', 'AD', 'AO', 'AG', 'AR', 'AM', 'AU', 'AT', 'AZ', 'BS', 'BD', 'BB', 'BY', 'BE', 'BZ', 'BJ', 'BT', 'BO',
  'BA', 'BW', 'BR', 'BN', 'BG', 'BF', 'BI', 'CV', 'KH', 'CM', 'CA', 'CF', 'TD', 'CL', 'CN', 'CO', 'KM', 'CG', 'CD',
  'CR', 'CI', 'HR', 'CU', 'CY', 'CZ', 'DK', 'DJ', 'DM', 'DO', 'EC', 'SV', 'GQ', 'ER', 'EE', 'SZ', 'ET', 'FJ', 'FI',
  'FR', 'GA', 'GM', 'GE', 'DE', 'GH', 'GR', 'GD', 'GT', 'GN', 'GW', 'GY', 'HT', 'HN', 'HU', 'IS', 'IN', 'ID', 'IR',
  'IE', 'IT', 'JM', 'JP', 'KZ', 'KE', 'KI', 'KP', 'KR', 'KG', 'LA', 'LV', 'LS', 'LR', 'LI', 'LT', 'LU', 'MG', 'MW',
  'MY', 'MV', 'ML', 'MT', 'MH', 'MU', 'MX', 'FM', 'MD', 'MC', 'MN', 'ME', 'MZ', 'MM', 'NA', 'NR', 'NP', 'NL', 'NZ',
  'NI', 'NE', 'NG', 'MK', 'NO', 'PK', 'PW', 'PA', 'PG', 'PY', 'PE', 'PH', 'PL', 'PT', 'RO', 'RU', 'RW', 'KN', 'LC',
  'VC', 'WS', 'SM', 'ST', 'SN', 'RS', 'SC', 'SL', 'SG', 'SK', 'SI', 'SB', 'SO', 'ZA', 'SS', 'ES', 'LK', 'SR', 'SE',
  'CH', 'TW', 'TJ', 'TZ', 'TH', 'TL', 'TG', 'TO', 'TT', 'TR', 'TM', 'TV', 'UG', 'UA', 'GB', 'US', 'UY', 'UZ', 'VU',
  'VA', 'VE', 'VN', 'ZM', 'ZW',
];

export interface CountryOption {
  code: string;
  name: string;
  englishName: string;
}

export function getAllCountries(locale: string): CountryOption[] {
  const display =
    typeof Intl.DisplayNames === 'function'
      ? new Intl.DisplayNames([locale || 'en'], { type: 'region' })
      : null;
  const enDisplay =
    typeof Intl.DisplayNames === 'function'
      ? new Intl.DisplayNames(['en'], { type: 'region' })
      : null;

  const list = ISO_REGION_CODES.map((code) => {
    const englishName = enDisplay?.of(code) ?? code;
    const name = display?.of(code) ?? englishName;
    return { code, name, englishName };
  });

  const [egypt, ...rest] = list;
  rest.sort((a, b) => a.name.localeCompare(b.name, locale || 'en'));
  return [egypt, ...rest];
}
