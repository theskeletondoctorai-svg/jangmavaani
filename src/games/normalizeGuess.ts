export function normalizeGuessText(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/^(der|die|das|ein|eine|the|a|an)\s+/i, '')
    .replace(/ä/g, 'a')
    .replace(/ö/g, 'o')
    .replace(/ü/g, 'u')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]/g, '');
}
