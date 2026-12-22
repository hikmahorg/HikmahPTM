/** A UK number in any common format as "07700 900123", or null if it does not look like one. */
export function ukPhone(raw: string): string | null {
  let digits = raw.replace(/\(0\)/, '').replace(/\D/g, '');
  if (digits.startsWith('0044')) digits = digits.slice(4);
  else if (digits.startsWith('44') && digits.length === 12) digits = digits.slice(2);
  // Spreadsheets often drop the leading zero.
  if (digits.length === 10 && !digits.startsWith('0')) digits = `0${digits}`;
  return /^0\d{10}$/.test(digits) ? `${digits.slice(0, 5)} ${digits.slice(5)}` : null;
}
